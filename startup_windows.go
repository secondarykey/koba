//go:build windows

package main

import (
	"errors"
	"fmt"
	"os"
	"strings"

	"golang.org/x/sys/windows/registry"
)

const (
	// runKey is the per-user autorun list: everything named in it is started
	// once the user signs in. HKCU rather than HKLM on purpose — koba is a
	// per-user launcher pointed at a directory under the user's profile, and
	// the machine-wide list would need administrator rights to write.
	runKey = `Software\Microsoft\Windows\CurrentVersion\Run`

	// approvedKey is where Task Manager's **Startup apps** tab records that an
	// entry has been switched off. It does not remove the Run value; it writes
	// a flag beside it, which is why registration has to be read from both.
	approvedKey = `Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run`

	// startupValue names koba's entry in both keys. It has to stay stable:
	// renaming it would leave the old value behind, autorunning a second koba
	// that the setting no longer knows about.
	startupValue = "Koba"
)

// readStartup reports the registration as the machine will act on it. A key or
// value that is not there is the ordinary "not registered" case rather than an
// error — the Run key exists on every Windows install, but nothing guarantees
// it, and a missing StartupApproved key simply means nothing has been switched
// off yet.
func readStartup() (StartupState, error) {
	state := StartupState{Supported: true}

	key, err := registry.OpenKey(registry.CURRENT_USER, runKey, registry.QUERY_VALUE)
	if err != nil {
		if errors.Is(err, registry.ErrNotExist) {
			return state, nil
		}
		return state, fmt.Errorf(`open HKCU\%s: %w`, runKey, err)
	}
	defer key.Close()

	command, _, err := key.GetStringValue(startupValue)
	if errors.Is(err, registry.ErrNotExist) {
		return state, nil
	}
	if err != nil {
		return state, fmt.Errorf("read the %s startup entry: %w", startupValue, err)
	}

	state.Path = unquoteCommand(command)
	state.Blocked = startupBlocked()
	state.Enabled = !state.Blocked
	return state, nil
}

// writeStartup adds or removes the Run entry.
func writeStartup(on bool) error {
	if !on {
		return removeStartup()
	}

	exe, err := os.Executable()
	if err != nil {
		return fmt.Errorf("locate koba: %w", err)
	}

	key, _, err := registry.CreateKey(registry.CURRENT_USER, runKey, registry.SET_VALUE)
	if err != nil {
		return fmt.Errorf(`open HKCU\%s: %w`, runKey, err)
	}
	defer key.Close()

	// Quoted, because the path routinely has a space in it — under Program
	// Files it always does — and the shell splits an unquoted command there,
	// leaving it trying to run "C:\Program".
	if err := key.SetStringValue(startupValue, `"`+exe+`"`); err != nil {
		return fmt.Errorf("write the %s startup entry: %w", startupValue, err)
	}
	return clearStartupBlock()
}

// removeStartup drops the Run entry. Anything already absent is a success:
// switching the setting off asks for koba not to be started, and it is not.
//
// The StartupApproved flag is deliberately left alone. It is inert with no Run
// value to qualify, Windows prunes it in its own time, and clearing it here
// would throw away the record of a deliberate "no" the moment the user turned
// the setting off for the same reason.
func removeStartup() error {
	key, err := registry.OpenKey(registry.CURRENT_USER, runKey, registry.SET_VALUE)
	if err != nil {
		if errors.Is(err, registry.ErrNotExist) {
			return nil
		}
		return fmt.Errorf(`open HKCU\%s: %w`, runKey, err)
	}
	defer key.Close()

	if err := key.DeleteValue(startupValue); err != nil && !errors.Is(err, registry.ErrNotExist) {
		return fmt.Errorf("remove the %s startup entry: %w", startupValue, err)
	}
	return nil
}

// startupBlocked reports whether Task Manager has switched the entry off.
//
// Windows records that as a REG_BINARY beside the entry, whose **first byte's
// low bit** is the flag — 0x02 and 0x06 are enabled, 0x03 and 0x07 disabled,
// the rest of the blob being a timestamp. Reading the bit rather than matching
// whole values is what keeps this working across the several shapes the record
// takes. An absent key or value means enabled, so anything unreadable is
// reported as not blocked: the Run entry is what actually starts koba, and
// guessing "blocked" from a failure would hide a registration that works.
func startupBlocked() bool {
	key, err := registry.OpenKey(registry.CURRENT_USER, approvedKey, registry.QUERY_VALUE)
	if err != nil {
		return false
	}
	defer key.Close()

	flags, _, err := key.GetBinaryValue(startupValue)
	if err != nil || len(flags) == 0 {
		return false
	}
	return flags[0]&1 == 1
}

// clearStartupBlock removes any "switched off" record Task Manager left behind,
// which is what makes turning the setting on mean what it says. Without it, a
// user who disabled koba over there would tick the box, get a Run entry written
// and still have Windows ignore it — a tick beside something that never starts.
//
// Deleting the value is how an entry is re-enabled: absent means enabled, and
// Windows writes a fresh record the next time the Startup tab is opened.
func clearStartupBlock() error {
	key, err := registry.OpenKey(registry.CURRENT_USER, approvedKey, registry.SET_VALUE)
	if err != nil {
		if errors.Is(err, registry.ErrNotExist) {
			return nil
		}
		return fmt.Errorf(`open HKCU\%s: %w`, approvedKey, err)
	}
	defer key.Close()

	if err := key.DeleteValue(startupValue); err != nil && !errors.Is(err, registry.ErrNotExist) {
		return fmt.Errorf("re-enable the %s startup entry: %w", startupValue, err)
	}
	return nil
}

// unquoteCommand strips the quotes writeStartup puts around the path, so what
// Settings shows is a path rather than a command line. An entry written by hand
// may have none, which is why this is not simply a slice.
func unquoteCommand(command string) string {
	command = strings.TrimSpace(command)
	if len(command) >= 2 && strings.HasPrefix(command, `"`) && strings.HasSuffix(command, `"`) {
		return command[1 : len(command)-1]
	}
	return command
}
