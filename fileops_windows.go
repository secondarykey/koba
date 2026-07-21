//go:build windows

package main

import (
	"fmt"
	"os/exec"
	"strings"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

var procSHFileOperationW = modShell32.NewProc("SHFileOperationW")

const (
	foDelete          = 0x0003
	fofSilent         = 0x0004
	fofNoConfirmation = 0x0010
	fofAllowUndo      = 0x0040 // send to the Recycle Bin instead of deleting outright
	fofNoErrorUI      = 0x0400
)

// shFileOpStructW mirrors the Win32 SHFILEOPSTRUCTW. Its natural Go alignment
// matches the (unpacked) C layout on amd64.
type shFileOpStructW struct {
	hwnd                  uintptr
	wFunc                 uint32
	pFrom                 *uint16
	pTo                   *uint16
	fFlags                uint16
	fAnyOperationsAborted int32
	hNameMappings         uintptr
	lpszProgressTitle     *uint16
}

// deleteToRecycleBin moves path to the Recycle Bin (undoable delete). The UI
// asks for confirmation itself, so the Windows confirmation prompt is suppressed.
func deleteToRecycleBin(paths []string) error {
	if len(paths) == 0 {
		return nil
	}
	// pFrom is a list of null-terminated names, itself null-terminated — so one
	// call deletes the whole selection, and the Recycle Bin gets a single undo
	// entry rather than one per file.
	var from []uint16
	for _, p := range paths {
		u, err := windows.UTF16FromString(p)
		if err != nil {
			return err
		}
		from = append(from, u...)
	}
	from = append(from, 0)

	op := shFileOpStructW{
		wFunc:  foDelete,
		pFrom:  &from[0],
		fFlags: fofAllowUndo | fofNoConfirmation | fofNoErrorUI | fofSilent,
	}
	ret, _, _ := procSHFileOperationW.Call(uintptr(unsafe.Pointer(&op)))
	if ret != 0 {
		return fmt.Errorf("SHFileOperation failed (code %d)", ret)
	}
	if op.fAnyOperationsAborted != 0 {
		return fmt.Errorf("delete aborted")
	}
	return nil
}

// setClipboardFiles puts the given paths on the clipboard as a file drop, so
// they can be pasted into Explorer. Set-Clipboard -LiteralPath handles the
// CF_HDROP marshalling (and clipboard thread affinity) for us.
func setClipboardFiles(paths []string) error {
	if len(paths) == 0 {
		return fmt.Errorf("no files to copy")
	}
	quoted := make([]string, len(paths))
	for i, p := range paths {
		quoted[i] = psQuote(p)
	}
	return runPowerShell("Set-Clipboard -LiteralPath " + strings.Join(quoted, ","))
}

// setClipboardText puts text on the clipboard (used for "copy full path").
func setClipboardText(text string) error {
	return runPowerShell("Set-Clipboard -Value " + psQuote(text))
}

// psQuote wraps s in a PowerShell single-quoted literal, escaping embedded quotes.
func psQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", "''") + "'"
}

// runPowerShell runs a PowerShell one-liner with no visible console window.
func runPowerShell(script string) error {
	cmd := exec.Command("powershell", "-NoProfile", "-NonInteractive", "-Command", script)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	if out, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("%v: %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}
