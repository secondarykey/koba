//go:build !windows

package main

import "fmt"

// readStartup reports that there is nothing to report: registering an
// application to run at sign-in is Windows-specific here. Supported stays
// false, which is what Settings shows instead of a switch that cannot work.
func readStartup() (StartupState, error) {
	return StartupState{}, nil
}

// writeStartup is Windows-specific (the HKCU Run key); unsupported elsewhere.
func writeStartup(bool) error {
	return fmt.Errorf("starting koba at sign-in is only supported on Windows")
}
