//go:build windows

package main

import (
	"fmt"
	"path/filepath"
)

// createShortcut writes a Windows .lnk at linkPath pointing at targetPath. It
// drives the standard WScript.Shell COM object through PowerShell, which is the
// most robust way to author a shortcut without hand-rolling IShellLink COM.
func createShortcut(linkPath, targetPath string) error {
	script := fmt.Sprintf(
		"$w = New-Object -ComObject WScript.Shell; "+
			"$s = $w.CreateShortcut(%s); "+
			"$s.TargetPath = %s; "+
			"$s.WorkingDirectory = %s; "+
			"$s.Save()",
		psQuote(linkPath), psQuote(targetPath), psQuote(filepath.Dir(targetPath)),
	)
	if err := runPowerShell(script); err != nil {
		return fmt.Errorf("create shortcut: %w", err)
	}
	return nil
}
