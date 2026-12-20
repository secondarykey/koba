# AGENTS.md

This file provides guidance to coding agents working with code in this repository.
It is the overview; the reasoning behind each feature lives in [`_docs/`](#where-the-details-are),
one page per topic — read the page for the area you are about to change.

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

### What the launcher does, in brief
- **Tray app.** Starts hidden in the system tray; a global hotkey (`Ctrl+Alt+K` by
  default) or a tray click toggles a frameless, transparent, always-on-top window.
  Closing, `Escape` and launching an app all hide it again; only the tray's **Exit** quits.
  One instance at a time.
- **Tabs.** `Apps` is a shortcut grid, with sub-directories of `Apps/` as selectable
  **categories** in a collapsible right-side panel. `Files` is an Explorer-style browser
  (breadcrumbs, multi-select, rename/cut/copy/paste/delete/properties). **`Dock`**
  (optional, off by default) shows what Apps shows as one endless row and shrinks the
  window to it; when on, the launcher opens on it.
- **Registration.** Dropping files onto the window registers them (`.lnk` → `Apps/`,
  others → `Files/`); dropping onto an app runs it with the files as arguments. The `+`
  buttons add a shortcut, a category or a folder.
- **Settings** is a second window (Display / Window / Hotkey / Directory / Startup)
  opened from the tray. Settings live in `config.json` under `os.UserConfigDir()/koba`,
  except Start with Windows, which is read back from the registry.

### Where the details are
| Page | Covers |
|---|---|
| [`_docs/launcher-ui.md`](_docs/launcher-ui.md) | Tabs, category panel, Files navigation, activation (single/double click), keyboard grid, tray + show/hide, `Escape` |
| [`_docs/dock-and-window.md`](_docs/dock-and-window.md) | The Dock strip (endless row, centring, wheel) and per-layout window size, resize animation and its timing traps |
| [`_docs/sorting.md`](_docs/sorting.md) | Per-surface sort order, folders-first, Dock's recently-used-first |
| [`_docs/file-operations.md`](_docs/file-operations.md) | Drag & drop registration, Files multi-select and Explorer operations, Apps operations and the `+` rule, `Ctrl+V` |
| [`_docs/settings.md`](_docs/settings.md) | The settings window, always-on-top, transparency |
| [`_docs/icons.md`](_docs/icons.md) | Icon size vs. resolution, background prefetch, icon cache invalidation, `icon_windows.go` |
| [`_docs/windows-integration.md`](_docs/windows-integration.md) | Single instance (and the dev-mode "launcher appears on its own" trap), global hotkey, Start with Windows |
| [`_docs/touch-drag.md`](_docs/touch-drag.md) | `touchdrag.ts` — moving the window with a finger |
| [`_docs/architecture.md`](_docs/architecture.md) | Long-form notes per source file (`main.go`, `kobaservice.go`, `config.go`, …, `App.tsx`) |
| [`_docs/build.md`](_docs/build.md) | `build/config.yml`, regenerating build assets, which name Windows shows where, keeping `THIRD_PARTY_NOTICES.md` current |

When behaviour changes, update the page that describes it (and this file only if the
overview or an invariant below changes).

## Rules that hold everywhere

- **Paths.** The root is mutable (Settings), so every path is built from `rootDir()`;
  reading `s.root` directly outside that accessor is a bug. Every path argument from
  the frontend is confined to the working dir by `validatePath` (the arguments to
  `RunWith` are the exception — dropped files are external).
- **Config.** `persist()` always writes the **whole** config — a setter that built its
  own `Config` would silently drop the other settings. Booleans that default to **on**
  are read through `*bool` in `loadConfig`, since a plain `bool` cannot tell "off" from
  "absent". Loading never fails the app: a bad config yields defaults plus a logged error.
- **Only exported methods are bound to JS.** Keep helpers unexported; after changing an
  exported service method or event, the bindings are regenerated (see below).
- **Tables that must agree.** The icon tiers (`small`/`medium`/`large` = 32/48/72 CSS px)
  live in `config.go`, `style.css` and `Settings.tsx`. `minLauncherHeight` in `main.go`
  and `LAUNCHER_MIN_WIDTH`/`_MIN_HEIGHT` in `App.tsx` restate numbers from `style.css` /
  `main.go` and must be re-added if those change.
- **Stable names.** `appName` in `config.go` must stay `koba` (it names `%APPDATA%\koba`);
  `singleInstanceID` in `main.go` is a mutex name; `startupValue` names the Run entry.
  Renaming any of them strands users' data or leaves a duplicate running.
- **Platform code is build-tagged**: each `*_windows.go` has a `*_other.go` fallback so
  the project still compiles off Windows.
- **Frontend events** are `koba:*` (`koba:shown`, `koba:hiderequest`, `koba:dropresult`,
  `koba:rootchanged`, `koba:iconschanged`, `koba:sortchanged`, …), emitted from `main.go`.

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

### Version
**`_cmd/version`** (one line, `x.y.z`) is the single source of the app version.
`_cmd/version.go` copies it into `build/config.yml` (`info.version`) and
`frontend/package.json`; the platform files follow from `config.yml` via
`common:update:build-assets`, and `package-lock.json` via npm. Never edit the copies.
Run from the repo root:
- `go run _cmd/version.go -bump` — choose patch/minor/major (Enter = patch)
- `go run _cmd/version.go 1.2.3` — set a version; no argument re-syncs; `-print` prints it
- `go run _cmd/version.go -auto` — raise the patch only if `v<version>` is already tagged (used by `local:deploy`)

What the app **shows** (beside the tabs, and in the startup log) is baked in at build
time by `_cmd/buildinfo.go` through `-ldflags -X` (`build/<OS>/Taskfile.yml`, read by
`version.go`). A build made here is work towards the next release, so it shows the
next version with a label — the patch after `_cmd/version` once `v<version>` is tagged,
otherwise `_cmd/version` itself:
- `wails3 dev` → `0.1.3+DEV`; `wails3 build LOCAL=true` (`local:deploy`) → `0.1.3+Local`
- a plain `wails3 build` → `0.1.2` (only the commit is embedded, for the log)

`_cmd/version` is never changed by this. Anything that compares versions must drop the
`+…` part first. The release `-ldflags` live in `LDFLAGS`, not `BUILD_FLAGS` (which
also feeds bindings generation): re-apply this if the OS Taskfiles are regenerated.

### Local deploy (`wails3 task local:deploy`)
There is no CI build; a personal, **untracked** `Taskfile.local.yml` (in `.gitignore`,
included from `Taskfile.yml` with `optional: true`) provides `local:deploy`, which
raises the patch if the current version is already tagged (`go run _cmd/version.go -auto`),
stops a running koba, syncs the version (`go run _cmd/version.go`), runs
`common:update:build-assets`, builds, commits **only** the build-info files (listed in
`BUILD_INFO_FILES`) when they changed, tags HEAD `v<version>` if that tag does not exist
yet (never moved, never pushed), and copies `bin/*` to `DEPLOY_DEST`. Override the destination with
`wails3 task local:deploy DEPLOY_DEST="D:/somewhere"`; `local:install` only builds and
copies (no bump, commit or tag); `local:build-info` only propagates the build info. To set it up on another machine, copy the template in
[`_docs/local-deploy.md`](_docs/local-deploy.md). Never call `local:*` tasks from
tracked Taskfiles.

⚠️ If the launcher shows itself on start during `wails3 dev` (typically right after a
merge), an orphaned koba survived a restart: `taskkill /IM koba.exe /F`, then restart
`wails3 dev`. See [`_docs/windows-integration.md`](_docs/windows-integration.md).

## Architecture

### Backend (Go, flat `package main`)
- `main.go` — entry point: loads the config, builds `KobaService`, starts the icon
  prefetch, creates the two hidden windows (launcher and `?window=settings`), the tray,
  the global hotkey, the hide-on-close hook and the file-drop handler.
- `kobaservice.go` — `KobaService`, the API the frontend calls (listing, open/launch,
  Explorer operations, every setting's getter/setter).
- `config.go` — the persisted `Config`, its defaults and validators (`validIconSize`,
  `normalizeHotkey`, …), and the legacy-key fallbacks.
- `prefetch.go` — the background icon walk. `startup.go` — Start with Windows.
- Platform helpers (build-tagged): `icon_windows.go`, `shell_windows.go`
  (`ShellExecute`, properties sheet), `fileops_windows.go` (Recycle Bin, clipboard),
  `shortcut_windows.go` (`.lnk` creation), `startup_windows.go` (registry).
- Frontend assets are embedded via `//go:embed all:frontend/dist`, so **the frontend
  must be built before/with the Go build** (the Task dependency graph handles this).

### Frontend (React + TS + Vite)
- `frontend/src/main.tsx` — entry point for **both** windows; `?window=settings` selects
  `Settings.tsx`, anything else the launcher (`App.tsx`).
- `frontend/src/App.tsx` — the launcher UI. `frontend/src/Settings.tsx` — the settings
  window. `frontend/src/touchdrag.ts` — window dragging by touch.
- `frontend/public/style.css` — all styling, for both windows.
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
- `build/config.yml` — project metadata. After editing `info`, run
  `wails3 task common:update:build-assets` (never `wails3 update build-assets` bare),
  then rebuild. The Windows display name is `description`, not `productName`. See
  [`_docs/build.md`](_docs/build.md).
- Cross-compilation with CGO uses a Docker image (`wails3 task setup:docker`); pure-Go
  cross-compiles run natively.
