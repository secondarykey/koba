package main

import (
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
)

// The two fixed sub-directories of the working directory. Prototype behaviour
// (see README): Programs holds shortcuts that are executed, Files holds files
// that are opened the same way Explorer would open them.
const (
	categoryPrograms = "Programs"
	categoryFiles    = "Files"
)

// Entry is a single launchable/openable item shown in the UI.
type Entry struct {
	Name  string `json:"name"`  // Display name (for Programs the trailing .lnk is stripped).
	Path  string `json:"path"`  // Absolute path used to open/launch the item.
	Icon  string `json:"icon"`  // Associated icon as a PNG data URL; empty if extraction failed.
	IsDir bool   `json:"isDir"` // Whether the entry is a directory.
}

// KobaService is the launcher backend exposed to the frontend. Only the
// exported methods (Root, List, Open) are reachable from JS/TS.
type KobaService struct {
	root string

	mu    sync.Mutex
	icons map[string]string // path -> PNG data URL cache
}

// NewKobaService creates the service rooted at the given working directory.
func NewKobaService(root string) *KobaService {
	return &KobaService{
		root:  root,
		icons: make(map[string]string),
	}
}

// ensureDirs creates the working directory and its Programs/Files children.
func (s *KobaService) ensureDirs() error {
	dirs := []string{
		s.root,
		filepath.Join(s.root, categoryPrograms),
		filepath.Join(s.root, categoryFiles),
	}
	for _, dir := range dirs {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return fmt.Errorf("create %s: %w", dir, err)
		}
	}
	return nil
}

// warm pre-caches the icons for both categories so the first render is instant.
// Unexported so it is not exposed as a frontend binding.
func (s *KobaService) warm() {
	for _, category := range []string{categoryPrograms, categoryFiles} {
		_, _ = s.List(category)
	}
}

// Root returns the fixed working directory (shown in the UI header).
func (s *KobaService) Root() string {
	return s.root
}

// CategoryRoot returns the absolute path of a category's directory, used by the
// frontend as the starting point for navigating the Files tree.
func (s *KobaService) CategoryRoot(category string) (string, error) {
	return s.categoryDir(category)
}

// List returns the entries in the given category ("Programs" or "Files"),
// directories first and then alphabetically.
func (s *KobaService) List(category string) ([]Entry, error) {
	dir, err := s.categoryDir(category)
	if err != nil {
		return nil, err
	}
	return s.listDir(dir)
}

// ListDir returns the entries directly inside dir. Used for Explorer-style
// navigation into Files sub-directories. dir is confined to the working directory.
func (s *KobaService) ListDir(dir string) ([]Entry, error) {
	if err := s.validatePath(dir); err != nil {
		return nil, err
	}
	return s.listDir(dir)
}

// listDir reads dir and builds the sorted entry list.
func (s *KobaService) listDir(dir string) ([]Entry, error) {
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
			Name:  displayName(name),
			Path:  full,
			Icon:  s.icon(full),
			IsDir: item.IsDir(),
		})
	}

	sort.Slice(entries, func(i, j int) bool {
		if entries[i].IsDir != entries[j].IsDir {
			return entries[i].IsDir // directories first
		}
		return strings.ToLower(entries[i].Name) < strings.ToLower(entries[j].Name)
	})
	return entries, nil
}

// registerDropped copies a dropped file into the appropriate directory and
// returns the destination base name. Routing (see README):
//   - .lnk shortcuts        -> Programs/
//   - any other file        -> Files/, or, when the Files tab is the one being
//                              viewed, the directory it is currently showing
//                              (filesDir).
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
		return filepath.Join(s.root, categoryPrograms), nil
	}
	// Non-shortcut: drop into the Files directory currently being viewed, else
	// the Files root.
	if tab == categoryFiles && filesDir != "" {
		if err := s.validatePath(filesDir); err != nil {
			return "", err
		}
		return filesDir, nil
	}
	return filepath.Join(s.root, categoryFiles), nil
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

// Open launches/opens the item at path with the OS default handler. For a
// Program this runs the shortcut's target; for a File it opens it just like
// double-clicking in Explorer. The path is confined to the working directory.
func (s *KobaService) Open(path string) error {
	if err := s.validatePath(path); err != nil {
		return err
	}
	if err := openPath(path); err != nil {
		return fmt.Errorf("open %s: %w", path, err)
	}
	return nil
}

func (s *KobaService) categoryDir(category string) (string, error) {
	switch category {
	case categoryPrograms, categoryFiles:
		return filepath.Join(s.root, category), nil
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
	root, err := filepath.Abs(s.root)
	if err != nil {
		return err
	}
	rel, err := filepath.Rel(root, abs)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(os.PathSeparator)) {
		return fmt.Errorf("path %q is outside the working directory", path)
	}
	return nil
}

// icon returns the cached icon for path, extracting and caching it on first use.
func (s *KobaService) icon(path string) string {
	s.mu.Lock()
	if cached, ok := s.icons[path]; ok {
		s.mu.Unlock()
		return cached
	}
	s.mu.Unlock()

	data, err := iconForFile(path) // platform-specific (see icon_*.go)
	if err != nil {
		data = "" // fall back to a frontend placeholder
	}

	s.mu.Lock()
	s.icons[path] = data
	s.mu.Unlock()
	return data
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
