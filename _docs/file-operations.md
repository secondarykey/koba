# File and app operations

Drag & drop registration, Files multi-select and Explorer-style operations (rename, cut/copy/paste, delete, properties), and the Apps operations (the `+` buttons, moving shortcuts between categories, `Ctrl+V` onto an app).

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
