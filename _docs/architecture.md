# Architecture in detail

The long-form notes per source file. [AGENTS.md](../AGENTS.md) has the one-line map; topic pages (icons, settings, touch drag) hold the files that belong to them.

## Backend (Go, flat `package main`)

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

## Frontend (React + TS + Vite)

- `frontend/src/main.tsx` — the entry point for **both** windows. `?window=settings`
  selects `Settings.tsx`, anything else the launcher; the value is also written to
  `document.documentElement.dataset.window` so `style.css` (one stylesheet, both
  windows) can undo the launcher's transparent base for the opaque settings window.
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
