# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

`koba` is a [Wails v3](https://v3.wails.io/) (alpha) desktop **launcher** (Windows-first):
a Go backend that hosts a webview rendering a React + TypeScript frontend (built with
Vite). It lists items under a fixed working directory (`<home>/Documents/Koba`) split
into two categories — `Programs/` (shortcuts that get executed) and `Files/` (files
opened in their default app, Explorer-style) — showing each item's real Windows icon.
Go "services" are exposed to the frontend as strongly-typed async JS/TS functions via
generated bindings. The same Go binary can also be built in **server mode** as a
headless HTTP server (no native GUI).

The Go module is still named `changeme` (the Wails template default); this is why
frontend imports read `from "../bindings/changeme"`. Renaming the module means
regenerating bindings.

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
- `main.go` — entry point. Resolves the fixed working dir, constructs the
  `KobaService`, ensures the `Programs/`/`Files/` dirs exist, warms the icon cache in a
  goroutine, then registers the service via `application.New(...)`. Runs as a **tray
  app**: the window starts `Hidden`, a system tray (icon embedded from
  `build/appicon.png`) offers **Show**/**Exit** and left-click shows the window. Closing
  the window is intercepted with a `RegisterHook(events.Common.WindowClosing, …)` that
  `Cancel()`s the destroy and hides instead — an `atomic.Bool` lets the tray's Exit
  (`app.Quit()`) bypass the hook. Hooks run before listeners and cancelling stops the
  internal destroy listener; this is the mechanism that makes hide-on-close work.
  A **global hotkey** (`app.GlobalShortcut.Register("Ctrl+Alt+K", …)`) reveals the
  window from the tray even when koba is not focused; registration failure (combo
  already owned by another app) is logged, not fatal. The window is **frameless**
  (`Frameless: true`); the tab bar acts as the drag region and the frontend provides a
  ✕ (hide-to-tray) control — see the frontend notes.
- `kobaservice.go` — the `KobaService` launcher, cross-platform. Exported methods
  become the frontend API: `Root() string`, `List(category) ([]Entry, error)`,
  `Open(path) error`. Everything else (icon cache, `validatePath`, `warm`) is
  unexported so it is **not** bound to JS. `Open` is confined to the working dir by
  `validatePath` (path-traversal guard).
- `icon_windows.go` / `shell_windows.go` — Windows implementations (build tag
  `//go:build windows`). Icons come from `SHGetFileInfoW` → `GetDIBits`, rasterised to
  a PNG **data URL**; launching/opening uses `ShellExecuteW` with the `open` verb
  (resolves `.lnk` targets and default file handlers). `icon_stub`/`shell_other.go`
  (`//go:build !windows`) keep the project compiling elsewhere (icons empty, `open`/
  `xdg-open` fallback).
- Frontend assets are embedded into the Go binary via `//go:embed all:frontend/dist`,
  so **the frontend must be built before/with the Go build** (the Task dependency graph
  handles this).

### Frontend (React + TS + Vite)
- `frontend/src/App.tsx` — the UI: a `Programs`/`Files` tab switcher over an icon grid.
  Calls Go via `KobaService.List(...)` / `KobaService.Open(...)` / `KobaService.Root()`
  (all return Promises). Each `Entry.icon` is a PNG data URL rendered directly in an
  `<img>`, with an emoji fallback when extraction failed. `frontend/public/style.css`
  holds all styling.
- `frontend/bindings/` — **generated code, do not edit by hand.** Regenerated from the
  Go services by `wails3 generate bindings`.
- `data-wml-*` attributes (e.g. `data-wml-openURL`) are Wails Markup Language handlers;
  `WML.Reload()` must be called after render to bind them.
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
  (this **overwrites** generated assets).
- Cross-compilation with CGO uses a Docker image (`wails3 task setup:docker`); pure-Go
  cross-compiles run natively.
