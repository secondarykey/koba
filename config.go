package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
)

// appName is the directory koba keeps its own configuration under, inside the
// OS config dir (on Windows, %APPDATA%\koba).
const appName = "koba"

// Config is the persisted user configuration.
type Config struct {
	// Root is the working directory holding Apps/ and Files/.
	Root string `json:"root"`
	// IconSize is one of the IconSize* tiers below — how large icons are drawn.
	IconSize string `json:"iconSize"`
	// IconResolution is the pixel size icons are extracted at, independently of
	// how large they are drawn; one of iconResolutions.
	IconResolution int `json:"iconResolution"`
	// AlwaysOnTop keeps the launcher floating above other windows.
	AlwaysOnTop bool `json:"alwaysOnTop"`
	// Transparent lets the desktop show through the launcher's panel.
	Transparent bool `json:"transparent"`
}

// The sizes the Windows shell actually holds artwork at (SHIL_SMALL, _LARGE,
// _EXTRALARGE, _JUMBO). These four are the whole menu: they are separately
// drawn images rather than one picture resampled, and asking for anything in
// between just gets the next one up, scaled. Extraction is pinned to a tier so
// the user is choosing real artwork, not an arbitrary number.
var iconResolutions = []int{16, 32, 48, 256}

// recommendedIconResolution is what a display tier is paired with when the user
// changes it: the smallest artwork that is at least the drawn size, so nothing
// is being blown up. It is only a starting point — the two settings are
// independent and the choice can be overridden.
func recommendedIconResolution(size string) int {
	drawn := iconTierCSSPixels[validIconSize(size)]
	for _, px := range iconResolutions {
		if px >= drawn {
			return px
		}
	}
	return iconResolutions[len(iconResolutions)-1]
}

// validIconResolution snaps to a real tier, falling back to the one
// recommended for a medium grid.
func validIconResolution(px int) int {
	for _, valid := range iconResolutions {
		if px == valid {
			return px
		}
	}
	return recommendedIconResolution(IconSizeMedium)
}

// The grid's icon size, as a named tier rather than a number: the frontend has
// to lay tiles out around it and the backend has to extract artwork for it, and
// a shared name keeps the two from drifting apart. Medium is what the launcher
// has always drawn.
const (
	IconSizeSmall  = "small"
	IconSizeMedium = "medium"
	IconSizeLarge  = "large"
)

// iconTierCSSPixels is the icon's drawn size for each tier. style.css derives
// the whole tile from it, so these numbers and the ones there must agree.
var iconTierCSSPixels = map[string]int{
	IconSizeSmall:  32,
	IconSizeMedium: 48,
	IconSizeLarge:  72,
}

// validIconSize normalises an icon size, falling back to medium for anything
// unrecognised — including the empty string a config written before this
// setting existed will have.
func validIconSize(size string) string {
	if _, ok := iconTierCSSPixels[size]; ok {
		return size
	}
	return IconSizeMedium
}

// defaultRoot is where the working directory lives until the user picks
// somewhere else: %USERPROFILE%\koba on Windows, $HOME/koba elsewhere.
func defaultRoot() (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", fmt.Errorf("resolve home directory: %w", err)
	}
	return filepath.Join(home, appName), nil
}

// configPath is the config file's location. The directory is not created here;
// saveConfig does that, so merely reading never leaves anything behind.
func configPath() (string, error) {
	dir, err := os.UserConfigDir()
	if err != nil {
		return "", fmt.Errorf("resolve config directory: %w", err)
	}
	return filepath.Join(dir, appName, "config.json"), nil
}

// loadConfig reads the stored configuration, filling in defaults for anything
// missing. A damaged or unreadable file is reported alongside a usable default
// rather than being fatal — the app should still start, and saving from the
// settings window overwrites the bad file.
func loadConfig() (Config, error) {
	root, err := defaultRoot()
	if err != nil {
		return Config{}, err
	}
	cfg := Config{
		Root:           root,
		IconSize:       IconSizeMedium,
		IconResolution: recommendedIconResolution(IconSizeMedium),
		AlwaysOnTop:    true,
		Transparent:    true,
	}

	path, err := configPath()
	if err != nil {
		return cfg, err
	}
	data, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return cfg, nil // first run
	}
	if err != nil {
		return cfg, fmt.Errorf("read %s: %w", path, err)
	}

	// The booleans default to true, so they are read through pointers: a plain
	// bool cannot tell "off" from "absent", and a config written before these
	// settings existed would silently turn both of them off.
	var stored struct {
		Config
		AlwaysOnTop *bool `json:"alwaysOnTop"`
		Transparent *bool `json:"transparent"`
	}
	if err := json.Unmarshal(data, &stored); err != nil {
		return cfg, fmt.Errorf("parse %s: %w", path, err)
	}
	if stored.Root != "" {
		cfg.Root = stored.Root
	}
	cfg.IconSize = validIconSize(stored.IconSize)
	cfg.IconResolution = validIconResolution(stored.IconResolution)
	if stored.AlwaysOnTop != nil {
		cfg.AlwaysOnTop = *stored.AlwaysOnTop
	}
	if stored.Transparent != nil {
		cfg.Transparent = *stored.Transparent
	}
	return cfg, nil
}

// saveConfig writes the configuration, creating the config directory as needed.
func saveConfig(cfg Config) error {
	path, err := configPath()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return fmt.Errorf("create %s: %w", filepath.Dir(path), err)
	}
	data, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	if err := os.WriteFile(path, data, 0o644); err != nil {
		return fmt.Errorf("write %s: %w", path, err)
	}
	return nil
}
