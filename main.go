package main

import (
	"embed"
	"log"
	"sync/atomic"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

// hideFallback is how long the frontend is given to play its exit animation and
// hide itself before the backend hides the window regardless.
const hideFallback = 500 * time.Millisecond

// singleInstanceID names the lock that keeps one koba running. It is a plain
// string baked into a Windows mutex name, so it has to stay stable: changing it
// lets an old build and a new one run side by side, which is the situation the
// lock exists to prevent.
const singleInstanceID = "com.secondarykey.koba"

// minLauncherHeight is the shortest the launcher may be squashed to: one row of
// the smallest icons, and nothing more. The launcher is meant to be a strip
// over the desktop, so the floor is the point past which it would stop showing
// items at all, not a comfortable size.
//
// It is the small tier added up (style.css derives the whole tile from --icon,
// so this follows from the 32px icon):
//
//	tile      76 = 21 padding + 32 icon + 6 gap + 15 label + 2 border
//	.grid-wrap 40 = 20 padding, top and bottom
//	.tabs      54 = 34 button + 8 margin + 12 padding
//
// which is 170, plus a few pixels so sub-pixel rounding cannot push the one row
// it is meant to fit into a scroll. Re-add it if the small tier or the bottom
// bar changes shape.
const minLauncherHeight = 176

// showLabel is the tray's "Show" entry, which spells out the current hotkey —
// the only place the combination is visible without opening Settings.
func showLabel(hotkey string) string {
	return "Show  (" + hotkey + ")"
}

// Wails uses Go's `embed` package to embed the frontend files into the binary.
// Any files in the frontend/dist folder will be embedded into the binary and
// made available to the frontend.
// See https://pkg.go.dev/embed for more information.

//go:embed all:frontend/dist
var assets embed.FS

// The application icon, reused for the system-tray icon.
//
//go:embed build/appicon.png
var trayIcon []byte

// main is the application's entry point. It resolves the fixed working
// directory, wires up the launcher service, and runs as a tray application:
// the window starts hidden and is shown from the tray.
func main() {
	// The working directory comes from the config file, defaulting to
	// %USERPROFILE%\koba on the first run. A damaged config is not fatal: the
	// default is used and the settings window can write a good one back.
	cfg, err := loadConfig()
	if err != nil {
		log.Printf("using the default working directory: %v", err)
	}

	if buildCommit != "" {
		log.Printf("koba %s (%s)", displayVersion(), buildCommit)
	} else {
		log.Printf("koba %s", displayVersion())
	}

	koba := NewKobaService(cfg)
	if err := koba.ensureDirs(); err != nil {
		log.Fatal(err)
	}
	// Fill the icon cache in the background — a trickle that starts after a
	// delay and never blocks anything, so the first listing is instant without
	// startup paying for it. Off in Settings if it is not wanted; see
	// prefetch.go.
	koba.startPrefetch()

	// Bound to showWindow once the window exists. The single-instance callback
	// cannot fire before then — it takes a second process to trigger it — but
	// the options below are built first, so it has to be late-bound.
	var onSecondInstance func()

	// Create a new Wails application by providing the necessary options.
	// 'Services' exposes the launcher's exported methods to the frontend.
	app := application.New(application.Options{
		Name:        "Koba",
		Description: "A launcher for apps and files",
		Services: []application.Service{
			application.NewService(koba),
		},
		Assets: application.AssetOptions{
			Handler: application.AssetFileServerFS(assets),
		},
		// One koba at a time. Running as a tray app makes a second instance
		// especially unhelpful: it is invisible except for a duplicate tray
		// icon, and both fight over the same working directory. Launching koba
		// again is nearly always a request to *see* the launcher, so the
		// running instance answers by showing itself and the newcomer exits.
		SingleInstance: &application.SingleInstanceOptions{
			UniqueID: singleInstanceID,
			OnSecondInstanceLaunch: func(application.SecondInstanceData) {
				log.Printf("another koba was launched; showing this one instead")
				if onSecondInstance != nil {
					onSecondInstance()
				}
			},
		},
		Mac: application.MacOptions{
			// Keep running in the tray after the window is closed/hidden.
			ApplicationShouldTerminateAfterLastWindowClosed: false,
		},
	})

	// Create the main window, hidden by default. It is revealed from the tray.
	win := app.Window.NewWithOptions(application.WebviewWindowOptions{
		Title:          "Koba",
		Hidden:         true,
		Frameless:      true,            // custom title bar / drag handled in the frontend
		EnableFileDrop: true,            // register files by dragging them onto the window
		AlwaysOnTop:    cfg.AlwaysOnTop, // keep the launcher above other windows
		MinWidth:       600,
		MinHeight:      minLauncherHeight,
		// Short and wide: tall enough for about three rows of icons, so the
		// launcher stays a strip over the desktop rather than a full window.
		Width:  1000,
		Height: 442,
		Mac: application.MacWindow{
			InvisibleTitleBarHeight: 50,
			Backdrop:                application.MacBackdropTransparent,
			TitleBar:                application.MacTitleBarHiddenInset,
		},
		// The launcher lives in the tray, so it stays off the taskbar and out of
		// Alt+Tab (WS_EX_TOOLWINDOW). Safe only because it is never minimised:
		// a minimised tool window has no taskbar button to come back from.
		Windows: application.WindowsWindow{
			HiddenOnTaskbar: true,
		},
		// Frameless still keeps the DWM frame (shadow, rounded corners), and with
		// WS_EX_TOOLWINDOW that frame draws a caption ✕ in the top-right corner.
		// Hiding the close button drops WS_SYSMENU, which removes it; the
		// launcher is hidden with Escape, the hotkey or the tray instead.
		CloseButtonState: application.ButtonHidden,
		// Transparent window: the frontend paints its own translucent backdrop
		// so the desktop shows through. The background colour is fully clear.
		BackgroundType:   application.BackgroundTypeTransparent,
		BackgroundColour: application.NewRGBA(0, 0, 0, 0),
		URL:              "/",
	})

	// The settings window: a plain framed window, created hidden like the main
	// one and shown from the tray. It shares the frontend bundle and selects
	// its view with a URL query (see frontend/src/main.tsx).
	settingsWin := app.Window.NewWithOptions(application.WebviewWindowOptions{
		Title:  "Koba Settings",
		Hidden: true,
		Width:  560,
		// Tall enough that the longest pane fits without scrolling. It is only
		// a comfortable default now: the page pins its tabs and its Close/Save
		// footer and scrolls the pane between them, so a shorter window still
		// works.
		Height:           620,
		MinWidth:         420,
		MinHeight:        260,
		BackgroundColour: application.NewRGB(11, 13, 24),
		URL:              "/?window=settings",
	})

	// pickExe drives the native "choose an app" dialog for AddShortcut. It
	// runs on the main thread (the dialog dispatches internally), so it is safe
	// to call from a service goroutine. A press while one is already open counts
	// as a cancel.
	var dialogs dialogGuard
	koba.pickExe = func() (string, error) {
		end, ok := dialogs.begin(win.ID())
		if !ok {
			return "", nil
		}
		defer end()
		return dialogPath(app.Dialog.OpenFile().
			SetTitle("Select an app").
			CanChooseFiles(true).
			AddFilter("Apps", "*.exe;*.bat;*.cmd;*.com;*.lnk").
			AttachToWindow(win).
			PromptForSingleSelection())
	}

	// pickDir drives the folder picker behind Settings' "Browse…".
	koba.pickDir = func(current string) (string, error) {
		end, ok := dialogs.begin(settingsWin.ID())
		if !ok {
			return "", nil
		}
		defer end()
		return dialogPath(app.Dialog.OpenFile().
			SetTitle("Select the working directory").
			CanChooseFiles(false).
			CanChooseDirectories(true).
			CanCreateDirectories(true).
			SetDirectory(current).
			AttachToWindow(settingsWin).
			PromptForSingleSelection())
	}

	// Moving the working directory invalidates everything the launcher window
	// is showing, so tell it to reload.
	koba.onRootChanged = func(root string) {
		app.Event.Emit("koba:rootchanged", root)
	}

	// Either icon setting means freshly extracted artwork — and a new grid size
	// also means a new tile layout — so the launcher window re-renders and
	// re-lists. The payload is the grid size, which is all the frontend needs
	// to restyle; the resolution only affects what the backend hands back.
	koba.onIconsChanged = func(size string) {
		app.Event.Emit("koba:iconschanged", size)
	}

	// The Dock tab is the launcher stripped to a single row, and the window
	// shrinks to that row. The resizing is left to the frontend (Window.SetSize
	// from JS): only the page can measure how tall one row of the current icon
	// tier is, and duplicating that arithmetic here would be a second copy of
	// style.css.
	koba.onDockTabChanged = func(on bool) {
		app.Event.Emit("koba:docktabchanged", on)
	}

	// Whether Files has a remembered size of its own. Which stored size a tab
	// maps to is the frontend's to decide, for the same reason the resize is.
	koba.onSeparateSizesChanged = func(on bool) {
		app.Event.Emit("koba:separatesizeschanged", on)
	}

	// Single or double click to open: purely how the grid reads a mouse event.
	koba.onActivationChanged = func(mode string) {
		app.Event.Emit("koba:activationchanged", mode)
	}

	// A listing order changed. The order is applied by the backend as it lists,
	// so the event carries nothing — re-listing is the whole of the update, and
	// which surface moved does not matter to a window showing one of them.
	koba.onSortChanged = func() {
		app.Event.Emit("koba:sortchanged")
	}

	// Always-on-top is a real window flag, so only the backend can move it.
	koba.onAlwaysOnTopChanged = func(on bool) {
		win.SetAlwaysOnTop(on)
	}

	// Transparency is what the frontend paints, not a window flag: the window
	// is created transparent either way and the panel decides how much of the
	// desktop comes through. That keeps it changeable without a restart.
	koba.onTransparentChanged = func(on bool) {
		app.Event.Emit("koba:transparentchanged", on)
	}

	// showWindow reveals and focuses the window — the action for the tray's
	// left-click and the "Show" menu item. The event lets the frontend play its
	// entrance animation; the window itself is transparent, so the panel
	// scaling up reads as the launcher opening.
	showWindow := func() {
		win.Show().Focus()
		app.Event.Emit("koba:shown")
	}
	onSecondInstance = showWindow

	// hideWindow asks the frontend to play its exit animation and hide itself
	// (Window.Hide from JS). If the webview does not act on it — unresponsive,
	// or the page not yet loaded — the window is hidden anyway after a grace
	// period so the hotkey never appears broken.
	hideWindow := func() {
		app.Event.Emit("koba:hiderequest")
		time.AfterFunc(hideFallback, func() {
			if win.IsVisible() {
				win.Hide()
			}
		})
	}

	// toggleWindow is the global-hotkey action: hide the window if it is
	// currently shown, otherwise reveal it. A minimised window counts as
	// "not shown" so the hotkey restores it rather than hiding it.
	toggleWindow := func() {
		if win.IsVisible() && !win.IsMinimised() {
			hideWindow()
		} else {
			showWindow()
		}
	}

	// Global hotkey: toggle the window even when koba is not the focused
	// application. Registration can fail if another app already owns the combo,
	// so treat that as non-fatal — koba is still reachable from the tray, and
	// Settings can be used to choose a combination that is free.
	if err := app.GlobalShortcut.Register(koba.Hotkey(), toggleWindow); err != nil {
		log.Printf("could not register global shortcut %q: %v", koba.Hotkey(), err)
	}

	// showItem is the tray entry that spells the hotkey out; it is relabelled
	// whenever the hotkey changes. Declared here so onHotkeyChanged, defined
	// before the menu is built, can close over it.
	var showItem *application.MenuItem

	// Changing the hotkey from Settings: bind the new combination first, and
	// only drop the old one once that succeeded, so a rejected combination
	// leaves the working shortcut in place rather than none at all.
	koba.onHotkeyChanged = func(from, to string) error {
		if err := app.GlobalShortcut.Register(to, toggleWindow); err != nil {
			return err
		}
		if err := app.GlobalShortcut.Unregister(from); err != nil {
			// The new one is bound and working; the old one lingering is worth a
			// log line, not a failed save.
			log.Printf("could not release the previous global shortcut %q: %v", from, err)
		}
		if showItem != nil {
			showItem.SetLabel(showLabel(to))
		}
		return nil
	}

	// exiting distinguishes a real quit (via the tray "Exit") from the user
	// clicking the window's close button. On close we cancel the destroy and
	// hide the window instead, so the app keeps living in the tray.
	var exiting atomic.Bool
	win.RegisterHook(events.Common.WindowClosing, func(e *application.WindowEvent) {
		if exiting.Load() {
			return // real quit in progress: let the window close
		}
		e.Cancel()
		hideWindow() // same fade-out as the hotkey
	})

	// The settings window hides on close for the same reason: it is created
	// once and re-shown, so closing it must not destroy it.
	settingsWin.RegisterHook(events.Common.WindowClosing, func(e *application.WindowEvent) {
		if exiting.Load() {
			return
		}
		e.Cancel()
		settingsWin.Hide()
	})

	// "Hide when it loses focus". The event is only emitted when the setting is
	// on, so the frontend has nothing to keep in sync; it applies the rest of
	// the rule (the Dock tab only, and not while already hidden), since the
	// tab is something only it knows. Hiding goes through the frontend anyway,
	// so that it can play the exit animation.
	win.OnWindowEvent(events.Common.WindowLostFocus, func(*application.WindowEvent) {
		if koba.HideOnBlur() {
			app.Event.Emit("koba:blur")
		}
	})

	// Drag & drop: register files dropped onto the window. Routing (.lnk ->
	// Apps, others -> Files/current folder) is decided in the service; the
	// frontend reports the current tab and Files directory via the drop
	// target's data-* attributes. The result is emitted back so the UI can
	// refresh and surface duplicate errors.
	win.OnWindowEvent(events.Common.WindowFilesDropped, func(e *application.WindowEvent) {
		ctx := e.Context()
		var tab, filesDir, appPath string
		if d := ctx.DropTargetDetails(); d != nil {
			tab = d.Attributes["data-koba-tab"]
			filesDir = d.Attributes["data-koba-files-dir"]
			appPath = d.Attributes["data-koba-app"] // set when dropped onto an App item
		}
		files := ctx.DroppedFiles()

		// Dropped onto a specific app: run it with the files as arguments
		// (rather than registering them). Unlike every other launch the window
		// is **not** hidden afterwards: dropping a file onto a tool is a
		// gesture that comes in runs — the next file is already waiting in
		// Explorer — and a launcher that vanished after each one would have to
		// be summoned back between them, which is the whole friction this
		// avoids. Hiding is also unnecessary here in the way it is elsewhere:
		// the drop came from another window, so koba was never in the way of
		// what the user was doing. The path goes back so the frontend can play
		// the launch effect, which is now the only sign that anything ran.
		if appPath != "" {
			result := map[string]any{"ranApp": appPath}
			if err := koba.RunWith(appPath, files); err != nil {
				result["errors"] = []string{err.Error()}
			}
			app.Event.Emit("koba:dropresult", result)
			return
		}

		var added, errs []string
		for _, f := range files {
			name, err := koba.registerDropped(f, tab, filesDir)
			if err != nil {
				errs = append(errs, err.Error())
				continue
			}
			added = append(added, name)
		}
		app.Event.Emit("koba:dropresult", map[string]any{
			"added":  added,
			"errors": errs,
		})
	})

	// System tray: left-click toggles the window (same as the hotkey); the menu
	// offers Show and Exit.
	tray := app.SystemTray.New()
	tray.SetTooltip("Koba")
	if len(trayIcon) > 0 {
		tray.SetIcon(trayIcon)
	}

	menu := app.NewMenu()
	showItem = menu.Add(showLabel(koba.Hotkey())).OnClick(func(*application.Context) { showWindow() })
	menu.Add("Settings...").OnClick(func(*application.Context) {
		settingsWin.Show().Focus()
	})
	// Exit is the one item here that cannot be taken back, and it sits directly
	// under the one reached most often. A separator is what stops a slightly
	// long press on Settings... from quitting koba instead.
	menu.AddSeparator()
	menu.Add("Exit").OnClick(func(*application.Context) {
		exiting.Store(true)
		app.Quit()
	})
	tray.SetMenu(menu)
	tray.OnClick(toggleWindow)

	// Run the application. This blocks until the application has been exited.
	if err := app.Run(); err != nil {
		log.Fatal(err)
	}
}
