package main

import (
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
)

// The two fixed sub-directories of the working directory. Prototype behaviour
// (see README): Apps holds shortcuts that are executed, Files holds files
// that are opened the same way Explorer would open them.
const (
	categoryApps  = "Apps"
	categoryFiles = "Files"

	// legacyCategoryApps is what Apps/ used to be called; see ensureDirs.
	legacyCategoryApps = "Programs"
)

// Entry is a single launchable/openable item shown in the UI.
type Entry struct {
	Name string `json:"name"` // Display name (for Apps the trailing .lnk is stripped).
	Path string `json:"path"` // Absolute path used to open/launch the item.
	Icon string `json:"icon"` // Associated icon as a PNG data URL; empty if extraction failed.
	// ModTime is the modification time in Unix milliseconds — what the modified
	// sort order sorts on. It is carried on the entry rather than kept to the
	// backend so the frontend can show it later without a second listing; an
	// unreadable entry stamps as 0 and sorts last.
	ModTime int64 `json:"modTime"`
	IsDir   bool  `json:"isDir"` // Whether the entry is a directory.
}

// KobaService is the launcher backend exposed to the frontend. Only the
// exported methods (Root, List, Open, ...) are reachable from JS/TS.
type KobaService struct {
	// pickExe prompts the user for an executable and returns its path (empty
	// when cancelled). Injected from main so the service stays free of the GUI
	// toolkit and the non-Windows build. May be nil in headless/server mode.
	pickExe func() (string, error)

	// pickDir is the same, for choosing the working directory in Settings.
	pickDir func(current string) (string, error)

	// onRootChanged lets main tell the launcher window to reload after the
	// working directory moves. May be nil.
	onRootChanged func(root string)

	// onIconsChanged is the same for either icon setting. May be nil.
	onIconsChanged func(size string)

	// onDockTabChanged tells the launcher window that the Dock tab has been
	// switched on or off, so it can add or drop it. The window resizing that
	// follows is the frontend's job, not main's: only the page can measure how
	// tall one row of icons actually is. May be nil.
	onDockTabChanged func(on bool)

	// onSeparateSizesChanged tells the launcher window that Apps and Files no
	// longer share a remembered size, or do again, so it can re-apply. May be
	// nil.
	onSeparateSizesChanged func(on bool)

	// onActivationChanged tells the launcher window that single/double click
	// has been switched. May be nil.
	onActivationChanged func(mode string)

	// onSortChanged tells the launcher window that a surface's order has moved,
	// so it re-lists. It carries nothing: the order is applied by the backend
	// while listing, so all the frontend has to do is ask again. May be nil.
	onSortChanged func()

	// onAlwaysOnTopChanged applies the window flag; only the backend can.
	onAlwaysOnTopChanged func(on bool)

	// onTransparentChanged tells the launcher window to repaint its panel.
	onTransparentChanged func(on bool)

	// onHotkeyChanged rebinds the global shortcut. Only the backend owns the
	// registration, and it is the one thing here that can be refused by the
	// operating system — another application may already hold the combination —
	// so unlike the other handlers it reports an error.
	onHotkeyChanged func(from, to string) error

	mu              sync.Mutex
	root            string     // working directory; changeable from Settings
	iconSize        string     // grid icon size tier; changeable from Settings
	iconResolution  int        // extraction size in pixels; ditto
	alwaysOnTop     bool       // launcher floats above other windows
	transparent     bool       // desktop shows through the launcher's panel
	hotkey          string     // global show/hide shortcut
	dockTab         bool       // the Dock strip is offered as a tab
	hideOnBlur      bool       // the Dock tab disappears when it loses focus
	separateSizes   bool       // Files keeps a window size of its own
	activation      string     // what opens an item: double or single click
	appsSize        WindowSize // remembered geometry, per layout
	filesSize       WindowSize
	dockWidth       int
	dockSort        string // listing order, per surface
	appsSort        string
	filesSort       string
	filesDirsFirst  bool // folders above files on Files
	dockRecentFirst bool // what has been launched leads the Dock strip
	prefetchIcons   bool // fill the icon cache in the background after starting
	// prefetchStop calls off the walk in flight; nil when none is running. See
	// startPrefetch — closing it is how a new root or resolution replaces a walk
	// whose results it has just invalidated.
	prefetchStop chan struct{}
	// The use history behind dockRecentFirst: usedKey -> the value useSeq had
	// when it was last launched, so a plain "greater is more recent" comparison
	// orders them. It lives here and nowhere else — see markUsed.
	used   map[string]int64
	useSeq int64
	icons  map[string]cachedIcon // iconKey -> extracted artwork
}

// cachedIcon is one extraction, kept with the stamp of the file it was taken
// from so a replaced file is noticed rather than answered from the cache.
type cachedIcon struct {
	icon  string // PNG data URL, empty when extraction failed
	stamp string // see iconStamp
}

// NewKobaService creates the service from the stored configuration.
func NewKobaService(cfg Config) *KobaService {
	return &KobaService{
		root:           cfg.Root,
		iconSize:       validIconSize(cfg.IconSize),
		iconResolution: validIconResolution(cfg.IconResolution),
		alwaysOnTop:    cfg.AlwaysOnTop,
		transparent:    cfg.Transparent,
		hotkey:         validHotkey(cfg.Hotkey),
		dockTab:        cfg.DockTab,
		hideOnBlur:     cfg.HideOnBlur,
		separateSizes:  cfg.SeparateSizes,
		activation:     validActivation(cfg.Activation),
		appsSize:       validWindowSize(cfg.AppsSize),
		filesSize:      validWindowSize(cfg.FilesSize),
		dockWidth:      validWindowSize(WindowSize{Width: cfg.DockWidth}).Width,
		dockSort:       validSortOrder(cfg.DockSort),
		appsSort:       validSortOrder(cfg.AppsSort),
		filesSort:      validSortOrder(cfg.FilesSort),
		filesDirsFirst: cfg.FilesDirsFirst,
		// Deliberately not loaded from anywhere: the use history starts empty
		// every run, so the strip opens in its base order and drifts towards
		// whatever this session turns out to be about.
		dockRecentFirst: cfg.DockRecentFirst,
		prefetchIcons:   cfg.PrefetchIcons,
		used:            make(map[string]int64),
		icons:           make(map[string]cachedIcon),
	}
}

// Version is the version the launcher shows beside its tabs: 0.1.3+DEV /
// 0.1.3+Local for builds made here, the plain version for a release (see
// displayVersion).
func (s *KobaService) Version() string {
	return displayVersion()
}

// AlwaysOnTop reports whether the launcher floats above other windows.
func (s *KobaService) AlwaysOnTop() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.alwaysOnTop
}

// SetAlwaysOnTop turns the launcher's always-on-top flag on or off and persists
// it. Only the backend can move the window flag, so main injects the handler.
func (s *KobaService) SetAlwaysOnTop(on bool) error {
	s.mu.Lock()
	s.alwaysOnTop = on
	s.mu.Unlock()

	if s.onAlwaysOnTopChanged != nil {
		s.onAlwaysOnTopChanged(on)
	}
	return s.persist()
}

// Transparent reports whether the desktop shows through the launcher's panel.
func (s *KobaService) Transparent() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.transparent
}

// SetTransparent turns the launcher's see-through panel on or off and persists
// it. The window itself is always created transparent — what this changes is
// how opaque the frontend paints its panel, which is what the transparency
// actually looks like and, unlike the window flag, can be changed without
// recreating the window.
func (s *KobaService) SetTransparent(on bool) error {
	s.mu.Lock()
	s.transparent = on
	s.mu.Unlock()

	if s.onTransparentChanged != nil {
		s.onTransparentChanged(on)
	}
	return s.persist()
}

// DockTab reports whether the Dock strip is offered as a tab. Dock shows the
// same shortcuts Apps does, as one endless row instead of a grid; it is a third
// tab rather than a mode Apps is put into, so Apps and Files keep their editing
// layouts whether or not it is on.
func (s *KobaService) DockTab() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.dockTab
}

// SetDockTab adds or drops the Dock tab and persists it.
func (s *KobaService) SetDockTab(on bool) error {
	s.mu.Lock()
	unchanged := s.dockTab == on
	s.dockTab = on
	s.mu.Unlock()

	if err := s.persist(); err != nil {
		return err
	}
	if !unchanged && s.onDockTabChanged != nil {
		s.onDockTabChanged(on)
	}
	return nil
}

// WindowSize returns the geometry remembered for a layout, or a zero size when
// none has been stored — the caller then leaves the window as it is. An
// unknown layout name is a zero size too, for the same reason.
//
// The window is *not* restored from Go at creation time. The frontend does it
// on mount, because it is the only side that knows which layout is on screen,
// and in Dock mode it has to measure the height anyway. Doing half of it here
// would mean two places deciding the same thing. The window starts hidden, so
// the one resize this costs is never seen.
func (s *KobaService) WindowSize(layout string) WindowSize {
	s.mu.Lock()
	defer s.mu.Unlock()
	switch layout {
	case LayoutApps:
		return s.appsSize
	case LayoutFiles:
		return s.filesSize
	case LayoutDock:
		return WindowSize{Width: s.dockWidth}
	}
	return WindowSize{}
}

// SetWindowSize remembers the geometry for a layout. The Dock strip keeps its
// width only: its height is one row of icons and is measured from what is on
// screen every time, so storing one would only preserve a stale guess.
func (s *KobaService) SetWindowSize(layout string, width, height int) error {
	size := validWindowSize(WindowSize{Width: width, Height: height})

	s.mu.Lock()
	switch layout {
	case LayoutApps:
		s.appsSize = size
	case LayoutFiles:
		s.filesSize = size
	case LayoutDock:
		s.dockWidth = size.Width
	default:
		s.mu.Unlock()
		return fmt.Errorf("unknown layout %q", layout)
	}
	s.mu.Unlock()

	return s.persist()
}

// Activation returns what opens an item with the mouse: double or single click.
func (s *KobaService) Activation() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.activation
}

// SetActivation changes whether a single click opens an item and persists it.
// Unrecognised names fall back to double for the same reason SetIconSize falls
// back to medium: the frontend only knows the two, so a bad value must not be
// able to wedge the grid.
func (s *KobaService) SetActivation(mode string) (string, error) {
	mode = validActivation(mode)

	s.mu.Lock()
	unchanged := s.activation == mode
	s.activation = mode
	s.mu.Unlock()

	if err := s.persist(); err != nil {
		return mode, err
	}
	if !unchanged && s.onActivationChanged != nil {
		s.onActivationChanged(mode)
	}
	return mode, nil
}

// SortOrder returns the order a surface lists its items in — SortName or
// SortModified. An unknown surface sorts by name, which is what the category
// panel gets.
//
// The three surfaces are kept apart rather than sharing one order the way the
// window sizes do: they are looked at for different reasons, and "what did I
// touch last" is a useful order on Files long before it is one on a row of
// launchers.
func (s *KobaService) SortOrder(surface string) string {
	return s.sortFor(surface).order
}

// SetSortOrder changes a surface's listing order and persists it. Unrecognised
// orders fall back to name for the same reason SetIconSize falls back to
// medium — a bad value must not be able to wedge the grid — but an unknown
// *surface* is an error: it can only be a caller naming something that does not
// list anything, and silently sorting nothing would look like the setting had
// been applied.
func (s *KobaService) SetSortOrder(surface, order string) (string, error) {
	order = validSortOrder(order)

	s.mu.Lock()
	var unchanged bool
	switch surface {
	case SurfaceDock:
		unchanged = s.dockSort == order
		s.dockSort = order
	case SurfaceApps:
		unchanged = s.appsSort == order
		s.appsSort = order
	case SurfaceFiles:
		unchanged = s.filesSort == order
		s.filesSort = order
	default:
		s.mu.Unlock()
		return "", fmt.Errorf("unknown surface %q", surface)
	}
	s.mu.Unlock()

	if err := s.persist(); err != nil {
		return order, err
	}
	if !unchanged {
		s.notifySortChanged()
	}
	return order, nil
}

// FilesDirsFirst reports whether Files keeps folders above files whatever the
// order is. On by default, the way Explorer behaves: a folder is somewhere to
// go rather than something to open, and mixing the two into one date-ordered
// list makes navigating harder than it makes finding easier.
//
// It is a Files setting only. Dock and Apps list a category's shortcuts, and
// the frontend has already dropped the sub-directories from those — they are
// categories over in the panel, not grid items.
func (s *KobaService) FilesDirsFirst() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.filesDirsFirst
}

// SetFilesDirsFirst turns folders-above-files on or off and persists it.
func (s *KobaService) SetFilesDirsFirst(on bool) error {
	s.mu.Lock()
	unchanged := s.filesDirsFirst == on
	s.filesDirsFirst = on
	s.mu.Unlock()

	if err := s.persist(); err != nil {
		return err
	}
	if !unchanged {
		s.notifySortChanged()
	}
	return nil
}

// DockRecentFirst reports whether the Dock strip floats what has been launched
// to the front. The **setting** is persisted like any other; what is not is the
// history it works on — see markUsed.
func (s *KobaService) DockRecentFirst() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.dockRecentFirst
}

// SetDockRecentFirst turns "recently used first" on or off for the Dock strip
// and persists it. Switching it on does not conjure a history: nothing has been
// launched this run, so the strip stays in its base order until something is.
func (s *KobaService) SetDockRecentFirst(on bool) error {
	s.mu.Lock()
	unchanged := s.dockRecentFirst == on
	s.dockRecentFirst = on
	s.mu.Unlock()

	if err := s.persist(); err != nil {
		return err
	}
	if !unchanged {
		s.notifySortChanged()
	}
	return nil
}

// sortRule is how one surface orders a listing: the base order, whether folders
// are held above files, and whether what has been used is floated in front of
// all of it.
type sortRule struct {
	order       string
	dirsFirst   bool
	recentFirst bool
}

// sortFor resolves a surface to the rule it lists by.
func (s *KobaService) sortFor(surface string) sortRule {
	s.mu.Lock()
	defer s.mu.Unlock()
	switch surface {
	case SurfaceDock:
		return sortRule{order: s.dockSort, dirsFirst: true, recentFirst: s.dockRecentFirst}
	case SurfaceApps:
		return sortRule{order: s.appsSort, dirsFirst: true}
	case SurfaceFiles:
		return sortRule{order: s.filesSort, dirsFirst: s.filesDirsFirst}
	}
	// The category panel: not a surface the user sorts.
	return sortRule{order: SortName, dirsFirst: true}
}

// markUsed records that path has just been launched, so a strip set to
// recently-used-first can float it to the front.
//
// The history is **per process and never written down**. That is the point of
// it rather than a shortcut: the strip is meant to drift towards what this
// session is about, and a stored order would instead hand every new session the
// arrangement of the last one — a launcher that opens showing yesterday's work
// is further from what the user wants than one that opens in its base order.
// It also means there is nothing to prune, expire, or migrate.
//
// Everything opened is recorded, Files included, even though only Dock consults
// it: the alternative is for Open to know which tab called it, and a few unread
// entries cost less than that.
func (s *KobaService) markUsed(path string) {
	key := usedKey(path)
	if key == "" {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.useSeq++
	s.used[key] = s.useSeq
}

// usedRanks copies the use history for one sort. A copy, rather than a lookup
// per comparison: the comparator runs O(n log n) times and each lookup would
// otherwise take the service mutex.
func (s *KobaService) usedRanks() map[string]int64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	ranks := make(map[string]int64, len(s.used))
	for path, seq := range s.used {
		ranks[path] = seq
	}
	return ranks
}

// usedKey is how a path is filed in the use history: cleaned and lowercased,
// the way forget compares paths, so a launch and a listing agree on Windows'
// case-insensitive file names.
func usedKey(path string) string {
	if path == "" {
		return ""
	}
	return strings.ToLower(filepath.Clean(path))
}

func (s *KobaService) notifySortChanged() {
	if s.onSortChanged != nil {
		s.onSortChanged()
	}
}

// HideOnBlur reports whether the launcher puts itself away when it stops being
// the focused window.
func (s *KobaService) HideOnBlur() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.hideOnBlur
}

// SetHideOnBlur turns "hide when it loses focus" on or off and persists it.
//
// It is read live by the window's lost-focus handler in main rather than
// pushed to the frontend, so there is nothing to keep in sync. The handler
// only tells the frontend when the setting is on; the frontend then applies
// the other half of the rule — the **Dock tab only**. Apps and Files are where
// the things that legitimately take focus live (the native app picker behind
// the `+`, the properties sheet, a drag starting in Explorer), and a window
// that vanished for those would be unusable rather than tidy.
func (s *KobaService) SetHideOnBlur(on bool) error {
	s.mu.Lock()
	s.hideOnBlur = on
	s.mu.Unlock()
	return s.persist()
}

// SeparateSizes reports whether Files remembers a window size of its own rather
// than sharing the one Apps uses. Off by default: both are the management side
// of the launcher, so a window that resized on every crossing between them
// would be moving for no reason the user asked for. On, it is the old
// behaviour — a short wide launcher grid and a tall file browser.
func (s *KobaService) SeparateSizes() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.separateSizes
}

// SetSeparateSizes splits the remembered geometry between Apps and Files, or
// puts it back together, and persists it. The stored sizes are left alone: the
// shared one has always lived under LayoutApps, so switching this on hands
// Files whatever it last had to itself, and switching it off gives both tabs
// the size Apps was using.
func (s *KobaService) SetSeparateSizes(on bool) error {
	s.mu.Lock()
	unchanged := s.separateSizes == on
	s.separateSizes = on
	s.mu.Unlock()

	if err := s.persist(); err != nil {
		return err
	}
	if !unchanged && s.onSeparateSizesChanged != nil {
		s.onSeparateSizesChanged(on)
	}
	return nil
}

// Hotkey returns the global shortcut that shows and hides the launcher.
func (s *KobaService) Hotkey() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.hotkey
}

// DefaultHotkey is the combination koba ships with, for Settings' "reset".
func (s *KobaService) DefaultHotkey() string {
	return defaultHotkey
}

// SetHotkey rebinds the global show/hide shortcut and persists it. Rebinding is
// attempted *before* anything is stored: the operating system can refuse a
// combination another application already owns, and a config naming a shortcut
// that is not actually bound would leave the launcher unreachable from the
// keyboard with Settings claiming otherwise. On refusal the old hotkey stays
// registered and the error is passed back to the settings window.
func (s *KobaService) SetHotkey(hotkey string) (string, error) {
	normalized, err := normalizeHotkey(hotkey)
	if err != nil {
		return s.Hotkey(), err
	}

	s.mu.Lock()
	previous := s.hotkey
	s.mu.Unlock()
	if normalized == previous {
		return previous, nil
	}

	if s.onHotkeyChanged != nil {
		if err := s.onHotkeyChanged(previous, normalized); err != nil {
			return previous, err
		}
	}

	s.mu.Lock()
	s.hotkey = normalized
	s.mu.Unlock()
	return normalized, s.persist()
}

// IconSize returns the current grid icon size tier.
func (s *KobaService) IconSize() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.iconSize
}

// SetIconSize changes the grid's icon size and persists it. Unrecognised names
// fall back to medium rather than erroring, so the setting can never wedge the
// grid at a size the frontend has no layout for. It does **not** touch the
// extraction resolution: the two are independent, and Settings pairs them by
// pre-selecting RecommendedIconResolution, which the user is free to override.
func (s *KobaService) SetIconSize(size string) (string, error) {
	size = validIconSize(size)

	s.mu.Lock()
	unchanged := s.iconSize == size
	s.iconSize = size
	s.mu.Unlock()

	if err := s.persist(); err != nil {
		return size, err
	}
	if !unchanged {
		s.notifyIconsChanged()
	}
	return size, nil
}

// IconResolution returns the pixel size icons are extracted at.
func (s *KobaService) IconResolution() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.iconResolution
}

// IconResolutions returns the sizes the shell actually holds artwork at, for
// the Settings picker to offer.
func (s *KobaService) IconResolutions() []int {
	return append([]int(nil), iconResolutions...)
}

// RecommendedIconResolution is the extraction size Settings pre-selects when
// the grid's icon size changes.
func (s *KobaService) RecommendedIconResolution(size string) int {
	return recommendedIconResolution(size)
}

// SetIconResolution changes the size icons are extracted at and persists it.
func (s *KobaService) SetIconResolution(px int) (int, error) {
	px = validIconResolution(px)

	s.mu.Lock()
	unchanged := s.iconResolution == px
	s.iconResolution = px
	// The cache is keyed by extraction size, so entries for the other
	// resolutions stay valid — going back to one already seen costs nothing.
	s.mu.Unlock()

	if err := s.persist(); err != nil {
		return px, err
	}
	if !unchanged {
		s.notifyIconsChanged()
	}
	return px, nil
}

func (s *KobaService) notifyIconsChanged() {
	// The extraction size is part of the cache key, so a resolution change
	// leaves the whole tree uncached again — start the walk over on it. A mere
	// size change finds everything already there and costs a pass of map
	// lookups.
	s.startPrefetch()
	if s.onIconsChanged != nil {
		s.onIconsChanged(s.IconSize())
	}
}

// iconPixels is the size icons are extracted at.
func (s *KobaService) iconPixels() int {
	return s.IconResolution()
}

// persist writes the whole configuration, so changing one setting never drops
// another.
func (s *KobaService) persist() error {
	s.mu.Lock()
	cfg := Config{
		Root:           s.root,
		IconSize:       s.iconSize,
		IconResolution: s.iconResolution,
		AlwaysOnTop:    s.alwaysOnTop,
		Transparent:    s.transparent,
		Hotkey:         s.hotkey,
		DockTab:        s.dockTab,
		HideOnBlur:     s.hideOnBlur,
		SeparateSizes:  s.separateSizes,
		Activation:     s.activation,
		AppsSize:       s.appsSize,
		FilesSize:      s.filesSize,
		DockWidth:      s.dockWidth,
		DockSort:       s.dockSort,
		AppsSort:       s.appsSort,
		FilesSort:      s.filesSort,
		FilesDirsFirst: s.filesDirsFirst,
		// The setting is stored; the history it acts on is not.
		DockRecentFirst: s.dockRecentFirst,
		PrefetchIcons:   s.prefetchIcons,
	}
	s.mu.Unlock()
	return saveConfig(cfg)
}

// ensureDirs creates the working directory and its Apps/Files children.
func (s *KobaService) ensureDirs() error {
	return ensureDirsAt(s.rootDir())
}

// ensureDirsAt prepares an arbitrary directory for use as a working root, so
// Settings can validate a candidate before committing to it.
func ensureDirsAt(root string) error {
	if err := os.MkdirAll(root, 0o755); err != nil {
		return fmt.Errorf("create %s: %w", root, err)
	}
	if err := migrateLegacyApps(root); err != nil {
		return err
	}

	for _, dir := range []string{
		filepath.Join(root, categoryApps),
		filepath.Join(root, categoryFiles),
	} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return fmt.Errorf("create %s: %w", dir, err)
		}
	}
	return nil
}

// migrateLegacyApps renames a pre-existing Programs/ to Apps/, so upgrading
// keeps the shortcuts and categories the user already registered. It only acts
// when Apps/ is not there yet: once both exist the old directory is somebody
// else's, and silently merging two trees is worse than leaving one behind.
func migrateLegacyApps(root string) error {
	legacy := filepath.Join(root, legacyCategoryApps)
	if _, err := os.Stat(legacy); err != nil {
		return nil // nothing to carry over
	}
	current := filepath.Join(root, categoryApps)
	if _, err := os.Stat(current); err == nil {
		return nil
	} else if !os.IsNotExist(err) {
		return err
	}
	if err := os.Rename(legacy, current); err != nil {
		return fmt.Errorf("rename %s to %s: %w", legacy, current, err)
	}
	return nil
}

// rootDir returns the current working directory. Settings can change it while
// the launcher is running, so every path is built from this rather than from a
// field read directly.
func (s *KobaService) rootDir() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.root
}

// Root returns the working directory (shown in the UI header and in Settings).
func (s *KobaService) Root() string {
	return s.rootDir()
}

// DefaultRoot returns the working directory koba uses when nothing has been
// configured, so Settings can offer a "reset" without duplicating the rule.
func (s *KobaService) DefaultRoot() (string, error) {
	return defaultRoot()
}

// SetRoot moves the launcher to a different working directory and persists the
// choice. The directory is created (with its Apps/ and Files/ children) if it
// does not exist; nothing is copied out of the old one — the point is to point
// koba at a directory the user already keeps, not to migrate their data.
// It returns the resolved absolute path.
func (s *KobaService) SetRoot(path string) (string, error) {
	path = strings.TrimSpace(path)
	if path == "" {
		return "", fmt.Errorf("the working directory cannot be empty")
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		return "", err
	}
	if info, err := os.Stat(abs); err == nil && !info.IsDir() {
		return "", fmt.Errorf("%s is a file, not a directory", abs)
	}
	if err := ensureDirsAt(abs); err != nil {
		return "", err
	}

	s.mu.Lock()
	unchanged := pathsEqual(s.root, abs)
	s.root = abs
	// Icons are cached by path, and the paths under the old root are gone from
	// the UI — drop the lot rather than let a stale tree accumulate. The use
	// history goes with them for the same reason: none of what was launched is
	// in the launcher any more.
	s.icons = make(map[string]cachedIcon)
	s.used = make(map[string]int64)
	s.mu.Unlock()

	// The walk in flight is filling the cache for a tree nobody is looking at
	// any more; this restarts it on the new one.
	s.startPrefetch()

	if err := s.persist(); err != nil {
		return abs, err
	}
	if !unchanged && s.onRootChanged != nil {
		s.onRootChanged(abs)
	}
	return abs, nil
}

// Refresh forgets every extracted icon, at every resolution, so the next
// listing asks the shell again; the frontend then reloads what it shows. It is
// the way out of artwork the stamp cannot see change — a shortcut whose target
// exe was rebuilt with a new icon while the .lnk itself stayed as it was. The
// working directory's folders are recreated if they went missing, and the
// prefetch walk starts over on the empty cache. The use history is kept: it
// is not something the files can make stale.
func (s *KobaService) Refresh() error {
	s.mu.Lock()
	s.icons = make(map[string]cachedIcon)
	s.mu.Unlock()
	if err := s.ensureDirs(); err != nil {
		return err
	}
	s.startPrefetch()
	return nil
}

// PickRoot opens the native folder picker starting at the current working
// directory and returns the chosen path, or "" when the user cancels. Choosing
// does not apply it — the settings window still has to call SetRoot.
func (s *KobaService) PickRoot() (string, error) {
	if s.pickDir == nil {
		return "", fmt.Errorf("choosing a folder is not available in this build")
	}
	return s.pickDir(s.rootDir())
}

// CategoryRoot returns the absolute path of a category's directory, used by the
// frontend as the starting point for navigating the Files tree.
func (s *KobaService) CategoryRoot(category string) (string, error) {
	return s.categoryDir(category)
}

// List returns the entries in the given category ("Apps" or "Files"), in the
// default order — directories first and then alphabetically. It is not what the
// grid calls: the tabs name their surface so they get the order set for it.
func (s *KobaService) List(category string) ([]Entry, error) {
	dir, err := s.categoryDir(category)
	if err != nil {
		return nil, err
	}
	return s.listDir(dir, "")
}

// ListDir returns the entries directly inside dir, ordered for the surface that
// is about to show them (SurfaceDock, SurfaceApps or SurfaceFiles; anything
// else, including "", takes the default name order — that is what the category
// panel asks for). Naming the surface rather than passing an order keeps the
// setting in one place: nothing has to be re-read by the frontend when it
// changes, only re-listed. dir is confined to the working directory.
func (s *KobaService) ListDir(dir, surface string) ([]Entry, error) {
	if err := s.validatePath(dir); err != nil {
		return nil, err
	}
	return s.listDir(dir, surface)
}

// listDir reads dir and builds the entry list, sorted for surface.
func (s *KobaService) listDir(dir, surface string) ([]Entry, error) {
	items, err := os.ReadDir(dir)
	if err != nil {
		return nil, fmt.Errorf("read %s: %w", dir, err)
	}

	entries := make([]Entry, 0, len(items))
	for _, item := range items {
		name := item.Name()
		if strings.HasPrefix(name, ".") {
			continue // skip dotfiles
		}
		full := filepath.Join(dir, name)
		entries = append(entries, Entry{
			Name:    displayName(name),
			Path:    full,
			Icon:    s.icon(full, item),
			ModTime: modTimeMillis(item),
			IsDir:   item.IsDir(),
		})
	}

	rule := s.sortFor(surface)
	var ranks map[string]int64
	if rule.recentFirst {
		ranks = s.usedRanks()
	}
	sort.Slice(entries, func(i, j int) bool {
		if rule.dirsFirst && entries[i].IsDir != entries[j].IsDir {
			return entries[i].IsDir // directories first
		}
		// What has been launched this run leads, most recent first; everything
		// else keeps the base order behind it. Never launched ranks 0, so the
		// untouched items simply stay where they were.
		if ranks != nil {
			ri, rj := ranks[usedKey(entries[i].Path)], ranks[usedKey(entries[j].Path)]
			if ri != rj {
				return ri > rj
			}
		}
		// Newest first: the reason to ask for this order is to find what you
		// were last working on. Two files written in the same millisecond — a
		// whole tree unpacked at once — fall through to the name, so the list
		// still has one fixed order rather than whatever ReadDir handed back.
		if rule.order == SortModified && entries[i].ModTime != entries[j].ModTime {
			return entries[i].ModTime > entries[j].ModTime
		}
		return strings.ToLower(entries[i].Name) < strings.ToLower(entries[j].Name)
	})
	return entries, nil
}

// modTimeMillis is the entry's modification time in Unix milliseconds, or 0
// when it cannot be read — which sorts it last under the modified order rather
// than dropping it from the listing.
func modTimeMillis(entry fs.DirEntry) int64 {
	info, err := entry.Info()
	if err != nil {
		return 0
	}
	return info.ModTime().UnixMilli()
}

// registerDropped copies a dropped file into the appropriate directory and
// returns the destination base name. Routing (see README):
//   - .lnk shortcuts        -> Apps/
//   - any other file        -> Files/, or, when the Files tab is the one being
//     viewed, the directory it is currently showing
//     (filesDir).
//
// A same-named entry already present at the destination is reported as an
// error (no overwrite). Directories are not supported.
func (s *KobaService) registerDropped(srcPath, tab, filesDir string) (string, error) {
	info, err := os.Stat(srcPath)
	if err != nil {
		return "", fmt.Errorf("%s: %w", filepath.Base(srcPath), err)
	}
	if info.IsDir() {
		return "", fmt.Errorf("%s: directories are not supported", filepath.Base(srcPath))
	}

	destDir, err := s.dropDestination(srcPath, tab, filesDir)
	if err != nil {
		return "", err
	}
	dest := filepath.Join(destDir, filepath.Base(srcPath))

	if _, err := os.Stat(dest); err == nil {
		return "", fmt.Errorf("%s already exists", filepath.Base(dest)) // duplicate
	} else if !os.IsNotExist(err) {
		return "", err
	}

	if err := copyFile(srcPath, dest); err != nil {
		return "", fmt.Errorf("%s: %w", filepath.Base(srcPath), err)
	}
	return filepath.Base(dest), nil
}

// dropDestination resolves the target directory for a dropped file, keeping the
// result inside the working directory.
func (s *KobaService) dropDestination(srcPath, tab, filesDir string) (string, error) {
	if strings.EqualFold(filepath.Ext(srcPath), ".lnk") {
		return filepath.Join(s.rootDir(), categoryApps), nil
	}
	// Non-shortcut: drop into the Files directory currently being viewed, else
	// the Files root.
	if tab == categoryFiles && filesDir != "" {
		if err := s.validatePath(filesDir); err != nil {
			return "", err
		}
		return filesDir, nil
	}
	return filepath.Join(s.rootDir(), categoryFiles), nil
}

// copyFile copies src to dst, failing if dst already exists (O_EXCL).
func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()

	out, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		os.Remove(dst)
		return err
	}
	if err := out.Close(); err != nil {
		return err
	}
	return nil
}

// Open launches/opens the item at path with the OS default handler. For an
// App this runs the shortcut's target; for a File it opens it just like
// double-clicking in Explorer. The path is confined to the working directory.
func (s *KobaService) Open(path string) error {
	if err := s.validatePath(path); err != nil {
		return err
	}
	if err := openPath(path); err != nil {
		return fmt.Errorf("open %s: %w", path, err)
	}
	// Only what actually opened counts as used: a shortcut whose target has been
	// uninstalled should not climb to the front of the strip for failing.
	s.markUsed(path)
	return nil
}

// Rename renames the item at path within its own directory. The path stays
// inside the working directory. For shortcuts the .lnk extension is hidden in
// the UI, so it is re-appended when the user's new name omits it.
func (s *KobaService) Rename(path, newName string) error {
	if err := s.validatePath(path); err != nil {
		return err
	}
	newName = strings.TrimSpace(newName)
	if err := validName(newName); err != nil {
		return err
	}
	if strings.EqualFold(filepath.Ext(path), ".lnk") && !strings.EqualFold(filepath.Ext(newName), ".lnk") {
		newName += ".lnk"
	}
	dest := filepath.Join(filepath.Dir(path), newName)
	if err := s.validatePath(dest); err != nil {
		return err
	}
	if _, err := os.Stat(dest); err == nil {
		return fmt.Errorf("%s already exists", newName)
	} else if !os.IsNotExist(err) {
		return err
	}
	if err := os.Rename(path, dest); err != nil {
		return err
	}
	s.forget(path) // nothing lives at the old name now
	return nil
}

// Move moves the given items into destDir. Everything stays inside the working
// directory.
//
// Unlike Delete this is not all-or-nothing: each item is attempted and the
// failures are reported together. One name collision in a selection of twenty
// should not strand the other nineteen, and the caller re-lists afterwards, so
// what moved is visible either way.
func (s *KobaService) Move(srcPaths []string, destDir string) error {
	var failures []string
	for _, srcPath := range srcPaths {
		if err := s.moveOne(srcPath, destDir); err != nil {
			failures = append(failures, err.Error())
		}
	}
	if len(failures) > 0 {
		return fmt.Errorf("%s", strings.Join(failures, "\n"))
	}
	return nil
}

// moveOne moves a single item into destDir. Moving an item onto its current
// location, or a folder into its own subtree, is rejected, as is a name
// collision at the destination.
func (s *KobaService) moveOne(srcPath, destDir string) error {
	if err := s.validatePath(srcPath); err != nil {
		return err
	}
	if err := s.validatePath(destDir); err != nil {
		return err
	}
	info, err := os.Stat(destDir)
	if err != nil {
		return err
	}
	if !info.IsDir() {
		return fmt.Errorf("destination is not a folder")
	}

	dest := filepath.Join(destDir, filepath.Base(srcPath))
	if pathsEqual(dest, srcPath) {
		return fmt.Errorf("%s is already here", filepath.Base(srcPath))
	}
	if isSubPath(srcPath, destDir) {
		return fmt.Errorf("cannot move a folder into itself")
	}
	if _, err := os.Stat(dest); err == nil {
		return fmt.Errorf("%s already exists", filepath.Base(dest))
	} else if !os.IsNotExist(err) {
		return err
	}
	if err := os.Rename(srcPath, dest); err != nil {
		return err
	}
	s.forget(srcPath) // a folder takes its contents' entries with it
	return nil
}

// Copy duplicates the given items into destDir. Everything stays inside the
// working directory, and the failures are gathered rather than aborting, for
// the same reason Move does it.
//
// Unlike Move, a name already taken is not a failure: the copy lands as
// "name (2)". Copying an item into the folder it already lives in is the way
// Explorer duplicates a file, and it would be a collision every time.
func (s *KobaService) Copy(srcPaths []string, destDir string) error {
	var failures []string
	for _, srcPath := range srcPaths {
		if err := s.copyOne(srcPath, destDir); err != nil {
			failures = append(failures, err.Error())
		}
	}
	if len(failures) > 0 {
		return fmt.Errorf("%s", strings.Join(failures, "\n"))
	}
	return nil
}

// copyOne copies a single item (file or folder) into destDir under a free name.
func (s *KobaService) copyOne(srcPath, destDir string) error {
	if err := s.validatePath(srcPath); err != nil {
		return err
	}
	if err := s.validatePath(destDir); err != nil {
		return err
	}
	info, err := os.Stat(destDir)
	if err != nil {
		return err
	}
	if !info.IsDir() {
		return fmt.Errorf("destination is not a folder")
	}
	// A folder copied into its own subtree would copy what it is writing, over
	// and over. Moving one is rejected for a different reason but by the same
	// test, so the message is the only thing that differs.
	if isSubPath(srcPath, destDir) {
		return fmt.Errorf("cannot copy a folder into itself")
	}
	return copyTree(srcPath, uniquePath(filepath.Join(destDir, filepath.Base(srcPath))))
}

// copyTree copies src to dest, recursing into directories. dest is expected to
// be free — copyOne picks it with uniquePath — so nothing here merges into an
// existing tree.
func copyTree(src, dest string) error {
	info, err := os.Lstat(src)
	if err != nil {
		return err
	}
	switch {
	case info.IsDir():
		if err := os.Mkdir(dest, info.Mode().Perm()); err != nil {
			return err
		}
		children, err := os.ReadDir(src)
		if err != nil {
			return err
		}
		for _, child := range children {
			if err := copyTree(filepath.Join(src, child.Name()), filepath.Join(dest, child.Name())); err != nil {
				return err
			}
		}
		return nil
	case info.Mode().IsRegular():
		return copyFile(src, dest)
	default:
		// Symlinks, devices, and the like. A launcher's working directory is
		// files and folders; anything else is left where it is rather than
		// guessed at.
		return fmt.Errorf("%s is not a file or a folder", filepath.Base(src))
	}
}

// CreateFolder creates a new sub-folder named name inside parentDir and returns
// its absolute path. parentDir stays inside the working directory.
func (s *KobaService) CreateFolder(parentDir, name string) (string, error) {
	if err := s.validatePath(parentDir); err != nil {
		return "", err
	}
	name = strings.TrimSpace(name)
	if err := validName(name); err != nil {
		return "", err
	}
	dest := filepath.Join(parentDir, name)
	if _, err := os.Stat(dest); err == nil {
		return "", fmt.Errorf("%s already exists", name)
	} else if !os.IsNotExist(err) {
		return "", err
	}
	if err := os.Mkdir(dest, 0o755); err != nil {
		return "", err
	}
	return dest, nil
}

// Delete sends the given items to the Recycle Bin. The working root and the two
// category roots are protected from deletion. Everything is checked before
// anything is deleted, so a protected or out-of-tree path in the selection
// stops the whole operation rather than half-completing it. The frontend
// confirms first.
func (s *KobaService) Delete(paths []string) error {
	if len(paths) == 0 {
		return nil
	}
	for _, path := range paths {
		if err := s.validatePath(path); err != nil {
			return err
		}
		if s.isProtected(path) {
			return fmt.Errorf("%s cannot be deleted", filepath.Base(path))
		}
	}
	if err := deleteToRecycleBin(paths); err != nil {
		return fmt.Errorf("delete: %w", err)
	}
	s.forget(paths...)
	return nil
}

// CopyToClipboard puts the given files on the clipboard as a file drop
// (CF_HDROP), so they can be pasted into Explorer.
func (s *KobaService) CopyToClipboard(paths []string) error {
	if len(paths) == 0 {
		return nil
	}
	for _, path := range paths {
		if err := s.validatePath(path); err != nil {
			return err
		}
	}
	return setClipboardFiles(paths)
}

// Properties opens the OS file-properties dialog for the item at path — the
// same sheet Explorer shows. The path is confined to the working directory.
func (s *KobaService) Properties(path string) error {
	if err := s.validatePath(path); err != nil {
		return err
	}
	if err := showProperties(path); err != nil {
		return fmt.Errorf("properties %s: %w", filepath.Base(path), err)
	}
	return nil
}

// CopyText puts text on the clipboard (used for "copy full path").
func (s *KobaService) CopyText(text string) error {
	return setClipboardText(text)
}

// RunWith launches the program at programPath (an App shortcut) passing
// argPaths as command-line arguments — used to run a program against files
// dropped onto it. programPath is confined to the working directory; the
// arguments are external files and are not.
func (s *KobaService) RunWith(programPath string, argPaths []string) error {
	if err := s.validatePath(programPath); err != nil {
		return err
	}
	if err := runWith(programPath, argPaths); err != nil {
		return fmt.Errorf("run %s: %w", filepath.Base(programPath), err)
	}
	// Running an app against dropped or pasted files is using it, the same as
	// launching it on its own. The arguments are not: they are external files,
	// and nothing in the strip lists them.
	s.markUsed(programPath)
	return nil
}

// AddShortcut prompts for an executable and creates a .lnk pointing at it inside
// destDir (an Apps directory). It returns the created shortcut's display name,
// or "" if the user cancelled. destDir stays inside the working directory.
func (s *KobaService) AddShortcut(destDir string) (string, error) {
	if err := s.validatePath(destDir); err != nil {
		return "", err
	}
	if s.pickExe == nil {
		return "", fmt.Errorf("choosing a program is not available")
	}
	target, err := s.pickExe()
	if err != nil {
		return "", err
	}
	if target == "" {
		return "", nil // cancelled
	}
	base := strings.TrimSuffix(filepath.Base(target), filepath.Ext(target))
	link := uniquePath(filepath.Join(destDir, base+".lnk"))
	if err := createShortcut(link, target); err != nil {
		return "", err
	}
	return displayName(filepath.Base(link)), nil
}

// isProtected reports whether path is the working root or one of the two fixed
// category roots, none of which may be deleted.
func (s *KobaService) isProtected(path string) bool {
	for _, p := range []string{s.rootDir(), filepath.Join(s.rootDir(), categoryApps), filepath.Join(s.rootDir(), categoryFiles)} {
		if pathsEqual(path, p) {
			return true
		}
	}
	return false
}

func (s *KobaService) categoryDir(category string) (string, error) {
	switch category {
	case categoryApps, categoryFiles:
		return filepath.Join(s.rootDir(), category), nil
	default:
		return "", fmt.Errorf("unknown category %q", category)
	}
}

// validatePath rejects paths that escape the working directory, so the frontend
// can only ever open items under root.
func (s *KobaService) validatePath(path string) error {
	abs, err := filepath.Abs(path)
	if err != nil {
		return err
	}
	root, err := filepath.Abs(s.rootDir())
	if err != nil {
		return err
	}
	rel, err := filepath.Rel(root, abs)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(os.PathSeparator)) {
		return fmt.Errorf("path %q is outside the working directory", path)
	}
	return nil
}

// icon returns the item's artwork, extracting it only when the cache has
// nothing for the file *as it is now*. The entry carries the modification time
// and size it was taken from, so replacing a file — or retargeting a shortcut,
// which rewrites the .lnk — produces a different stamp and a fresh extraction.
// Without that the cache was permanent per path and the old picture stayed
// forever.
//
// It does not follow a shortcut to its target: an .exe that changed its own
// icon while the .lnk stayed untouched still shows the old one until something
// touches the shortcut, or Refresh empties the cache. Resolving every .lnk on
// every listing costs a COM call per item, which is the whole reason this
// cache exists.
func (s *KobaService) icon(path string, entry fs.DirEntry) string {
	size := s.iconPixels()
	key := iconKey(size, path)
	stamp := iconStamp(entry)

	s.mu.Lock()
	if cached, ok := s.icons[key]; ok && cached.stamp == stamp {
		s.mu.Unlock()
		return cached.icon
	}
	s.mu.Unlock()

	data, err := iconForFile(path, size) // platform-specific (see icon_*.go)
	if err != nil {
		data = "" // fall back to a frontend placeholder
	}

	s.mu.Lock()
	s.icons[key] = cachedIcon{icon: data, stamp: stamp}
	s.mu.Unlock()
	return data
}

// iconKey is how an extraction is filed: by size as well as path, so each
// resolution caches separately and going back to one already seen is free.
func iconKey(size int, path string) string {
	return fmt.Sprintf("%d|%s", size, path)
}

// iconStamp identifies the file's current contents closely enough to notice it
// being replaced. An unreadable entry stamps as empty, which never matches a
// cached one, so it is simply re-extracted.
func iconStamp(entry fs.DirEntry) string {
	if entry == nil {
		return ""
	}
	info, err := entry.Info()
	if err != nil {
		return ""
	}
	return fmt.Sprintf("%d:%d", info.ModTime().UnixNano(), info.Size())
}

// forget drops the cached artwork — and the use history — for paths that are
// about to stop existing: renamed, moved or deleted. Nothing would ask for them
// again, but the entries would sit in the maps for the life of the process, and
// a path that came back (a name reused) would be answered from a stale entry.
// For the history that is not just untidy: a new shortcut given a name that was
// launched an hour ago would open the strip already at the front.
//
// Directories take their contents with them, so anything *under* a path goes
// too. That means walking the maps, which is why this is called once per
// operation rather than once per file.
func (s *KobaService) forget(paths ...string) {
	if len(paths) == 0 {
		return
	}
	gone := make([]string, 0, len(paths))
	for _, path := range paths {
		gone = append(gone, usedKey(path))
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	for used := range s.used {
		for _, path := range gone {
			if isSubPath(path, used) {
				delete(s.used, used)
				break
			}
		}
	}
	for key := range s.icons {
		sep := strings.IndexByte(key, '|')
		if sep < 0 {
			continue
		}
		cached := strings.ToLower(key[sep+1:])
		for _, path := range gone {
			if isSubPath(path, cached) { // true for the path itself as well
				delete(s.icons, key)
				break
			}
		}
	}
}

// validName rejects empty names and names containing characters that are
// illegal in Windows file names.
func validName(name string) error {
	if name == "" {
		return fmt.Errorf("name is empty")
	}
	if strings.ContainsAny(name, `\/:*?"<>|`) {
		return fmt.Errorf(`a name cannot contain \ / : * ? " < > |`)
	}
	return nil
}

// uniquePath returns path unchanged if nothing exists there, otherwise it
// appends " (2)", " (3)", ... before the extension until the name is free.
func uniquePath(path string) string {
	if _, err := os.Stat(path); os.IsNotExist(err) {
		return path
	}
	dir := filepath.Dir(path)
	ext := filepath.Ext(path)
	base := strings.TrimSuffix(filepath.Base(path), ext)
	for i := 2; ; i++ {
		candidate := filepath.Join(dir, fmt.Sprintf("%s (%d)%s", base, i, ext))
		if _, err := os.Stat(candidate); os.IsNotExist(err) {
			return candidate
		}
	}
}

// pathsEqual compares two paths for equality after cleaning, case-insensitively
// (Windows file systems are case-insensitive).
func pathsEqual(a, b string) bool {
	return strings.EqualFold(filepath.Clean(a), filepath.Clean(b))
}

// isSubPath reports whether dir is child equal to or nested under parent, used
// to stop a folder being moved into its own subtree.
func isSubPath(parent, dir string) bool {
	rel, err := filepath.Rel(filepath.Clean(parent), filepath.Clean(dir))
	if err != nil {
		return false
	}
	return rel == "." || (rel != ".." && !strings.HasPrefix(rel, ".."+string(os.PathSeparator)))
}

// displayName trims the .lnk extension from shortcuts for a cleaner label,
// matching how Explorer always hides the .lnk extension. The full path (with
// the extension) is kept in Entry.Path for launching.
func displayName(name string) string {
	if strings.EqualFold(filepath.Ext(name), ".lnk") {
		return strings.TrimSuffix(name, filepath.Ext(name))
	}
	return name
}
