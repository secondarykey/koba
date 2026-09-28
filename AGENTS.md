# AGENTS.md

This file provides guidance to coding agents working with code in this repository.

## Overview

`koba` is a [Wails v3](https://v3.wails.io/) (pre-release — `go.mod` pins the exact
version) desktop **launcher** (Windows-first):
a Go backend that hosts a webview rendering a React + TypeScript frontend (built with
Vite). It lists items under a working directory (`%USERPROFILE%\koba` by default,
changeable in Settings) split
into two categories — `Apps/` (shortcuts that get executed) and `Files/` (files
opened in their default app, Explorer-style) — showing each item's real Windows icon.
Go "services" are exposed to the frontend as strongly-typed async JS/TS functions via
generated bindings. The same Go binary can also be built in **server mode** as a
headless HTTP server (no native GUI).

### Current behaviour (launcher UX)
- **Tabs.** `Apps` shows a shortcut grid; `Files` is an Explorer-style browser; **`Dock`**
  is a third tab, present only when the setting offers it, showing what Apps shows as a
  single row (see below). Apps and Files are the **editing** surfaces and are always
  there — Dock is added beside them, never in place of either.
  There is **no refresh button**: the list reloads every time the window is revealed
  (`reveal()`) and whenever a tab is clicked, including the already-active one — a
  plain `setTab` to the same value would otherwise change no state and not reload.
- **Apps categories.** Sub-directories directly under `Apps/` are treated as
  selectable **categories** shown in a right-side panel. The panel is collapsible and
  **collapsed by default**, opened by a **◀ pull-tab centred on the right edge**
  (`.cat-handle`); it slides open (width/opacity keyframes) with the tab riding along.
  Inside it, only `.catlist-items` scrolls — the header keeps the `+` and the ✕
  reachable however short the window is. That split is also what stops the panel being
  crushed: flex children refuse to shrink below their content (`min-height: auto`), so
  a panel that scrolled as a whole squeezed its rows into slivers instead. The
  `Ctrl+↑ / ↓` hint sits **inside** the scroller rather than pinned under it: a short
  panel needs that row for a category. The selected category is scrolled into view on
  every change, the way the grid does it for its active item — the highlight is the
  only thing saying which category is current, and the panel scrolls. A panel that
  `Ctrl+↑ / ↓` **opened itself** closes itself again the next time the icons move
  (`catsAutoOpened` / `endCatDetour`): the detour is over, the category is chosen, and
  the panel is covering the icons. One the user opened — the pull-tab, or clicking a
  category — is theirs and stays. Every gesture that moves the grid has to say so,
  which is why the check sits on `GRID_NAV_KEYS` **before** the Dock's own arrow branch
  rather than after the tiled grid's: that branch returns early, so a rule placed after
  it held on Apps and silently did nothing on the strip. The wheel says so too — over
  the strip it walks the icons, which is the same gesture by another input. A category's grid shows only the
  shortcuts (sub-dirs are categories, not grid items). `.lnk` extensions are hidden.
- **The Dock tab** (`dockTab`, off by default). It was called **Line** — named after its
  shape rather than its job — and before that it was not a tab at all. `Launcher` was the
  obvious alternative and was rejected: koba *is* a launcher, so a tab of that name
  invites "then what are the other two?". `Dock` says what the tab is for and borrows a
  meaning everyone already has, while the code and these notes go on calling the thing
  itself **the strip**, which is what it looks like. The four config keys it owns
  (`dockTab` / `dockSort` / `dockWidth` / `dockRecentFirst`) still read their `line*`
  spelling when the new one is absent, so the rename resets nobody's launcher — see
  `legacyViewModeLine` in `config.go`, which now documents two generations of the name.
  A **tab, not a mode**: Dock strips the
  launcher to a single non-wrapping row, drops the bottom bar entirely (tabs,
  breadcrumbs, ✕) and **shrinks the window to that row**, while Apps and Files carry on
  being the grid and the browser they always were. It was a view mode that Apps was put
  into, which made the two inseparable — turning the strip on took the Apps grid away,
  and the window had to follow the *pair* (mode, tab). Now each tab is one layout and
  the window follows the tab. What Dock lists is what Apps lists: the selected
  category's shortcuts, `selectedCat` shared between them, so `Ctrl+↑/↓` cycles
  categories on both. The strip reaches the same places the bar would: the hotkey or the
  tray to hide, the strip's own padding to drag the window, and — for the other tabs,
  which bring the bar back with them — `Ctrl+←/→` or a **second pull-tab on the left
  edge** (`.tab-handle`), the mirror of the category one on the right, opening a two-item
  menu of Apps and Files. Without it those two tabs were keyboard-only, which made a
  launcher that opens on Dock unusable with the mouse alone; a *bar* of two buttons was
  the wrong repair, since the bar is the thing the strip exists to be rid of, while the
  gutter the tab sits in costs the icons nothing. It reuses `.ctxmenu`'s styling and
  changes only where it sits, and — being declared earlier in `style.css` than the rules
  it overrides — names both classes so it wins on specificity rather than on order.
  Both `+` buttons are hidden — adding
  a shortcut or a category is a setup job, and the category prompt is a modal with
  nowhere to go in a window one row tall. Dock is where the launcher **opens**: every
  `reveal()` switches to it, and so does turning the setting on. `reveal()` uses
  `setTab` rather than `selectTab` so the category survives between visits; an explicit
  switch **to Apps** still resets to the root, since that is the tab you go to in order
  to work on the tree. **The strip has no ends.** The list is rendered several
  times over (`copies`, always odd; short lists get more, or a wide window would see
  past the flanking ones), so there is always another icon coming into view and `←`/`→`
  simply keep going. The tiled grids keep hard ends, where past-the-end would have meant
  another row. Two indices are needed for this: `centreSlot` says which *rendered tile* is in
  the middle — which copy as well as which item — and `activeIndex` the item alone;
  only the tile under the centre is `is-active`, not its look-alikes. Stepping off the
  home copy lets the row keep sliding the way it was going, and the centre is then put
  back into home with the transition suppressed for one frame (`noSlide`): the tile it
  lands on is identical, so the swap is invisible, while leaving the transition on
  would slide a whole list back — the jump the mode exists to avoid. It is put back
  **at once**, rather than after the slide, when the centre is under a different item
  than `activeIndex` (Home/End, a new listing — no slide to wait for) or has walked
  more than a copy out (a held arrow key, which must never leave the rendered tiles).
  **The cursor does not travel — the row does.** The active item is always in the
  middle of the strip and everything slides under it, so what is centred is what
  `Enter` (or a click) runs; the rest are dimmed and scaled down to say so. The row is
  **translated, not scrolled**: a scroller would need half a window of padding at each
  end for the first and last items to reach the centre, and percentage padding on a
  flex item resolves against the *parent's* width — 200px wider whenever the category
  panel is open, which would put the centre 100px off. The offset is measured in
  `App.tsx` (`centreDock`), recomputed by a `ResizeObserver` since the middle moves
  with the window and with the panel. The **wheel walks the strip** rather than
  scrolling it, accumulating deltas so a trackpad steps like a notch: with the row
  translated there is nothing to scroll, and icons that moved without the selection
  would break the one rule of the mode. `style.css` keys all of this off a
  **`.dock-layout` class** on the same `<main>` Apps renders — the two share their
  markup, and the class is the difference — rather than an attribute on `<html>`: what
  is on screen is now the tab, and nothing outside the tab needs to know.
  **Hide when it loses focus** (off by default) belongs to this tab: Go emits
  `koba:blur` from `WindowLostFocus` *only while the setting is on*, so nothing has to
  be kept in sync, and the frontend applies the rest — the **strip only**, and not
  while already hidden. Apps and Files are excluded on purpose, since that is where the
  things that legitimately take focus live (the native picker behind the `+`, the
  properties sheet, a drag starting in Explorer); a window that vanished for those would
  be unusable rather than tidy. The **resize lives in the frontend** (`Window.SetSize` from
  JS), not in `main`: only the page can measure how tall a row of the current icon tier
  is, and Go would need a second copy of `style.css`'s arithmetic. It measures the row
  itself rather than the scroller around it — `.grid-wrap` is stretched to the window,
  so its height would only ever confirm the size the window already is, and one left
  too tall could never shrink back. `LAUNCHER_MIN_WIDTH`/`_MIN_HEIGHT` in
  `App.tsx` restate `main.go`'s numbers because `SetMinSize` takes both dimensions and
  nothing can ask what they were.
- **Window size, per layout.** Sizes are remembered per **layout** — `apps`, `files`,
  `dock`, holding `appsSize` / `filesSize` / `dockWidth` in the config. The strip is one
  layout; **Apps and Files share the other by default**, since both are where things get
  organised and a window that changed shape on every crossing between them would be
  moving for no reason the user asked for. **`separateSizes`** splits them for anyone who
  wants a short wide grid of shortcuts and a tall file browser — which is what koba did
  before, back when Dock was a mode and `apps` meant "the launcher grid" rather than
  "the management panel". The mapping from tab to layout is made in **`App.tsx`**, not in
  Go: sharing has to mean being *literally the same layout*, because the resize effect
  keys off the layout changing and would otherwise `Center()` the window — moving one the
  user had placed — on every Apps↔Files switch, identical sizes or not. The shared size
  stays stored under `apps`, where it always was, so turning the setting on hands Files
  whatever it last had to itself and turning it off gives both tabs Apps' size.
  Switching layout
  applies the saved size; resizing stores it against the layout on screen, **debounced**
  (`WINDOW_SIZE_SAVE_MS`), since a drag emits a resize per frame and every store is a
  file write. The strip stores **width only** — its height is one measured row, so a
  stored one would just be a stale guess at what the frontend recomputes anyway. A zero
  means "never saved" and the window is left alone, which is what keeps the first run
  showing `main.go`'s 1000×442. Restoring is **all** in the frontend, not split with
  `main`: only the page knows which layout is up, and it has to measure the strip in any
  case. The window starts hidden, so the resize this costs at startup is never seen.
  The resize is **animated** (`applySize`, `RESIZE_MS`): switching tab changes the
  launcher's shape, and a window that jumps from a panel to a strip reads as a *new*
  window rather than the same one changing. A native window has no CSS transition, so
  each frame is its own `SetSize`, followed by a `Center()` — sizing alone grows the
  window from its top-left and leaves it off-centre by half of what it gained, so
  re-centring every step is what keeps it put and makes the change read as the launcher
  opening out from the middle. One pair is kept in flight at a time and a frame
  arriving before the last returns is dropped, so a slow bridge coarsens the animation
  instead of making it lag. The size floor comes down before the tween and goes back up
  after — above the window at any point and the OS clamps the step. The **first**
  application after mount does not animate: that one is a restore, with nothing to
  animate from. `prefers-reduced-motion` snaps.
  Two things about the timing are load-bearing. `appliedLayout` is set **after** the
  resize goes through, not before: switching tab reloads the listing, the new `entries`
  re-runs the effect, and its cleanup cancels the apply still waiting on Go — marking it
  applied up front meant the re-run saw no layout change and did nothing, so Files, whose
  every visit begins with a load, never got its size. And a **pending save is flushed**
  before a new layout's size is applied, while the window still has the old geometry;
  otherwise the programmatic resize restarts the debounce and by the time it fires both
  the geometry and the layout have moved on.
- **Files navigation.** Double-clicking a sub-directory descends into it; a breadcrumb
  trail navigates back up. Files open in their default app.
- **Sort order, per surface.** Items are listed by `name` (the default, and koba's
  original order) or by `modified`, **newest first** — the reason to ask for that order
  is to find what you were last working on. Each of the three tabs keeps its own
  (`dockSort` / `appsSort` / `filesSort`), which is where this differs from the window
  sizes: Dock and Apps list the *same* shortcuts and share `selectedCat`, but they are
  looked at for different reasons, and the freshest thing is worth surfacing on one
  without disturbing the other. Files additionally has **folders-before-files**
  (`filesDirsFirst`, **on** by default, `*bool` on read like the other defaults-on
  settings), which holds directories at the top whatever the order is, the way Explorer
  does — a folder is somewhere to go rather than something to open. It is Files-only
  because it is meaningless elsewhere: Apps and Dock drop sub-directories from the grid,
  since those are categories over in the panel.
  The sorting is **backend-side**, and the frontend names its **surface** rather than
  passing an order: `ListDir(dir, "files" | "apps" | "dock" | "")` looks the setting up
  itself, so the order lives in one place and a change means only *re-listing*, never
  re-reading a setting — which is why `koba:sortchanged` carries no payload. The empty
  surface is the default name order, and is what the **category panel** asks for: the
  panel is a place to navigate, so it stays alphabetical whatever the grid beside it is
  doing. `Entry` carries `modTime` (Unix ms) so the sort has something to compare;
  an unreadable entry stamps 0 and sorts last rather than dropping out of the listing.
  Equal times fall through to the name, so a tree unpacked in one go still has a fixed
  order instead of whatever `ReadDir` returned.
- **Recently used first**, on **Dock only** (`dockRecentFirst`, off by default). What has
  been launched leads the strip, most recent first, with the base order carrying on
  behind it — it sits *ahead of* `dockSort` rather than replacing it. The **setting** is
  persisted; the **history is not**, and that is the design rather than a shortcut: the
  strip should drift towards what *this* session is about, whereas a stored order would
  hand every new session the arrangement of the last one and open the launcher on
  yesterday's work. Nothing to prune, expire or migrate follows from that. It lives in
  `KobaService.used` (`usedKey` → a `useSeq` counter, so "more recent" is one integer
  comparison), written by `markUsed` from **`Open` and `RunWith` after they succeed** —
  a shortcut whose target has been uninstalled must not climb to the front for failing.
  Everything opened is recorded, Files included, since the alternative is for `Open` to
  know which tab called it. `forget` drops the history for renamed/moved/deleted paths
  alongside the icons, and `SetRoot` empties it: without that a new shortcut reusing an
  old name would open the strip already at the front. Nothing in the frontend has to
  re-order anything — a launch hides the window and the next `reveal()` re-lists, which
  is also why the just-used item is the one centred when the strip comes back.
- **Activation.** Double-click **or** keyboard `Enter` opens/launches; **Settings can
  make it a single click** (`activation`, default `double`). Whichever is chosen, only
  an **unmodified left click** ever opens anything: right-click fires `contextmenu`
  rather than `click`, and `Ctrl`/`Shift`-click are selection gestures, so the menu, the
  properties sheet and multi-select all stay usable in single-click mode — that
  exclusion is the setting's whole point. `onDoubleClick` is gated on the mode too, or
  the second click of a double would open the item a second time. Launching a
  **app hides the window to the tray** afterwards (get out of the way); opening a
  **File keeps the window up**. The launch plays a short (~380 ms) confirmation effect
  first — the item pops with an expanding accent ring while the panel recedes — so the
  window disappearing reads as a launch. `launchAndHide` in `App.tsx` owns the timing
  (it subtracts the time the launch itself took) and honours `prefers-reduced-motion`.
- **Keyboard grid.** The grid is fully keyboard-driven: arrows move the active item,
  `Enter` runs it, `Home`/`End` jump to ends; on each list change the first item becomes
  active and the grid takes focus. **`Ctrl`+arrows are window-level** instead: `Ctrl+←/→`
  walk the tabs, `Ctrl+↑/↓` cycle the categories on Dock and Apps alike. Both live in one
  `window` keydown listener (`navRef` keeps it free of stale state, the tab list
  included, since Dock comes and goes); the grid handler ignores any arrow
  pressed with a modifier so the two never both act.
- **Drag & drop registration.** Dropping files onto the window registers them: `.lnk` →
  `Apps/`, others → `Files/` (or the currently-open Files sub-dir). Duplicates error.
  Dropping files **onto a specific App item** instead runs that app with the
  dropped files as arguments, via a per-item `data-koba-app` drop target. This is
  the **one launch that does not hide the window**: dropping files onto a tool
  comes in runs — the next file is already sitting in Explorer — and a launcher
  that vanished after each one would have to be summoned back between them. The
  usual argument for hiding does not apply either, since the drag came from
  another window and koba was never in the user's way. What hiding *did* carry
  was the confirmation, so the item's launch flash plays on its own here: Go
  sends the app's **path** back in `koba:dropresult` (`ranApp`) and the frontend
  plays the effect without the accompanying hide. `launching` therefore holds
  `{path, hides}` rather than a path — only a launch that `hides` lets the whole
  panel recede, since a panel that shrank and sprang back would read as a glitch.
- **Files multi-select.** The Files grid selects several items: click replaces the
  selection, `Ctrl`+click toggles one, `Shift`+click and `Shift`+arrows take a range
  from the anchor, `Ctrl+A` takes everything, `Escape` clears. Cut / Copy / Delete then
  act on the selection. Two rules decide *what* an operation touches, and they differ
  on purpose: the **context menu and drag** act on the whole selection only when the
  item clicked is part of it (`targetsFor`), matching Explorer, so a right-click
  outside the selection cannot act on it; **keyboard shortcuts** have no clicked item,
  so they act on the selection whenever there is one (`selectionOr`) — Ctrl-clicking
  the active item *off* leaves it focused but unselected, and `Delete` must not then
  mean that one item. Selection and keyboard focus are separate: `is-selected` is the
  fill, `is-active` the ring. The set holds **paths, not indices**, and is cleared
  whenever the listing changes. Apps keeps the old single-active behaviour — the
  helpers leave the set empty there and everything falls back to the active item.
- **Files Explorer operations.** Right-clicking an **item** opens a context menu (Rename /
  Cut / Paste here when something is cut / Copy / Copy full path / Delete / Properties —
  creating a folder belongs to the `+`, not
  to a menu hanging off a file). The menu is **flipped** away from the window edge
  rather than slid, measured in a layout effect so the raw click point never paints:
  the launcher is only about three rows tall, so a menu opened in its lower half runs
  off the bottom nearly every time, and what falls off is Delete and Properties. A menu
  taller than the window itself has nowhere to flip to, so that one clamps and scrolls
  (`max-height` in `style.css`), which is also why the close-on-scroll listener ignores
  scrolling that starts inside the menu. `F2` renames the active item inline,
  `Delete` removes the selection, `Alt+Enter` opens the native **properties sheet**
  (`ShellExecuteEx` + the `properties` verb). Delete goes to the **Recycle Bin** after an
  in-app confirmation. Items (files **and folders**) are moved by **dragging** them onto
  a folder in the grid or onto an ancestor breadcrumb, or — for destinations a drag
  cannot reach, since only the current folder's children and its ancestors are on screen
  — by **`Ctrl+X` … navigate … `Ctrl+V`** (`Escape` cancels; the cut item is dimmed).
  **`Ctrl+C` … `Ctrl+V` duplicates** the same way. One `clip` state (`{mode, paths}`)
  holds both, so `Ctrl+V` has one thing to look at and the dimming can apply to a cut
  only. The two differ in what a paste spends: a **cut is consumed** by its paste (the
  items are elsewhere now, so pasting again would just fail) while a **copy survives**,
  as it does in Explorer, and can be pasted into several folders. `Ctrl+C` fills
  **both clipboards** — Windows' (so the files paste into Explorer) and koba's — since
  the webview can only read the Windows clipboard as text and a paste has to know
  whether it is completing a move or a duplicate. A copy whose name is taken lands as
  `name (2)` rather than failing: copying into the folder an item already lives in is
  how Explorer duplicates a file, and that collides every time.
- **Apps operations.** Categories can be switched from the keyboard (`Ctrl+↑` / `Ctrl+↓`,
  which also opens the panel). **Rule for the `+` buttons: a `+` adds to the surface it
  sits on.** The `+` floating over the grid's bottom-right corner (`.fab`) adds what
  that grid holds — on Apps a shortcut (native `.exe` picker → `.lnk` in the
  selected category), on Files a folder; the category panel has its own `+` in its
  header that adds a **category**. This keeps one visual language even though the two
  tabs differ (Apps keeps its directories in the panel, Files in the grid). Both
  `.fab`s are overlays, so they take no room from the icons, and the Apps one
  slides left when the panel opens. The create-directory prompt is shared, carrying its
  target directory and title. Creating one **lands on it**: on Files the new folder
  becomes the active (and selected) grid item, on Apps the new category is selected.
  The path cannot be applied straight away — the listing that holds it only arrives
  after the reload — so it is parked in `pendingFocus` and consumed by the effect that
  runs on the new `entries`, which otherwise resets the active item to the first one.
  That effect also skips its scroll-to-top when it has a `pendingFocus` to honour,
  since the scroll-into-view effect is about to place the new folder instead.
  Shortcuts are **moved between categories by dragging** them onto a category in the
  panel; dragging over the closed pull-tab opens the panel mid-drag. A drop back into
  the item's own directory is a no-op rather than an error.
  **`Ctrl+V` is scoped to the tab** (one window-level `paste` listener): on Dock and Apps
  it runs the active app with the clipboard text as its first argument (→ `RunWith`),
  so "copy full path" in Files then paste onto an editor opens that file; on Files it
  completes a cut. Suppressed while a rename/modal is up.
- **Settings.** The tray's **Settings...** opens a *second window* — framed and opaque,
  unlike the launcher — split into five panes, divided by what a setting is *about*
  rather than by what it is stored next to: **Display** is the items — icon size, icon
  resolution, whether icons are loaded in the background after starting, the per-tab
  sort orders (with folders-first and Dock's recently-used-first) and what opens one — while **Window** is the frame around them —
  always-on-top, transparency, the Dock tab and hide-on-blur, and whether Apps and Files
  are sized separately. **Hotkey** (the global show/hide combination), **Directory**
  (the working directory) and **Startup** (see below) are the other three. Display and
  Window were one pane until it
  grew long enough that finding anything in it meant reading all of it. It
  shares the frontend bundle and is selected by the `?window=settings` query. **One
  Save applies the whole window, every pane**, since a Save that committed only the
  visible pane would quietly drop the edits on the others; the pane you are not looking
  at grows a dot when it holds unsaved edits, so they are never invisible. Changing the working directory creates the new
  directory's `Apps/`/`Files/`; **nothing is copied out of the
  old directory**, since the point is to aim koba at a directory the user keeps, not to
  migrate their data. The backend then emits `koba:rootchanged` so the launcher window
  re-resolves its roots.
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
- **Always on top / transparency**, both defaulting on. Always-on-top is a real window
  flag, so `SetAlwaysOnTop` goes back through `main` to `win.SetAlwaysOnTop`.
  Transparency is **not** a window flag here: the window is created transparent either
  way and the setting controls how opaque the *frontend* paints `.app`
  (`data-transparent` on `<html>`, `koba:transparentchanged` to update it live). Doing
  it that way is what makes it changeable without recreating the window, and the
  visible result is the same thing. Both are stored as `*bool` when **reading** the
  config — a plain `bool` cannot tell "off" from "absent", so a config written before
  these settings existed would come back with both switched off.
- Either icon setting emits **`koba:iconschanged`**, which re-styles **and re-lists** —
  the icons are re-extracted, not just rescaled. The extraction size is part of the
  icon cache key, so each resolution caches separately and going back to one already
  seen is free.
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
  listing is a COM call per item, which is the reason this cache exists. Renaming,
  moving or deleting calls **`forget`**, which drops the entries for those paths *and
  anything under them* — a folder takes its contents with it. Without that the old
  paths would sit in the map for the life of the process, and a reused name would be
  answered from a stale entry.
- **One instance at a time.** `application.Options.SingleInstance` holds a named lock
  (`singleInstanceID` in `main.go` — a Windows mutex name, so it must stay stable). A
  second koba notifies the first and exits; the first answers by **showing its window**,
  since launching a tray app again is nearly always a request to see it. A second
  instance is otherwise pure downside here: invisible apart from a duplicate tray icon,
  and both writing the same working directory.
  ⚠️ **Dev-mode consequence: the launcher appears on its own.** In practice this shows
  up **on the first run after a merge** and nowhere else. `wails3 dev` watches the
  source through the `refresh` engine, which stops a run with
  `taskkill /T /F /PID <runner pid>`. That is forceful, but `/T` only reaches processes
  still linked into that tree: `koba.exe` is started through an intermediate shell, and
  once the shell has exited the launcher is orphaned and the kill no longer finds it. A
  merge rewrites many watched `.go` files at once, so the watcher fires several
  build/restart cycles back to back and that race gets hit. Being a tray app, the
  survivor leaves nothing on screen to notice.
  The next cycle then starts a second koba, which takes the single-instance path:
  notify and exit. The **survivor** answers the notification the way it is designed to
  — by **showing its window**. So an app that should start hidden starts visible, and
  that is the only reliable giveaway.
  What it is *not*: both processes were built from the same post-merge source, so
  nothing behaves like a stale binary, which is why this can go unnoticed for a long
  time. Nor does anything conflict — the second instance exits inside
  `application.New`, before it registers the hotkey or writes any config. And the
  `another koba was launched...` line goes to the survivor's stdout, a pipe the watcher
  stopped relaying when it believed that run was dead, so it is normally never seen.
  Recovery is `taskkill /IM koba.exe /F`, then restart `wails3 dev`. To stop it
  happening, dev builds would have to skip `SingleInstance` — they are the ones built
  without `-tags production`, so a build-tagged constant is enough to tell them apart.
- **Hotkey.** The **one** global shortcut koba owns — everything else it listens for
  only works while its window is up. `Ctrl+Alt+K` by default, changed in Settings by
  pressing the combination into a recording field. The field reads
  `KeyboardEvent.code`, not `.key`: the key a modifier combination *produces* is not
  the key that was pressed (Alt+K reports a dead key or a symbol depending on the
  layout), while the code names the physical key, which is what the OS binds.
  **Ctrl or Alt is required** — a global shortcut fires while the user is typing
  somewhere else, so a bare key, or one held only with Shift, would take that key away
  from every other application. The Windows key is not offered at all: the shell
  reserves most of it, and Wails spells it `Super`, which is not what is printed on the
  key. `normalizeHotkey` (in `config.go`) is the rule, and it writes one canonical
  spelling so "did this change?" stays a string comparison. Rebinding **registers the
  new combination before releasing the old one**, so a combination the OS refuses —
  another app already owns it — leaves the working shortcut in place rather than none;
  the error goes back to Settings, which is why `onHotkeyChanged` is the one handler
  that returns one. The tray's **Show** item spells the current hotkey out, so it is
  relabelled too.
- **Start with Windows** (Settings' **Startup** pane, off until asked for). koba spends
  its life in the tray waiting for the hotkey, so it is only any use once it is running;
  this registers it to start hidden at sign-in. It is the **one setting that is not in
  `config.json`** — the registration *is* a value under
  `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`, and Windows lets the user switch
  it off from Task Manager without telling koba, so a mirrored copy would drift and
  Settings would show a tick beside something that no longer runs. It is therefore
  **read back from the registry** on every ask (`Startup()` → `StartupState`) and
  `persist()` knows nothing about it.
  HKCU rather than HKLM: koba is a per-user launcher pointed at a directory under the
  user's profile, and the machine-wide list would need administrator rights.
  **Task Manager's "off" is a second place to look.** Its **Startup apps** tab does not
  remove the Run value — it writes a `StartupApproved\Run` record beside it whose
  **first byte's low bit** is the flag (0x02/0x06 enabled, 0x03/0x07 disabled, the rest
  a timestamp), which is why the bit is read rather than whole values matched. So a
  registration is only really on when the Run value exists *and* that bit is clear —
  `StartupState.Blocked` is the difference, and the pane says so rather than showing an
  unexplained empty tick box. Turning the setting on **deletes** that record (absent
  means enabled), or ticking the box would write an entry Windows goes on ignoring.
  Turning it *off* leaves the record alone: it is inert without a Run value to qualify.
  Registering always rewrites the path to `os.Executable()`, which is what makes
  re-ticking the repair for an entry left by a copy of koba that has since moved — the
  pane shows the registered path, since a dev build (`bin/koba.exe` in the repo) and an
  installed one are two different files and only the path says which one the machine
  will start.
- **Tray + window.** Starts hidden in the system tray; the hotkey toggles
  show/hide globally; the ✕ button and window-close both hide to the tray (only the
  tray **Exit** quits). **`Escape` hides too**, from any mode or tab — but it is the
  *last* thing Escape can mean, so anything on screen that Escape dismisses claims it
  first (context menu, the Dock's tab menu, rename, prompt, a pending cut/copy, a
  selection). `escBusyRef`
  is what says so: a flag rather than an ordering between listeners, since two `window`
  listeners run in registration order and the menu's is added later. The delete
  confirmation grew its own Escape for this reason — it outranks hide-on-Escape, so
  without one the key would have done nothing at all. The window is **frameless**; transparency and always-on-top are
  both on by default and both switchable in Settings.

The Go module is named `koba`, which is what makes frontend imports read
`from "../bindings/koba"` — the bindings directory is named after the module, so
renaming it again means regenerating them and fixing every import.

## Commands

This project is driven by [Task](https://taskfile.dev) via the Wails CLI (`wails3 task ...`).
Run tasks from the repo root. The root `Taskfile.yml` dispatches to per-OS Taskfiles
under `build/<os>/` based on `GOOS`.

- **Dev (hot reload):** `wails3 dev` — rebuilds Go on change, runs Vite dev server, relaunches app.
- **Build desktop app:** `wails3 build` (output in `bin/`). Cross-compile with `wails3 build GOOS=windows` etc.
- **Run built app:** `wails3 task run`
- **Package installer:** `wails3 task package` (Windows: NSIS by default, or `FORMAT=msix`).
- **Regenerate frontend bindings:** `wails3 generate bindings -ts -i` (also runs automatically as a dep of `build:frontend`).
- **Server mode build:** `wails3 task build:server` → `bin/koba-server`. Dev variant: `wails3 task run:server`.
- **Docker (server deploy):** `wails3 task build:docker` / `run:docker` (container listens on port 8080).

Frontend-only (run inside `frontend/`):
- `npm install`, `npm run dev`, `npm run build` (runs `tsc` then `vite build`).

There is **no test suite** in this repo currently and no linter beyond `tsc` type-checking
(triggered by `npm run build`). `*_test.go` files are excluded from dev-mode watching.

## Architecture

### Backend (Go, flat `package main`)
- `main.go` — entry point. Reads the working dir from the config file (see
  `config.go`), constructs the
  `KobaService`, ensures the `Apps/`/`Files/` dirs exist, starts the background
  icon prefetch (`startPrefetch`, which returns at once — see `prefetch.go`), then
  registers the service via `application.New(...)`. Creates **two
  windows**: the launcher and the settings window (`?window=settings`), both `Hidden`
  and both hidden-on-close, so each is created once and re-shown. Runs as a **tray
  app**: a system tray (icon embedded from
  `build/appicon.png`) offers **Show**/**Settings...** — then a separator, since Exit is
  the one item that cannot be taken back and it sits directly under the one reached most
  often — and **Exit**; left-click toggles the window
  (same action as the hotkey — clicking while it is up hides it). Closing
  the window is intercepted with a `RegisterHook(events.Common.WindowClosing, …)` that
  `Cancel()`s the destroy and hides instead — an `atomic.Bool` lets the tray's Exit
  (`app.Quit()`) bypass the hook. Hooks run before listeners and cancelling stops the
  internal destroy listener; this is the mechanism that makes hide-on-close work.
  A **global hotkey** (`app.GlobalShortcut.Register(koba.Hotkey(), …)`) toggles the
  window's visibility even when koba is not focused; registration failure (combo
  already owned by another app) is logged, not fatal — koba is still reachable from
  the tray, and Settings can pick a free combination. `koba.onHotkeyChanged` does the
  rebinding (register the new, then unregister the old) and relabels the tray's Show
  item, which spells the hotkey out. Showing and hiding are
  **animated**: `showWindow` emits `koba:shown` after `Show()` so the frontend can
  play its entrance, and `hideWindow` emits `koba:hiderequest` *instead of* hiding —
  the frontend animates and then calls `Window.Hide()` itself. A `time.AfterFunc`
  fallback (`hideFallback`, 500 ms) hides the window regardless if the webview never
  responds, so the hotkey can't get stuck. Whenever the window is hidden the frontend
  holds the panel at `opacity: 0` (`win-hidden`); otherwise a newly shown window paints
  one opaque frame before the entrance animation starts, which reads as a flicker. It
  is revealed by `koba:shown`, with window `focus` and any input as backstops. The close hook uses the same path. The window is **frameless**
  (`Frameless: true`) and is **always created transparent**
  (`BackgroundType: BackgroundTypeTransparent` + clear `BackgroundColour`) whatever the
  transparency setting says — that setting only changes how opaque the frontend paints
  its panel. **Always-on-top** is a genuine flag and *is* the setting
  (`AlwaysOnTop: cfg.AlwaysOnTop` at creation, `win.SetAlwaysOnTop` afterwards). It opens as a
  short wide strip (1000×442 — roughly three rows of icons) and can be squashed down to
  `minLauncherHeight`, which is **one row of the smallest icons and nothing more**: the
  launcher is a strip over the desktop, so the floor is the point past which it would
  stop showing items at all, not a comfortable size. The constant adds the small tier
  up from the numbers in `style.css`, so it has to be re-added if that tier or the
  bottom bar changes shape. What was never shorter than the old 260 floor has to cope:
  the modal scrolls itself (a centred flex child taller than its container is clipped
  at the *top*, where the title and the input are), as does the context menu.
  The **bottom** tab bar acts
  as the drag region and the frontend provides a ✕ (hide-to-tray) control — see the
  frontend notes. `EnableFileDrop: true` plus an `OnWindowEvent(WindowFilesDropped, …)`
  handler implements drag-and-drop registration: it reads the current tab / Files dir
  from the drop target's `data-*` attributes (`DropTargetDetails().Attributes`), calls
  `koba.registerDropped` per file, and emits `koba:dropresult` back to the UI.
- `kobaservice.go` — the `KobaService` launcher, cross-platform. Exported methods
  become the frontend API: `Root`, `DefaultRoot`, `SetRoot`, `PickRoot`, `CategoryRoot`,
  `List`, `ListDir`, `Open`,
  `IconSize`, `SetIconSize`, `IconResolution`, `SetIconResolution`, `IconResolutions`,
  `RecommendedIconResolution`, `AlwaysOnTop`, `SetAlwaysOnTop`, `Transparent`,
  `SetTransparent`, `DockTab`, `SetDockTab`, `HideOnBlur`, `SetHideOnBlur`,
  `SeparateSizes`, `SetSeparateSizes`, `Activation`, `SetActivation`, `WindowSize`,
  `SetWindowSize`, `SortOrder`, `SetSortOrder`, `FilesDirsFirst`, `SetFilesDirsFirst`,
  `DockRecentFirst`, `SetDockRecentFirst`,
  `PrefetchIcons`, `SetPrefetchIcons` (in `prefetch.go`),
  `Hotkey`, `DefaultHotkey`, `SetHotkey`, plus the Explorer/launch operations `Rename`, `Move`, `Copy`, `CreateFolder`,
  `Delete`, `CopyToClipboard`, `CopyText`, `Properties`, `RunWith`, `AddShortcut`.
  Two more — `Startup` and `SetStartOnLogin` — are methods of the same service but live
  in `startup.go`, since they are the ones that read nothing from the config.
  `Move`, `Copy`, `Delete`
  and `CopyToClipboard` take **slices** (the Files grid is multi-select) and differ in
  how they fail: `Delete` and `CopyToClipboard` validate everything up front so a
  protected or out-of-tree path stops the whole operation, while `Move` and `Copy`
  attempt each
  item and report the failures together — one name collision should not strand the
  rest of a selection, and the caller re-lists either way. `Copy` differs from `Move`
  on collisions, though: it takes a free name from `uniquePath` instead of failing,
  since copying into the folder an item already lives in is how a file gets
  duplicated. Everything else
  (icon cache, `prefetch`, `forget`, `rootDir`, `moveOne`, `copyOne`, `copyTree`, `validatePath`,
  `registerDropped`, `dropDestination`,
  `migrateLegacyApps`, `displayName`, the
  `validName`/`uniquePath`/`pathsEqual`/`isSubPath` helpers) is unexported so it is
  **not** bound to JS. Every path argument is confined to the working dir by
  `validatePath` (the arguments to `RunWith` are the exception — dropped files are
  external). `AddShortcut` uses an injected `pickExe` callback (set in `main.go`) so the
  service stays free of the GUI toolkit. Drop routing lives in `dropDestination`.
  `Apps/` used to be called `Programs/`; `ensureDirs` runs `migrateLegacyApps`, which
  renames the old directory when the new one is not there yet (never merging two
  trees), so an upgrade keeps the shortcuts and categories already registered.
  The root is **mutable** (`SetRoot`, from Settings), so it is guarded by the service
  mutex and every path is built from `rootDir()` rather than the field — reading
  `s.root` directly outside that accessor is a bug. `SetRoot` also empties the icon
  cache, since none of the cached paths are on screen any more.
- `config.go` — the persisted `Config` (working directory, the Dock tab, hide-on-blur,
  activation, per-layout window sizes and whether Apps and Files share one, the per-tab
  sort orders, folders-before-files and Dock's recently-used-first, icon size tier,
  icon resolution, always-on-top, transparency, global hotkey), stored as
  JSON under `os.UserConfigDir()/koba/config.json`, plus the `iconTierCSSPixels` and
  `iconResolutions` tables, `recommendedIconResolution`, `validActivation`,
  `validWindowSize`, `validSortOrder`, and
  `normalizeHotkey` / `validHotkey`.
  Loading is deliberately forgiving:
  a missing, unreadable, or malformed file yields the default root plus an error the
  caller logs, so a bad config can never stop the app from starting — the settings
  window is what writes a good one back. **Start-with-Windows is deliberately not in
  here** — see `startup.go`. `defaultRoot` is `<home>/koba`, and
  `validIconSize` maps anything unrecognised (including the empty string in a config
  written before the setting existed) to medium; `validHotkey` does the same for an
  unbindable combination, so a hand-edited config can never leave the launcher without
  a way to reach it. Settings are written through the
  service's `persist`, which always writes the **whole** config — a setter that built
  its own `Config` would silently drop the other setting.
- `startup.go` — the `StartupState` type and the two service methods behind Settings'
  **Startup** pane. It holds no state at all: both methods go straight to
  `readStartup` / `writeStartup`, the build-tagged pair below, so the answer is always
  what the machine will really do rather than what koba last asked for.
  `SetStartOnLogin` returns the resulting state — including on failure, where it reports
  the registration that survived — so the pane never has to assume a write took.
- `prefetch.go` — the background icon walk and the setting behind it
  (`PrefetchIcons` / `SetPrefetchIcons`). It is its own file rather than another
  hundred lines of `kobaservice.go` because it is the one thing in the service that
  runs on nobody's behalf: everything else answers a call from the frontend.
- Platform helpers are build-tagged: `startup_windows.go` (the HKCU `Run` value and the
  `StartupApproved` flag beside it, via `golang.org/x/sys/windows/registry`),
  `fileops_windows.go` (Recycle-Bin delete via
  `SHFileOperationW` — its `pFrom` is a double-null-terminated *list*, so a whole
  selection goes in one call and lands in the Recycle Bin as a single undo entry —
  clipboard + shortcut helpers via a hidden PowerShell one-liner),
  `shortcut_windows.go` (`.lnk` creation through `WScript.Shell`), `shell_windows.go`
  (`ShellExecuteW`, incl. `runWith` for launch-with-arguments), each with a `*_other.go`
  fallback so the project still compiles off Windows.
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

### Frontend (React + TS + Vite)
- `frontend/src/main.tsx` — the entry point for **both** windows. `?window=settings`
  selects `Settings.tsx`, anything else the launcher; the value is also written to
  `document.documentElement.dataset.window` so `style.css` (one stylesheet, both
  windows) can undo the launcher's transparent base for the opaque settings window.
- `frontend/src/Settings.tsx` — the settings window: the
  Display/Window/Hotkey/Directory/Startup pane switch,
  and every setting held as a draft beside the value the backend is actually using, so
  Save can stay disabled until something really differs and switching panes applies
  nothing by itself. Startup is the one whose "saved" side is not a stored value but the
  registry reading the backend hands back (`applyStartup`), which is also why it is the
  one pane that can report itself unsupported and withhold its switch entirely — a
  failed read leaves `startupSupported` false, and `startupDirty` is gated on it so Save
  can never be armed with a write that is going to be refused. The tab strip **wraps**:
  five tabs are wider than the window's 420px floor, and a row that overflowed would
  hide the last pane with nothing to say it was there. `hotkeyFromEvent` turns a keypress into koba's accelerator
  spelling; an invalid combination (no Ctrl or Alt) is simply not dirty, so Save never
  sends one the backend would reject. The **page does not scroll**: the tab strip and
  the Close/Save footer are pinned to the window and only `.settings-body` between them
  scrolls, so the buttons stay put whichever pane is open and however long it grows.
  It opens at 560×620, which fits the longest pane without scrolling — a comfortable
  default rather than a requirement now that the pane scrolls.
- `frontend/src/App.tsx` — the UI: an icon grid over a **bottom** `Apps`/`Files` tab
  bar (plus `Dock` when that setting is on; the bar itself is dropped on the Dock tab)
  (built as `navBar` and rendered last, after the content) that also carries the
  Files breadcrumbs and the window controls, plus the collapsible Apps category
  panel, keyboard grid navigation, and drop-error banner. Calls Go via `KobaService.ListDir(...)` /
  `KobaService.CategoryRoot(...)` / `KobaService.Open(...)` (all return Promises) and
  listens for the `koba:dropresult` event to refresh after a drop. The root element
  carries `data-file-drop-target` + `data-koba-tab` / `data-koba-files-dir` so Go knows
  where a drop landed. Each `Entry.icon` is a PNG data URL rendered directly in an
  `<img>`, with an emoji fallback when extraction failed. `frontend/public/style.css`
  holds all styling (translucent frosted panel over the transparent window).
  `--wails-draggable` marks the drag region: the bottom bar **and** the content
  area's empty space drag the window, with an explicit `no-drag` list for
  everything interactive (items, categories, breadcrumbs, menus, modals) since
  the property is inherited through the computed style.
- `frontend/src/touchdrag.ts` — the same drag regions, **for a finger**. The runtime
  handles only the mouse (`drag.ts` listens for `mousedown`/`mousemove`/`mouseup`, and
  WebView2 synthesises those for touch only once a gesture is a *tap*, never for a
  press-and-move), and the message it sends is a dead end for touch anyway:
  `WM_NCLBUTTONDOWN`/`HTCAPTION` starts Windows' modal move loop, which tracks mouse
  messages, while the contact stays owned by WebView2's pointer-aware window. So the
  window is moved from here with `Window.SetPosition`, one call in flight, paced by a
  frame.
  **It is driven by `clientX`/`clientY`, and that is the whole design.** A *screen*
  coordinate is not measured — Windows reports the contact relative to the window and
  the renderer adds the window origin it has **cached**, late by exactly the move in
  flight — so a target built from one is polluted by the window's own movement, and the
  loop it closes is unstable (`e[n+1] = (1-2G)e[n] + G·e[n-1]`, a root at −1.62 at
  G = 1): a tremble through the whole drag. Damping it below G ≈ 0.6 held it still but
  made it trail the finger. A *client* coordinate is what Windows itself reports against
  the window where it really is, so the finger's distance from the point it grabbed is
  the exact distance the window still owes it, in the window's own frame — apply it
  whole and it is zero again. Nothing to damp, nothing to lag. `unseen` covers the one
  leak: an event generated mid-flight still carries a correction already sent, so every
  correction accumulates there and is cleared by an event new enough to have seen them
  all. `SETTLE_PX` drops sub-pixel-rounding corrections, which neither end computes
  exactly.
  Which surfaces respond is decided by **`touch-action` alone** and read back from the
  computed style rather than listed twice: `none` (the bottom bar, the empty state, the
  Dock strip) frees the gesture, and `pan-y` (the tiled grid) leaves the horizontal axis
  free, so a sideways drag moves the window while up-down still scrolls the icons — a
  gesture the browser claims as a pan is cancelled before it can be told from a tap, so
  a surface that does not opt out cannot be dragged.
- `frontend/bindings/` — **generated code, do not edit by hand, and not in git**
  (`.gitignore`). Regenerated from the Go services by `wails3 generate bindings`, which
  every build already runs — so a fresh clone has no `bindings/` until the first build,
  and `tsc` on its own will fail there until one has happened.
- Wails Markup Language (`data-wml-*` attributes, `WML.Reload()`) is **not used**; the
  frontend imports `@wailsio/runtime` directly (`Window`, `Events`), and `main.tsx`
  imports it once for its side effect, which is what makes frameless dragging work.
- Vite dev server runs on port **9245** (`WAILS_VITE_PORT`), host `127.0.0.1`, strictPort.

### Bindings flow (important)
Go service/event definitions are the source of truth. After changing any exported
service method, service registration, or registered event type, regenerate the
`frontend/bindings/` directory. `build:frontend` runs `generate:bindings` with `-clean=true`
(deletes and rebuilds the dir) as a dependency, so a normal `wails3 build`/`wails3 dev`
keeps them in sync automatically.

## Build system layout

- `Taskfile.yml` (root) — top-level `build`/`run`/`package`/`dev` dispatch to `{{.GOOS}}:...`.
- `build/Taskfile.yml` (`common:`) — shared tasks: frontend install/build, binding &
  icon generation, server/Docker builds. Supports multiple JS runtimes via
  `PACKAGE_MANAGER` (npm default; also bun/pnpm/yarn).
- `build/{windows,darwin,linux,ios,android}/Taskfile.yml` — per-platform build,
  packaging, signing, and (mobile) device deploy.
- `build/config.yml` — project metadata (company/product/version, dev-mode watch config,
  file associations). After editing `info`, run `wails3 task common:update:build-assets`
  (this **overwrites** generated assets), then rebuild — the metadata is baked into the
  exe at build time by `generate syso`. Run it through the task, never `wails3 update
  build-assets` bare: `-name`/`-binaryname` have no key in `config.yml` and a missing
  flag expands to the empty string, which is what left the binary called `koba.exe` on
  Linux and macOS. **`build/windows/msix/` is generated by `init` only** and update never
  touches it, so its two manifests are edited by hand.
- **The display name is `description`, not `productName`.** Windows takes the taskbar and
  Task Manager name from the exe's `FileDescription`, so `description` carries the app's
  display name ("Koba - Launcher") rather than a sentence about it — the same convention
  Chrome and VLC follow. `productName` ("Koba") is the exe property sheet, the NSIS
  installer and Apps & Features; on macOS it is the Dock name instead. Windows then
  **caches the name per exe path** (MuiCache, and PCA/Amcache for the taskbar's
  right-click menu), so a rebuilt exe can keep showing the old name until a restart —
  copying the exe to a fresh path is the quick way to check what it really says.
  `appName` in `config.go` is unrelated and must stay `koba`: it names
  `%APPDATA%\koba`, and renaming it would orphan every user's config.
- Cross-compilation with CGO uses a Docker image (`wails3 task setup:docker`); pure-Go
  cross-compiles run natively.
