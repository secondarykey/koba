//go:build windows

package main

import (
	"fmt"
	"path/filepath"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
)

var procShellExecuteW = windows.NewLazySystemDLL("shell32.dll").NewProc("ShellExecuteW")

const swShowNormal = 1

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
