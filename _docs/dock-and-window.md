# Dock tab and window size

The Dock strip (an endless single row of the Apps shortcuts) and how the window is sized, remembered and animated per layout. Most of the logic is in `frontend/src/App.tsx`; the `.dock-layout` rules are in `frontend/public/style.css`.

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
