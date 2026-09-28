//go:build !windows

package main

import "os"

// deleteToRecycleBin has no portable "recycle" equivalent; fall back to a
// straight delete so the project builds and works off Windows.
func deleteToRecycleBin(paths []string) error {
	for _, p := range paths {
		if err := os.RemoveAll(p); err != nil {
			return err
		}
	}
	return nil
}

// setClipboardFiles is Windows-only (CF_HDROP); no-op fallback elsewhere.
func setClipboardFiles([]string) error {
	return nil
}

// setClipboardText is implemented via PowerShell on Windows; no-op fallback elsewhere.
func setClipboardText(string) error {
	return nil
}
