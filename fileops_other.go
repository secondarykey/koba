//go:build !windows

package main

import "os"

// deleteToRecycleBin has no portable "recycle" equivalent; fall back to a
// straight delete so the project builds and works off Windows.
func deleteToRecycleBin(path string) error {
	return os.RemoveAll(path)
}

// setClipboardFiles is Windows-only (CF_HDROP); no-op fallback elsewhere.
func setClipboardFiles([]string) error {
	return nil
}

// setClipboardText is implemented via Win32 on Windows; no-op fallback elsewhere.
func setClipboardText(string) error {
	return nil
}
