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
	// IconSize is one of the IconSize* tiers below.
	IconSize string `json:"iconSize"`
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
	cfg := Config{Root: root, IconSize: IconSizeMedium}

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

	var stored Config
	if err := json.Unmarshal(data, &stored); err != nil {
		return cfg, fmt.Errorf("parse %s: %w", path, err)
	}
	if stored.Root != "" {
		cfg.Root = stored.Root
	}
	cfg.IconSize = validIconSize(stored.IconSize)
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
