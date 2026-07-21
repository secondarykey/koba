//go:build !windows

package main

import "fmt"

// createShortcut is Windows-specific (.lnk shortcuts); unsupported elsewhere.
func createShortcut(linkPath, targetPath string) error {
	return fmt.Errorf("creating shortcuts is only supported on Windows")
}
