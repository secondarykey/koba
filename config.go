package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"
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
	// Hotkey is the global shortcut that shows/hides the launcher.
	Hotkey string `json:"hotkey"`
	// DockTab is whether the Dock strip is offered as a tab of its own.
	DockTab bool `json:"dockTab"`
	// HideOnBlur hides the launcher as soon as it stops being the focused
	// window. It applies to the Dock tab only — see SetHideOnBlur. Unlike
	// AlwaysOnTop and Transparent this defaults to *off*, so a plain bool says
	// everything: absent and false mean the same thing.
	HideOnBlur bool `json:"hideOnBlur"`
	// Activation is what opens an item with the mouse: ActivationDouble or
	// ActivationSingle.
	Activation string `json:"activation"`
	// SeparateSizes gives Files a remembered size of its own instead of sharing
	// the one Apps uses. Off by default: Apps and Files are both the management
	// side of the launcher, and a window that resized every time you crossed
	// between them would be moving for no reason the user asked for.
	SeparateSizes bool `json:"separateSizes"`
	// The remembered window geometry, one per layout — see WindowSize. AppsSize
	// is the shared one when SeparateSizes is off; FilesSize is only consulted
	// when it is on.
	AppsSize  WindowSize `json:"appsSize"`
	FilesSize WindowSize `json:"filesSize"`
	DockWidth int        `json:"dockWidth"`
	// The order items are listed in, one per surface — see SortOrder. Unlike the
	// window sizes these are never shared: the three surfaces are looked at for
	// different reasons, and "what did I touch last" is a useful order on Files
	// long before it is one on a row of launchers.
	DockSort  string `json:"dockSort"`
	AppsSort  string `json:"appsSort"`
	FilesSort string `json:"filesSort"`
	// FilesDirsFirst keeps folders above files on the Files tab whatever the
	// order is, the way Explorer does. On by default, so it is read through a
	// pointer — see loadConfig.
	FilesDirsFirst bool `json:"filesDirsFirst"`
	// DockRecentFirst floats what has been launched to the front of the Dock
	// strip, ahead of DockSort. Only the *setting* is stored: the history it
	// works on is per process and never written down — see KobaService.markUsed.
	DockRecentFirst bool `json:"dockRecentFirst"`
	// PrefetchIcons fills the icon cache in the background after koba starts,
	// instead of leaving every icon to be extracted by the listing that first
	// needs it. On by default — koba is normally started at sign-in and used
	// much later, so the one listing that pays for the extraction is also the
	// first one the user ever sees. Read through a pointer for the same reason
	// AlwaysOnTop is: a config written before this existed must not read as off.
	PrefetchIcons bool `json:"prefetchIcons"`
}

// WindowSize is a remembered window geometry in device-independent pixels. A
// zero value means "never saved", and the window keeps whatever size it has.
type WindowSize struct {
	Width  int `json:"width"`
	Height int `json:"height"`
}

// The layouts the window size is remembered for. The Dock strip is one, and
// only its **width** is kept — its height is one row of icons, measured from
// what is on screen, so a stored height would be a stale guess at something the
// frontend recomputes anyway.
//
// The management side is normally the other one, stored under LayoutApps and
// used by Apps and Files alike. SeparateSizes splits it in two, for anyone who
// wants a short wide launcher grid and a tall file browser; LayoutFiles is what
// Files uses then. Which of the two a tab maps to is decided in the frontend,
// because that is where the *layout* has to collapse as well as the size: a
// layout that changed between Apps and Files would re-centre the window on
// every crossing, even with both sizes equal.
const (
	LayoutApps  = "apps"
	LayoutFiles = "files"
	LayoutDock  = "dock"
)

// windowSizeLimit is the largest geometry that will be stored, a guard against
// a hand-edited or corrupted config asking for a window bigger than any screen.
const windowSizeLimit = 10000

// validWindowSize drops anything not usable as a size. Zero is the "unset"
// value and stays zero, so callers can tell "no preference" from a real size.
func validWindowSize(size WindowSize) WindowSize {
	if size.Width < 0 || size.Width > windowSizeLimit {
		size.Width = 0
	}
	if size.Height < 0 || size.Height > windowSizeLimit {
		size.Height = 0
	}
	return size
}

// The surfaces that list items, each with a sort order of its own. They are the
// three tabs, lowercased — the frontend names one when it asks for a listing, so
// the order lives in exactly one place instead of being passed in on every call.
// Anything else (the category panel) sorts by name.
const (
	SurfaceDock  = "dock"
	SurfaceApps  = "apps"
	SurfaceFiles = "files"
)

// How a listing is ordered. Name is alphabetical, koba's original and default
// order; Modified is by modification time, **newest first** — the point of
// asking for it is to find what you were just working on.
const (
	SortName     = "name"
	SortModified = "modified"
)

// validSortOrder falls back to name for anything unrecognised, including the
// empty string a config written before this setting existed will have.
func validSortOrder(order string) string {
	if order == SortModified {
		return SortModified
	}
	return SortName
}

// What opens an item with the mouse. Double is koba's own default — the grid
// is also a place where things are selected, renamed and dragged, and a stray
// click should not launch anything. Single is the Explorer option of the same
// name, for people who keep Windows that way.
//
// Only an unmodified left click ever activates. Ctrl/Shift-click are selection
// gestures and right-click opens the menu, so neither can open anything even in
// single mode — that is what makes the setting usable at all.
const (
	ActivationDouble = "double"
	ActivationSingle = "single"
)

// validActivation falls back to double for anything unrecognised, including
// the empty string a config written before this setting existed will have.
func validActivation(mode string) string {
	if mode == ActivationSingle {
		return ActivationSingle
	}
	return ActivationDouble
}

// The Dock tab was called **Line** — after its shape rather than its job —
// until the name was changed to say what it is for. Everything it owns was
// stored under a `line*` key, and those keys are still read when the `dock*`
// one is absent, so renaming it does not silently reset anyone's launcher.
//
// Further back it was not a tab at all but a *mode* the Apps grid was put into,
// stored as `"viewMode": "line"`. That still means the same thing to whoever
// set it — they wanted the strip — so it is honoured too, and
// legacyViewModeLine is the string that says so.
const legacyViewModeLine = "line"

// defaultHotkey is the global shortcut koba ships with.
const defaultHotkey = "Ctrl+Alt+K"

// The modifiers a hotkey may use, in the order they are written back. The
// Windows key is deliberately absent: the shell reserves most Win+key
// combinations, so the setting would frequently fail to register — and Wails
// spells that modifier "Super", which is not what is printed on the key.
var hotkeyModifiers = []string{"Ctrl", "Alt", "Shift"}

// hotkeyNamedKeys are the non-character keys a hotkey may end on, mapped from
// the lowercase spelling Wails parses to the one shown in Settings.
var hotkeyNamedKeys = map[string]string{
	"space":     "Space",
	"enter":     "Enter",
	"return":    "Return",
	"escape":    "Escape",
	"tab":       "Tab",
	"backspace": "Backspace",
	"delete":    "Delete",
	"home":      "Home",
	"end":       "End",
	"page up":   "Page Up",
	"page down": "Page Down",
	"up":        "Up",
	"down":      "Down",
	"left":      "Left",
	"right":     "Right",
}

// normalizeHotkey validates an accelerator and returns it in koba's canonical
// spelling (modifiers in hotkeyModifiers order, then the key). The string it
// returns is what gets stored, shown, and handed to Wails — Wails re-parses and
// re-orders it itself, so any equivalent spelling would register the same
// combination, but one canonical form keeps "did this change?" a string
// comparison.
//
// A hotkey must include Ctrl or Alt. It is global — it fires while the user is
// typing in another application — so a bare key, or one held only with Shift,
// would take that key away from every other program on the machine.
func normalizeHotkey(hotkey string) (string, error) {
	parts := strings.Split(hotkey, "+")
	if len(parts) < 2 {
		return "", fmt.Errorf("%q needs a modifier and a key, like %s", hotkey, defaultHotkey)
	}

	var mods []string
	for _, part := range parts[:len(parts)-1] {
		part = strings.TrimSpace(part)
		known := ""
		for _, mod := range hotkeyModifiers {
			if strings.EqualFold(part, mod) {
				known = mod
				break
			}
		}
		if known == "" {
			return "", fmt.Errorf("%q is not one of %s", part, strings.Join(hotkeyModifiers, ", "))
		}
		if slices.Contains(mods, known) {
			return "", fmt.Errorf("%s is given twice", known)
		}
		mods = append(mods, known)
	}
	if !slices.Contains(mods, "Ctrl") && !slices.Contains(mods, "Alt") {
		return "", fmt.Errorf("a global hotkey must include Ctrl or Alt")
	}
	// Back into the fixed order, so Alt+Ctrl+K and Ctrl+Alt+K are one string.
	sorted := make([]string, 0, len(mods))
	for _, mod := range hotkeyModifiers {
		if slices.Contains(mods, mod) {
			sorted = append(sorted, mod)
		}
	}

	key, err := normalizeHotkeyKey(parts[len(parts)-1])
	if err != nil {
		return "", err
	}
	return strings.Join(append(sorted, key), "+"), nil
}

// normalizeHotkeyKey validates the final component of a hotkey: a single
// character, a function key, or one of hotkeyNamedKeys.
func normalizeHotkeyKey(key string) (string, error) {
	key = strings.TrimSpace(key)
	if named, ok := hotkeyNamedKeys[strings.ToLower(key)]; ok {
		return named, nil
	}
	if fn := strings.ToUpper(key); len(fn) >= 2 && fn[0] == 'F' {
		if n, err := strconv.Atoi(fn[1:]); err == nil && n >= 1 && n <= 24 {
			return fn, nil
		}
	}
	if utf8.RuneCountInString(key) == 1 {
		return strings.ToUpper(key), nil
	}
	return "", fmt.Errorf("%q is not a key koba can bind", key)
}

// validHotkey snaps an unusable hotkey back to the default, so a config written
// before the setting existed — or edited by hand into nonsense — still leaves
// the launcher reachable from the keyboard.
func validHotkey(hotkey string) string {
	normalized, err := normalizeHotkey(hotkey)
	if err != nil {
		return defaultHotkey
	}
	return normalized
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
		Hotkey:         defaultHotkey,
		Activation:     ActivationDouble,
		DockSort:       SortName,
		AppsSort:       SortName,
		FilesSort:      SortName,
		FilesDirsFirst: true,
		PrefetchIcons:  true,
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
		// DockTab defaults to off, so a plain bool would say enough — except
		// that "absent" is what tells us to look at the settings it replaced.
		DockTab  *bool  `json:"dockTab"`
		ViewMode string `json:"viewMode"` // replaced by LineTab, then DockTab
		// Folders-above-files defaults to on, so it needs the pointer for the
		// same reason AlwaysOnTop does.
		FilesDirsFirst *bool `json:"filesDirsFirst"`
		// On by default too — same pointer, same reason.
		PrefetchIcons *bool `json:"prefetchIcons"`
		// Off by default like DockTab, and absent has to be told from false for
		// the same reason: it is what sends us to the line* spelling.
		DockRecentFirst *bool `json:"dockRecentFirst"`
		// What the Dock's four settings were stored under while the tab was
		// called Line. Read only when the dock* key is absent — see
		// legacyViewModeLine. The two that default to off take a pointer for
		// exactly that reason: false and absent have to be told apart here even
		// though they mean the same thing to the rest of the program.
		LineTab         *bool  `json:"lineTab"`
		LineSort        string `json:"lineSort"`
		LineWidth       int    `json:"lineWidth"`
		LineRecentFirst *bool  `json:"lineRecentFirst"`
	}
	if err := json.Unmarshal(data, &stored); err != nil {
		return cfg, fmt.Errorf("parse %s: %w", path, err)
	}
	if stored.Root != "" {
		cfg.Root = stored.Root
	}
	cfg.IconSize = validIconSize(stored.IconSize)
	cfg.IconResolution = validIconResolution(stored.IconResolution)
	cfg.Hotkey = validHotkey(stored.Hotkey)
	// A config written while the tab was called Line — or, further back, while
	// it was a view mode — still asks for the strip, so honour it. Each older
	// spelling is consulted only when everything newer is absent: reading one
	// that is merely *present* would undo switching the Dock off on every load.
	switch {
	case stored.DockTab != nil:
		cfg.DockTab = *stored.DockTab
	case stored.LineTab != nil:
		cfg.DockTab = *stored.LineTab
	default:
		cfg.DockTab = stored.ViewMode == legacyViewModeLine
	}
	cfg.HideOnBlur = stored.HideOnBlur
	cfg.SeparateSizes = stored.SeparateSizes
	cfg.Activation = validActivation(stored.Activation)
	cfg.AppsSize = validWindowSize(stored.AppsSize)
	cfg.FilesSize = validWindowSize(stored.FilesSize)
	// The Dock's other three, each falling back to its line* spelling. An empty
	// string and a zero width are "absent" for free; the boolean needs the
	// pointer to say the same thing.
	cfg.DockWidth = validWindowSize(WindowSize{Width: orDefault(stored.DockWidth, stored.LineWidth)}).Width
	cfg.DockSort = validSortOrder(orDefault(stored.DockSort, stored.LineSort))
	cfg.AppsSort = validSortOrder(stored.AppsSort)
	cfg.FilesSort = validSortOrder(stored.FilesSort)
	switch {
	case stored.DockRecentFirst != nil:
		cfg.DockRecentFirst = *stored.DockRecentFirst
	case stored.LineRecentFirst != nil:
		cfg.DockRecentFirst = *stored.LineRecentFirst
	}
	if stored.FilesDirsFirst != nil {
		cfg.FilesDirsFirst = *stored.FilesDirsFirst
	}
	if stored.PrefetchIcons != nil {
		cfg.PrefetchIcons = *stored.PrefetchIcons
	}
	if stored.AlwaysOnTop != nil {
		cfg.AlwaysOnTop = *stored.AlwaysOnTop
	}
	if stored.Transparent != nil {
		cfg.Transparent = *stored.Transparent
	}
	return cfg, nil
}

// orDefault returns value unless it is the zero one, in which case it returns
// fallback. It is how a setting reads its own older spelling: for a string or a
// number the zero value already means "the key was not there".
func orDefault[T comparable](value, fallback T) T {
	var zero T
	if value == zero {
		return fallback
	}
	return value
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
