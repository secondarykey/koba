//go:build !windows

package main

import (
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

// iconForFile has no cross-platform implementation; the UI shows a placeholder.
func iconForFile(string) (string, error) {
	return "", nil
}
