package main

import (
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// Icon extraction is the expensive part of a listing: one shell call per item,
// and at 256px the artwork itself is not small. The cache makes the *second*
// listing free, so what is left is the first one — and for a launcher that is
// started at sign-in and used hours later, the first one is the only one that
// is ever felt.
//
// prefetch fills that cache before anybody asks. It walks the working directory
// in the background and extracts one icon at a time, so the whole tree — the
// Apps categories and the Files sub-directories included, which warm-up never
// reached — is already cached by the time the window is first revealed.
//
// The rule it is built around: **nothing waits for it.** It is started from a
// goroutine and never joined, it holds the service mutex only for the cache
// writes s.icon already makes, and every unit of work is one file. Startup is
// not gated on it and neither is a listing that arrives mid-walk — that listing
// simply extracts what it needs itself and the walk finds it cached.
const (
	// How long to leave the machine alone before starting. Sign-in is the
	// busiest moment a desktop has, and koba is the process with the least
	// reason to compete for it: nothing is on screen and nobody is waiting.
	prefetchStartDelay = 3 * time.Second

	// The pause between two extractions. It is what makes this a trickle
	// rather than a burst: a few hundred items still finish inside a minute,
	// while no single second of that minute belongs to koba. Items already
	// cached are not paced at all — there is nothing being spent to spread out.
	prefetchPause = 20 * time.Millisecond

	// Two ceilings on how far the walk goes. Files/ is an ordinary directory
	// tree and can be pointed at anything, and the cache is held in memory: at
	// the 256px resolution one entry is a data URL of some tens of kilobytes,
	// so an unbounded walk over a large tree would spend hundreds of megabytes
	// filling in icons for files nobody was ever going to look at. The walk is
	// breadth-first, so what a cap costs is the deepest corners — the ones
	// least likely to be opened, and still extracted on demand if they are.
	//
	// Neither bound applies to the cache as a whole, only to what this fills:
	// browsing has always cached what it listed and still does.
	prefetchMaxItems = 2000
	prefetchMaxBytes = 64 << 20
)

// startPrefetch (re)starts the background walk. Any walk already running is
// stopped first: the two things that call it after startup — a new working
// directory and a new icon resolution — both invalidate what the current one is
// filling in, so it has nothing left to do.
//
// With the setting off it only stops. Nothing else changes: listings still
// extract and cache their own icons, which is exactly what koba did before this
// existed.
func (s *KobaService) startPrefetch() {
	s.mu.Lock()
	if s.prefetchStop != nil {
		close(s.prefetchStop)
		s.prefetchStop = nil
	}
	if !s.prefetchIcons {
		s.mu.Unlock()
		return
	}
	stop := make(chan struct{})
	s.prefetchStop = stop
	root := s.root
	s.mu.Unlock()

	go s.prefetch(root, stop)
}

// prefetch walks root breadth-first, extracting the icon for every entry it has
// not got one for. root is captured by the caller rather than read here: a walk
// that outlived a SetRoot would otherwise start filling the cache for a
// directory nobody is looking at, and the walk started *by* that SetRoot is
// already doing the right one.
func (s *KobaService) prefetch(root string, stop <-chan struct{}) {
	if !sleepOrStop(prefetchStartDelay, stop) {
		return
	}

	// Apps first: it is what the launcher opens on, and Files is the tree that
	// can be arbitrarily large.
	queue := []string{
		filepath.Join(root, categoryApps),
		filepath.Join(root, categoryFiles),
	}
	seen, bytes := 0, 0
	for len(queue) > 0 {
		dir := queue[0]
		queue = queue[1:]

		items, err := os.ReadDir(dir)
		if err != nil {
			continue // an unreadable directory is not worth stopping for
		}
		for _, item := range items {
			if seen >= prefetchMaxItems || bytes >= prefetchMaxBytes {
				return
			}
			if stopped(stop) {
				return
			}
			name := item.Name()
			if strings.HasPrefix(name, ".") {
				continue // dotfiles are not listed, so they need no icon
			}
			full := filepath.Join(dir, name)
			if item.IsDir() {
				queue = append(queue, full)
			}
			seen++
			if s.iconCached(full, item) {
				continue
			}
			bytes += len(s.icon(full, item))
			if !sleepOrStop(prefetchPause, stop) {
				return
			}
		}
	}
}

// stopped reports whether the walk has been called off, without blocking.
func stopped(stop <-chan struct{}) bool {
	select {
	case <-stop:
		return true
	default:
		return false
	}
}

// sleepOrStop waits for d, returning false if the walk was called off first —
// so a resolution change is not left waiting out the pause of a walk whose
// results it is about to invalidate.
func sleepOrStop(d time.Duration, stop <-chan struct{}) bool {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-timer.C:
		return true
	case <-stop:
		return false
	}
}

// PrefetchIcons reports whether koba fills the icon cache in the background
// after it starts.
func (s *KobaService) PrefetchIcons() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.prefetchIcons
}

// SetPrefetchIcons turns the background walk on or off and persists it.
// Switching it on starts a walk immediately — the setting is only worth
// changing when the launcher is running, so waiting for the next start would
// look like it had done nothing.
func (s *KobaService) SetPrefetchIcons(on bool) error {
	s.mu.Lock()
	unchanged := s.prefetchIcons == on
	s.prefetchIcons = on
	s.mu.Unlock()

	if !unchanged {
		s.startPrefetch()
	}
	return s.persist()
}

// iconCached reports whether the artwork for path, as the file stands now, is
// already in the cache at the current extraction size. It is what keeps the
// walk from pacing itself through work it is not doing: a second pass over a
// warm cache costs one map lookup per item and finishes at once.
func (s *KobaService) iconCached(path string, entry fs.DirEntry) bool {
	key := iconKey(s.iconPixels(), path)
	stamp := iconStamp(entry)

	s.mu.Lock()
	defer s.mu.Unlock()
	cached, ok := s.icons[key]
	return ok && cached.stamp == stamp
}
