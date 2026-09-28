# Sort order

How listings are ordered per surface, folders-before-files, and Dock's recently-used-first. The sorting is done in `KobaService.listDir` (`kobaservice.go`).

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
