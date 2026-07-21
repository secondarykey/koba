//go:build windows

package main

import (
	"fmt"
	"path/filepath"
	"runtime"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	procShellExecuteW   = windows.NewLazySystemDLL("shell32.dll").NewProc("ShellExecuteW")
	procShellExecuteExW = modShell32.NewProc("ShellExecuteExW")
)

const swShowNormal = 1

// Flags for ShellExecuteExW. INVOKEIDLIST is what makes the shell build the
// item's context menu and honour the "properties" verb; NOASYNC keeps the call
// synchronous so the dialog is fully created before we return.
const (
	seeMaskInvokeIDList = 0x0000000C
	seeMaskNoAsync      = 0x00000100
)

// shellExecuteInfoW mirrors the Win32 SHELLEXECUTEINFOW; Go's natural field
// alignment reproduces the C layout on amd64 (112 bytes).
type shellExecuteInfoW struct {
	cbSize         uint32
	fMask          uint32
	hwnd           uintptr
	lpVerb         *uint16
	lpFile         *uint16
	lpParameters   *uint16
	lpDirectory    *uint16
	nShow          int32
	hInstApp       uintptr
	lpIDList       uintptr
	lpClass        *uint16
	hkeyClass      uintptr
	dwHotKey       uint32
	hIconOrMonitor uintptr
	hProcess       uintptr
}

// showProperties opens the Windows file properties dialog for path — the same
// sheet Explorer shows for its "Properties" context-menu entry. The OS thread is
// pinned and COM initialised, as the shell requires for the property sheet.
func showProperties(path string) error {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()

	// The shell needs a COM context on this thread. A failure here means COM is
	// already initialised (S_FALSE, or RPC_E_CHANGED_MODE for a different
	// apartment) — usable either way, so only balance the call when we own it.
	if err := windows.CoInitializeEx(0, windows.COINIT_APARTMENTTHREADED); err == nil {
		defer windows.CoUninitialize()
	}

	verb, err := windows.UTF16PtrFromString("properties")
	if err != nil {
		return err
	}
	file, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return err
	}

	info := shellExecuteInfoW{
		fMask:  seeMaskInvokeIDList | seeMaskNoAsync,
		lpVerb: verb,
		lpFile: file,
		nShow:  swShowNormal,
	}
	info.cbSize = uint32(unsafe.Sizeof(info))

	ret, _, callErr := procShellExecuteExW.Call(uintptr(unsafe.Pointer(&info)))
	if ret == 0 {
		return fmt.Errorf("ShellExecuteEx failed: %v", callErr)
	}
	return nil
}

// openPath opens the given path with its default "open" verb via the shell,
// which resolves .lnk shortcuts to their target and opens files in their
// associated application — the same behaviour as double-clicking in Explorer.
func openPath(path string) error {
	verb, err := windows.UTF16PtrFromString("open")
	if err != nil {
		return err
	}
	file, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return err
	}

	ret, _, _ := procShellExecuteW.Call(
		0, // hwnd
		uintptr(unsafe.Pointer(verb)),
		uintptr(unsafe.Pointer(file)),
		0, // parameters
		0, // working directory
		swShowNormal,
	)
	// ShellExecute returns a value greater than 32 on success.
	if ret <= 32 {
		return fmt.Errorf("ShellExecute failed (code %d)", ret)
	}
	return nil
}

// runWith opens path (typically a .lnk or .exe) passing args as command-line
// parameters, so a program can be launched against dropped files. Each argument
// is quoted to survive paths with spaces.
func runWith(path string, args []string) error {
	verb, err := windows.UTF16PtrFromString("open")
	if err != nil {
		return err
	}
	file, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return err
	}
	dir, err := windows.UTF16PtrFromString(filepath.Dir(path))
	if err != nil {
		return err
	}

	var pParams uintptr
	if len(args) > 0 {
		var b strings.Builder
		for i, a := range args {
			if i > 0 {
				b.WriteByte(' ')
			}
			b.WriteByte('"')
			b.WriteString(a)
			b.WriteByte('"')
		}
		params, err := windows.UTF16PtrFromString(b.String())
		if err != nil {
			return err
		}
		pParams = uintptr(unsafe.Pointer(params))
	}

	ret, _, _ := procShellExecuteW.Call(
		0, // hwnd
		uintptr(unsafe.Pointer(verb)),
		uintptr(unsafe.Pointer(file)),
		pParams,
		uintptr(unsafe.Pointer(dir)),
		swShowNormal,
	)
	if ret <= 32 {
		return fmt.Errorf("ShellExecute failed (code %d)", ret)
	}
	return nil
}
