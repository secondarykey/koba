# Settings window

The second window (`?window=settings`, `frontend/src/Settings.tsx`) and the display settings that are not about icons. Icons: [icons.md](icons.md). Hotkey and Start with Windows: [windows-integration.md](windows-integration.md).

- **Settings.** The tray's **Settings...** opens a *second window* — framed and opaque,
  unlike the launcher — split into five panes, divided by what a setting is *about*
  rather than by what it is stored next to: **Display** is the items — icon size, icon
  resolution, whether icons are loaded in the background after starting, the per-tab
  sort orders (with folders-first and Dock's recently-used-first) and what opens one — while **Window** is the frame around them —
  always-on-top, transparency, the Dock tab and hide-on-blur, and whether Apps and Files
  are sized separately. **Hotkey** (the global show/hide combination), **Directory**
  (the working directory) and **Startup** (see [windows-integration.md](windows-integration.md)) are the other three. Display and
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
