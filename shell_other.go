//go:build !windows

package main

import (
	"fmt"
	"os/exec"
	"runtime"
)

// openPath opens the path with the platform default handler. Provided so the
// project still compiles off Windows; koba targets Windows in practice.
func openPath(path string) error {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "darwin":
		cmd = exec.Command("open", path)
	default:
		cmd = exec.Command("xdg-open", path)
	}
	return cmd.Start()
}

// runWith launches path with the given arguments. Off Windows this simply
// executes it directly (koba targets Windows in practice).
func runWith(path string, args []string) error {
	return exec.Command(path, args...).Start()
}

// showProperties opens the Windows file properties dialog; there is no
// equivalent elsewhere.
func showProperties(string) error {
	return fmt.Errorf("properties are only available on Windows")
}

// iconForFile has no cross-platform implementation; the UI shows a placeholder.
func iconForFile(string, int) (string, error) {
	return "", nil
}
