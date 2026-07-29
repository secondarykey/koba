package main

// StartupState is koba's "start when I sign in" registration, as it actually
// stands right now.
//
// Unlike every other setting, this one is **not** kept in koba's config file.
// The registration *is* the registry entry, and Windows lets the user switch it
// off from Task Manager's Startup tab without telling us — a mirrored copy in
// config.json would drift the moment they did, and Settings would show a tick
// beside something that no longer runs. So it is read back from the registry
// every time it is asked for, and persist() has nothing to do with it.
type StartupState struct {
	// Enabled is whether koba will really start at the next sign-in: the entry
	// is there *and* Windows has not been told to ignore it.
	Enabled bool `json:"enabled"`
	// Path is the executable the stored entry runs, empty when there is none.
	// It is worth showing: a development build and an installed one are two
	// different files, and the path is the only thing that says which of them
	// the machine will start.
	Path string `json:"path"`
	// Blocked is the state that would otherwise be unexplainable — the entry
	// exists but Task Manager has switched it off, so Enabled is false while
	// Path is not. Turning the setting on again clears it.
	Blocked bool `json:"blocked"`
	// Supported is false where koba has no way to register itself at all
	// (anything but Windows), so Settings can say so rather than offer a switch
	// that cannot work.
	Supported bool `json:"supported"`
}

// Startup reports the current registration. It reads the registry rather than
// any stored value — see StartupState — so it is always what the machine will
// actually do, not what koba last asked for.
func (s *KobaService) Startup() (StartupState, error) {
	return readStartup()
}

// SetStartOnLogin registers or unregisters koba, and reports the state that
// resulted. It returns the state rather than nothing so Settings can show the
// registered path without a second call, and so a registration that only
// half-took is visible instead of assumed.
//
// Registering always rewrites the path to the running executable: that is what
// makes turning it on again the repair for an entry left behind by a copy of
// koba that has since moved.
func (s *KobaService) SetStartOnLogin(on bool) (StartupState, error) {
	if err := writeStartup(on); err != nil {
		// Report what is really there alongside the failure — a refused write
		// leaves the previous registration untouched, and saying so is more
		// use than an empty state.
		state, _ := readStartup()
		return state, err
	}
	return readStartup()
}
