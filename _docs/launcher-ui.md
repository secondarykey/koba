# Launcher UI

How the launcher window behaves as a whole: the tabs, the Apps category panel, Files navigation, what opens an item, keyboard navigation, and showing/hiding to the tray. The Dock tab and window sizing have their own page ([dock-and-window.md](dock-and-window.md)).

- **Tabs.** `Apps` shows a shortcut grid; `Files` is an Explorer-style browser; **`Dock`**
  is a third tab, present only when the setting offers it, showing what Apps shows as a
  single row (see [dock-and-window.md](dock-and-window.md)). Apps and Files are the **editing** surfaces and are always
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
- **Files navigation.** Double-clicking a sub-directory descends into it; a breadcrumb
  trail navigates back up. Files open in their default app.
- **Refresh.** A button left of hide (and `F5`, which must also be kept from WebView2,
  where it reloads the page) relists the grid and the categories after
  `KobaService.Refresh` has emptied the icon cache — the way to pick up a shortcut's
  target that changed its icon, or anything changed on disk behind koba's back. `F5`
  is ignored while typing in a field (a rename would lose its item).
- **Version beside the tabs.** The bar shows `Koba <version>` (`KobaService.Version`,
  e.g. `0.1.3+DEV` / `0.1.3+Local`; see AGENTS.md "Version") in the space beside the
  tabs. That is the space the Files breadcrumbs use, so it gives way to them while a
  sub-directory is open, and returns at the Files root.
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
- **Tray + window.** Starts hidden in the system tray; the hotkey toggles
  show/hide globally; window-close hides to the tray (only the
  tray **Exit** quits). On Windows the launcher is **kept off the taskbar and out of
  Alt+Tab** (`HiddenOnTaskbar`, i.e. `WS_EX_TOOLWINDOW`) — the tray is its only home.
  That holds only while nothing **minimises** it: a minimised tool window shrinks to a
  stub over the Start button with no taskbar button to restore it from, so any future
  "minimise" control must hide instead. The settings window keeps its taskbar button.
  The tool-window style also makes the DWM frame that frameless windows keep draw a
  caption ✕ in the top-right corner, so the launcher is created with
  `CloseButtonState: ButtonHidden` (drops `WS_SYSMENU`) and has **no native ✕**.
  **`Escape` hides too**, from any mode or tab — but it is the
  *last* thing Escape can mean, so anything on screen that Escape dismisses claims it
  first (context menu, the Dock's tab menu, rename, prompt, a pending cut/copy, a
  selection). `escBusyRef`
  is what says so: a flag rather than an ordering between listeners, since two `window`
  listeners run in registration order and the menu's is added later. The delete
  confirmation grew its own Escape for this reason — it outranks hide-on-Escape, so
  without one the key would have done nothing at all. The window is **frameless**; transparency and always-on-top are
  both on by default and both switchable in Settings.
