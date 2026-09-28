# Windows integration

Single instance (including the dev-mode trap where the launcher appears on its own), the global hotkey, and Start with Windows (the HKCU Run key and Task Manager's StartupApproved flag).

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
