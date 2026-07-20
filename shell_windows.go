//go:build windows

package main

import (
	"fmt"
	"unsafe"

	"golang.org/x/sys/windows"
)

var procShellExecuteW = windows.NewLazySystemDLL("shell32.dll").NewProc("ShellExecuteW")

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

	const swShowNormal = 1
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
