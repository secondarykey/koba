# Icons

Icon size (drawn) versus icon resolution (extracted), the background prefetch, the icon cache and how it is invalidated, and the Windows extraction code (`icon_windows.go`).

- **Icon size** (how large icons are *drawn*). Three tiers (`small`/`medium`/`large` =
  32/48/72 CSS px), medium being the ~110px tile the launcher has always drawn. The
  tier is one value shared by both ends: `style.css` derives the entire tile from
  `--icon` (padding and gap are `calc()`s of it, so every tier stays about square)
  keyed off `data-icon-size` on `<html>`. The tier tables in `config.go`, `style.css`
  and `Settings.tsx` have to agree.
- **Icon resolution** (what is *extracted*), a **separate** setting. The choices are
  16/32/48/256 — and that list is not a design decision but the shell's: those are the
  four image lists Windows actually stores artwork in, and they hold **separately drawn
  pictures**, not one image resampled (measured over 300 real files: 101 had four
  distinct renderings, 163 three, 30 two, 6 one). Asking for anything in between just
  gets the next tier up, scaled, so extraction is pinned to a tier.
  `recommendedIconResolution` pairs a grid size with the smallest artwork at least that
  large, and Settings pre-selects it when the grid size changes — a starting point, not
  a coupling: `SetIconSize` never moves the resolution itself.
- **Background icon loading** (`prefetchIcons`, **on** by default, `*bool` on read like
  the other defaults-on settings). Extraction is the expensive half of a listing — one
  shell call per item, and 256px artwork is not small — and the cache only makes the
  *second* listing free. For a launcher started at sign-in and used hours later, the
  first listing is the only one that is ever felt, which is what this removes: a
  background walk over the working directory extracts the icons before anybody asks.
  It reaches what the old `warm()` never did — the Apps **categories** and the Files
  sub-directories, not just the two top-level ones — which is where the wait actually
  was, since the grid shows a *category's* shortcuts.
  **Nothing waits for it**, and that is the constraint it is built around rather than a
  nicety: `startPrefetch` spawns a goroutine and returns, so `main` reaches
  `application.New` at the same moment it did before; the walk then sleeps
  `prefetchStartDelay` before touching anything, because sign-in is the busiest moment a
  desktop has and koba is the process with the least reason to compete for it. Between
  extractions it pauses (`prefetchPause`) so it stays a trickle, and an item already
  cached is not paced at all — a second pass over a warm cache is one map lookup per
  item (`iconCached`). A listing arriving mid-walk is never blocked: it extracts what it
  needs itself and the walk finds it cached. The walk is **breadth-first** and bounded
  by `prefetchMaxItems` *and* `prefetchMaxBytes` — `Files/` can be pointed at any tree
  and the cache is held in memory, so what the bounds cost is the deepest corners, which
  are both the least likely to be opened and still extracted on demand if they are.
  Neither bound applies to the cache as a whole; browsing caches what it lists, as ever.
  A **new root or a new icon resolution restarts it** (`prefetchStop`, closed by the next
  `startPrefetch`): both invalidate what the walk in flight is filling in — the root
  because those paths are gone from the UI, the resolution because it is part of the
  cache key. Turning the setting off just stops it, leaving koba extracting on demand
  exactly as it did before this existed.
- **Icon cache invalidation.** An entry is kept with a **stamp** of the file it was
  taken from (modification time + size), so replacing a file — or retargeting a
  shortcut, which rewrites the `.lnk` — is noticed and re-extracted. It does *not*
  follow a shortcut to its target, so an `.exe` that changed its own icon while the
  `.lnk` was left alone still shows the old one: resolving every `.lnk` on every
  listing is a COM call per item, which is the reason this cache exists. For that
  case there is **Refresh** (the button beside hide, or `F5`): `KobaService.Refresh`
  empties the whole cache, every resolution, and restarts the prefetch walk, and the
  frontend lists the grid and the categories again. Renaming,
  moving or deleting calls **`forget`**, which drops the entries for those paths *and
  anything under them* — a folder takes its contents with it. Without that the old
  paths would sit in the map for the life of the process, and a reused name would be
  answered from a stale entry.
- **One shell call at a time.** `iconForFile` holds `shellMu` around the shell part of
  an extraction. The system image list is shared by the process, and shortcuts
  resolved on two threads at once can come back with the **shortcut arrow baked into
  the artwork** — koba overlaps them, since every listing call runs on its own
  goroutine beside the prefetch walk. It showed as one shortcut (ADView Editor) wearing
  the arrow on every start while an identical neighbour did not; extracting the whole
  Apps folder on parallel goroutines put it on 37 of 46 items, and none once serialised.
  Do not parallelise extraction to make it faster.
- `icon_windows.go` / `shell_windows.go` — Windows implementations (build tag
  `//go:build windows`). Icons are rasterised to a PNG **data URL**, at the size
  `iconPixels()` asks for — the icon-resolution setting, which is always one of the
  shell's four tiers. On its own
  `SHGetFileInfoW` only reaches `SHIL_LARGE` (32×32), so it is used just for the icon
  *index* (`SHGFI_SYSICONINDEX`) and the artwork comes from `SHGetImageList` →
  `IImageList::GetIcon` at the smallest tier that still fills the request, up to
  `SHIL_JUMBO` (256×256); the old `SHGFI_ICON` path remains as a fallback. `SHIL_JUMBO`
  always returns a 256×256 canvas, so artwork that is actually smaller sits in the
  top-left corner — `trimIcon` crops back to a standard size anchored there before
  `scaleRGBA` (a box filter, downscale only) resizes. `iconForFile` locks the OS thread
  and initialises COM, since the prefetch walk calls it off the main goroutine.
  Launching/opening uses `ShellExecuteW` with the `open` verb
  (resolves `.lnk` targets and default file handlers). `shell_other.go`
  (`//go:build !windows`) keeps the project compiling elsewhere — it holds the
  non-Windows `iconForFile` (returns empty, so the UI draws its emoji fallback) next to
  the `open`/`xdg-open` fallback. There is no `icon_other.go`: `icon_windows.go` has no
  portable counterpart to pair with.
- Frontend assets are embedded into the Go binary via `//go:embed all:frontend/dist`,
  so **the frontend must be built before/with the Go build** (the Task dependency graph
  handles this).
