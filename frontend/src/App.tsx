import { useState, useEffect, useLayoutEffect, useCallback, useRef } from 'react'
import { Window, Events } from '@wailsio/runtime'
import { KobaService } from '../bindings/koba'
import type { Entry } from '../bindings/koba'

// ranApp is the full path of the app a drop ran, so the item can be flashed.
type DropResult = { added?: string[]; errors?: string[]; ranApp?: string }

// A launch playing its effect. `hides` is what separates the two kinds: a
// launch from the grid takes the window with it, so the whole panel recedes as
// well; one from a drop onto an app leaves the window up, and only the item
// itself may move — a panel that shrank and sprang back would read as a glitch.
type Launch = { path: string; hides: boolean }

// The keys that drive the grid. Named as a set because two things key off it:
// the movement itself, and the auto-opened category panel putting itself away —
// and the second has to hold on the Dock, where the movement is handled
// somewhere else entirely.
const GRID_NAV_KEYS = ['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown', 'Home', 'End']

// How long the launch animation plays before the window hides. Long enough to
// read as "it fired", short enough not to feel like lag.
const LAUNCH_MS = 380

// Number of items in the grid's first row = its current column count. Used so
// Up/Down move by a whole row regardless of the responsive column count.
function columnCount(grid: HTMLElement): number {
  const items = Array.from(grid.children) as HTMLElement[]
  if (items.length === 0) return 1
  const top = items[0].offsetTop
  let cols = 0
  for (const it of items) {
    if (it.offsetTop === top) cols++
    else break
  }
  return Math.max(1, cols)
}

// Dock shows what Apps shows — the selected category's shortcuts — as one
// endless row instead of a grid. It is a tab rather than a mode Apps is put
// into: Apps and Files are the editing surfaces and are always there, and Dock
// is the launcher, added beside them when the setting offers it. It comes
// first because that is where the window opens.
//
// It was called **Line**, after its shape rather than its job. The config keys
// it is stored under still answer to that name — see legacyViewModeLine in
// config.go — but nothing on this side does.
type Tab = 'Dock' | 'Apps' | 'Files'
const TABS_WITH_DOCK: Tab[] = ['Dock', 'Apps', 'Files']
const TABS_PLAIN: Tab[] = ['Apps', 'Files']

// What opens an item with the mouse. Must match the constants in config.go.
type Activation = 'double' | 'single'

// Which layout the window is sized for — one per tab; the names must match the
// Layout* constants in config.go.
type Layout = 'apps' | 'files' | 'dock'

// The size floor, restated from main.go's MinWidth / minLauncherHeight: the
// runtime's SetMinSize takes both dimensions and there is no way to ask what
// they were, so lowering the floor for the strip and putting it back afterwards
// both have to know the numbers.
const LAUNCHER_MIN_WIDTH = 600
const LAUNCHER_MIN_HEIGHT = 176

// How long the window has to stop changing size before the size is stored. A
// drag emits a resize per frame, and each store is a config file write.
const WINDOW_SIZE_SAVE_MS = 400

// How long the window takes to grow or shrink into a new layout. Short: it is
// the launcher getting out of its own way, not a thing to watch.
const RESIZE_MS = 180

// Wheel delta that moves the Dock strip on by one item. About one notch of a
// mouse wheel, so a trackpad's smaller deltas accumulate into the same step.
const WHEEL_STEP = 50

// How long a step of the Dock strip takes to slide. Must match the transition
// in style.css: the centre is put back in the home copy when it has played.
const DOCK_SLIDE_MS = 220

// The repeated copies of the list that make the strip endless — an odd number,
// so one is the middle. Three is the least that leaves a whole list on either
// side of home; short lists get more, or a wide window would see past them.
const DOCK_MIN_COPIES = 3
const DOCK_MIN_TILES = 24

// Window transition durations; must match the window-in/window-out keyframes in
// style.css. The exit stays well under the backend's own hide fallback (500ms).
const WINDOW_IN_MS = 220
const WINDOW_OUT_MS = 160

type CatItem = { name: string; path: string }
type Menu = { x: number; y: number; entry: Entry }

// koba's own clipboard for the Files tab: what Ctrl+X / Ctrl+C put aside and
// what Ctrl+V will do with it. It is deliberately separate from the Windows
// clipboard — Ctrl+C fills both, so a copy can be pasted into Explorer as well
// — because only this side knows whether the pending operation is a move or a
// duplicate, and a paste inside koba has to act on paths it can validate.
type Clip = { mode: 'cut' | 'copy'; paths: string[] }

// Split a path into its non-empty segments, accepting either separator.
function splitSegments(path: string): string[] {
  return path.split(/[\\/]/).filter(Boolean)
}

function App() {
  const [tab, setTab] = useState<Tab>('Apps')

  // Files: Explorer-style navigation.
  const [filesRoot, setFilesRoot] = useState<string>('')
  const [filesPath, setFilesPath] = useState<string>('')

  // Apps: sub-directories act as selectable categories (right-side list).
  const [appsRoot, setAppsRoot] = useState<string>('')
  const [appCats, setAppCats] = useState<Entry[]>([]) // sub-directories
  const [selectedCat, setSelectedCat] = useState<string>('')  // selected category path
  const [catsOpen, setCatsOpen] = useState<boolean>(false)    // category panel collapsed by default

  // The Dock's way out, open or shut. The strip has no bottom bar, so this
  // little menu behind the left-edge pull-tab is the only route to Apps and
  // Files that is not a keyboard shortcut.
  const [tabMenu, setTabMenu] = useState<boolean>(false)

  // Whether the Dock tab is offered at all — the setting, not the tab in use.
  const [dockTab, setDockTab] = useState<boolean>(false)
  // The version shown beside the tabs (0.1.3+DEV / 0.1.3+Local / 0.1.2).
  const [version, setVersion] = useState<string>('')
  // Whether Files remembers a window size of its own instead of sharing Apps'.
  const [separateSizes, setSeparateSizes] = useState<boolean>(false)
  const [activation, setActivation] = useState<Activation>('double')

  const [entries, setEntries] = useState<Entry[]>([]) // items shown in the main grid
  const [activeIndex, setActiveIndex] = useState<number>(0) // keyboard-focused item
  const [error, setError] = useState<string>('')
  const [dropError, setDropError] = useState<string>('') // drop failures (e.g. duplicates)
  const [loading, setLoading] = useState<boolean>(true)

  // Explorer-style interactions (Files).
  const [menu, setMenu] = useState<Menu | null>(null)          // right-click context menu
  const [renamePath, setRenamePath] = useState<string>('')     // item being renamed (inline)
  const [renameValue, setRenameValue] = useState<string>('')
  const [confirmDel, setConfirmDel] = useState<Entry[] | null>(null) // delete confirmation targets
  // Files multi-select. selected holds paths rather than indices so it survives
  // a re-list; anchorIndex is where a Shift-range is measured from.
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [anchorIndex, setAnchorIndex] = useState<number>(0)
  // New-folder prompt. The same dialog creates a Files folder and an Apps
  // category — both are just a directory — so it carries its target and label.
  const [newFolder, setNewFolder] = useState<{ parent: string; title: string } | null>(null)
  const [newFolderName, setNewFolderName] = useState<string>('')
  // Path a just-created folder wants the grid to land on. It cannot be applied
  // directly: the listing that contains it only arrives after the reload, so
  // the path is parked here and the effect that runs on the new list uses it.
  const [pendingFocus, setPendingFocus] = useState<string>('')
  const [dragPaths, setDragPaths] = useState<string[]>([])     // internal drag source (move)
  const [clip, setClip] = useState<Clip | null>(null)          // Ctrl+X / Ctrl+C, pending paste
  const [dropFolder, setDropFolder] = useState<string>('')     // folder highlighted as drop target
  const [toast, setToast] = useState<string>('')               // transient status (e.g. "Copied")
  const [launching, setLaunching] = useState<Launch | null>(null) // item playing the launch effect
  // Window show/hide transition. Starts 'hidden' because the window itself
  // opens hidden — see the show/hide effect below.
  const [winAnim, setWinAnim] = useState<'' | 'in' | 'out' | 'hidden'>('hidden')

  const gridRef = useRef<HTMLUListElement | null>(null)
  const toastTimer = useRef<number | undefined>(undefined)

  const showToast = (msg: string) => {
    setToast(msg)
    window.clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToast(''), 1600)
  }

  // Resolve the two category roots. Everything else keys off them, so re-running
  // this is what makes the grid follow a working directory change.
  const resolveRoots = useCallback(() => {
    KobaService.CategoryRoot('Files')
      .then((p) => { setFilesRoot(p); setFilesPath(p) })
      .catch((err) => setError(String(err)))
    KobaService.CategoryRoot('Apps')
      .then((p) => { setAppsRoot(p); setSelectedCat(p) })
      .catch((err) => setError(String(err)))
  }, [])

  useEffect(() => { resolveRoots() }, [resolveRoots])

  // The settings window can move the working directory out from under us.
  useEffect(() => {
    const off = Events.On('koba:rootchanged', () => resolveRoots())
    return () => { off() }
  }, [resolveRoots])


  // The Apps categories are the sub-directories directly under Apps/. They are
  // not a surface the user sorts — the panel is a place to navigate, so it stays
  // in name order whatever the grid beside it is doing — hence the empty
  // surface, which is what asks for the default.
  const loadAppCats = useCallback(async () => {
    if (!appsRoot) return
    try {
      const list = await KobaService.ListDir(appsRoot, '')
      setAppCats((list ?? []).filter((e) => e.isDir))
    } catch (err) {
      setError(String(err))
    }
  }, [appsRoot])

  useEffect(() => { loadAppCats() }, [loadAppCats])

  // Load the main grid for the active tab.
  const load = useCallback(async () => {
    setError('')
    if (tab === 'Files') {
      if (!filesPath) return
      setLoading(true)
      try {
        setEntries((await KobaService.ListDir(filesPath, 'files')) ?? [])
      } catch (err) {
        setError(String(err)); setEntries([])
      } finally { setLoading(false) }
    } else {
      if (!selectedCat) return
      setLoading(true)
      try {
        // In a category, show only the shortcuts; sub-directories are categories.
        // Dock and Apps list the same directory but name different surfaces:
        // they are the same shortcuts looked at for different reasons, so each
        // gets the order set for it.
        const list = (await KobaService.ListDir(selectedCat, tab === 'Dock' ? 'dock' : 'apps')) ?? []
        setEntries(list.filter((e) => !e.isDir))
      } catch (err) {
        setError(String(err)); setEntries([])
      } finally { setLoading(false) }
    }
  }, [tab, filesPath, selectedCat])

  useEffect(() => { load() }, [load])

  const reload = useCallback(() => { load(); loadAppCats() }, [load, loadAppCats])

  // Files registered/executed via drag & drop are handled in Go; it emits the
  // result so we can refresh the lists and surface any errors (e.g. duplicates).
  useEffect(() => {
    const off = Events.On('koba:dropresult', (ev: { data?: DropResult } & DropResult) => {
      const res: DropResult = ev.data ?? ev
      setDropError((res.errors ?? []).join('\n'))
      // A drop onto an app ran it and left the window up, so the item's own
      // flash is the only confirmation there is — elsewhere the window
      // disappearing carries that. It plays here rather than through
      // launchAndHide because the launch itself is already over: Go ran it
      // before emitting, and there is nothing to hide afterwards.
      if (res.ranApp && !(res.errors ?? []).length) {
        const path = res.ranApp
        setLaunching({ path, hides: false })
        window.setTimeout(() => {
          setLaunching((l) => (l?.path === path && !l.hides ? null : l))
        }, LAUNCH_MS)
      }
      reload()
    })
    return () => { off() }
  }, [reload])

  // Lets the stable window-level listeners below reload without re-subscribing.
  const reloadRef = useRef(reload)
  reloadRef.current = reload

  // Refresh everything: the backend forgets every icon it has extracted, then
  // the grid and the category list are listed again, so both the files and
  // their artwork are read afresh. The button spins until the listing is back.
  const [refreshing, setRefreshing] = useState(false)
  const refreshingRef = useRef(false)
  const refreshAll = useCallback(async () => {
    if (refreshingRef.current) return
    refreshingRef.current = true
    setRefreshing(true)
    try {
      await KobaService.Refresh()
      await Promise.all([load(), loadAppCats()])
    } catch (err) {
      setError(String(err))
    } finally {
      refreshingRef.current = false
      setRefreshing(false)
    }
  }, [load, loadAppCats])
  const refreshRef = useRef(refreshAll)
  refreshRef.current = refreshAll

  // F5 refreshes too — and must not reach WebView2, where it reloads the page.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'F5') return
      e.preventDefault()
      // Not while a name is being typed: relisting would pull the item out
      // from under the rename box.
      const el = e.target as HTMLElement | null
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) return
      refreshRef.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Grid icon size. The tier drives the tile layout through CSS variables
  // (style.css keys off data-icon-size) and the backend extracts artwork to
  // match, so changing it has to re-list as well as re-style.
  useEffect(() => {
    const apply = (size: string) => { document.documentElement.dataset.iconSize = size }
    KobaService.IconSize().then(apply).catch(() => {})
    const off = Events.On('koba:iconschanged', (ev: { data?: string }) => {
      if (typeof ev.data === 'string' && ev.data) apply(ev.data)
      reloadRef.current()
    })
    return () => { off() }
  }, [])

  // The version is fixed for the life of the process: read it once.
  useEffect(() => {
    KobaService.Version().then(setVersion).catch(() => {})
  }, [])

  // Whether Dock is offered as a tab. Nothing but the tab strip depends on the
  // setting itself: the strip's styling follows the tab that is open (the
  // dock-layout class in style.css), so there is nothing to put on <html> and
  // nothing to reload — Dock lists what Apps lists.
  useEffect(() => {
    KobaService.DockTab().then(setDockTab).catch(() => {})
    const off = Events.On('koba:docktabchanged', (ev: { data?: boolean }) => {
      if (typeof ev.data === 'boolean') setDockTab(ev.data)
    })
    return () => { off() }
  }, [])

  // Whether Files is sized separately from Apps. Only the window geometry
  // below depends on it.
  useEffect(() => {
    KobaService.SeparateSizes().then(setSeparateSizes).catch(() => {})
    const off = Events.On('koba:separatesizeschanged', (ev: { data?: boolean }) => {
      if (typeof ev.data === 'boolean') setSeparateSizes(ev.data)
    })
    return () => { off() }
  }, [])

  // The listing order. Nothing is held here: the backend applies the order for
  // the surface it is asked for, so re-listing is the whole of the update.
  useEffect(() => {
    const off = Events.On('koba:sortchanged', () => reloadRef.current())
    return () => { off() }
  }, [])

  // Single or double click to open. Nothing but the grid's mouse handling
  // depends on it, so there is no attribute for CSS and no reload.
  useEffect(() => {
    const apply = (mode: string) => setActivation(mode === 'single' ? 'single' : 'double')
    KobaService.Activation().then(apply).catch(() => {})
    const off = Events.On('koba:activationchanged', (ev: { data?: string }) => {
      if (typeof ev.data === 'string' && ev.data) apply(ev.data)
    })
    return () => { off() }
  }, [])

  // Transparency: the window is always created transparent, so what the setting
  // actually controls is how opaque the panel paints itself (style.css keys off
  // data-transparent). Purely visual, hence no reload.
  useEffect(() => {
    const apply = (on: boolean) => {
      document.documentElement.dataset.transparent = on ? 'true' : 'false'
    }
    KobaService.Transparent().then(apply).catch(() => {})
    const off = Events.On('koba:transparentchanged', (ev: { data?: boolean }) => {
      if (typeof ev.data === 'boolean') apply(ev.data)
    })
    return () => { off() }
  }, [])

  const tabs = dockTab ? TABS_WITH_DOCK : TABS_PLAIN

  const selectTab = (t: Tab) => {
    if (t === 'Files') setFilesPath(filesRoot)
    // Apps is where the tree is worked on, so going there starts at the top of
    // it. Dock is the launcher and keeps the category it was left on — the
    // same reason a reveal does not reset it either.
    if (t === 'Apps') setSelectedCat(appsRoot)
    setDropError('')
    setTab(t)
    // Switching tab reloads through the effect, but re-clicking the tab you are
    // already on changes no state — reload explicitly so a tab click always
    // refreshes the list. Together with the reload on show, this replaces a
    // manual refresh button.
    if (t === tab) reload()
  }

  // Follow the setting. Switching Dock on opens it — that is the tab someone
  // who wants a launcher strip wants to be on, and the same reason every
  // reveal goes there. Switching it off strands whoever is standing on it, so
  // they land on Apps, which is what Dock was showing anyway.
  useEffect(() => {
    setTab((t) => (dockTab ? 'Dock' : t === 'Dock' ? 'Apps' : t))
  }, [dockTab])

  // launchAndHide plays the launch effect on an item, then hides to the tray.
  // run performs the actual launch; the effect starts immediately so the
  // feedback is instant even if the shell takes a moment.
  const launchAndHide = (path: string, run: () => Promise<void>) => {
    if (launching) return // one launch at a time
    setLaunching({ path, hides: true })
    const started = Date.now()
    run()
      .then(() => {
        // Let the animation finish (minus however long the launch itself took).
        const rest = Math.max(0, LAUNCH_MS - (Date.now() - started))
        window.setTimeout(() => {
          Window.Hide()
          setLaunching(null)
          setWinAnim('hidden') // stay transparent until shown again
        }, rest)
      })
      .catch((err) => { setLaunching(null); setError(String(err)) })
  }

  // Double-click / Enter: navigate into a Files sub-directory, otherwise open
  // the item. Launching an app hides the window to the tray afterwards (get
  // out of the way, launcher-style); opening a File keeps the window up.
  const activate = (entry: Entry) => {
    if (tab === 'Files' && entry.isDir) {
      setFilesPath(entry.path)
      return
    }
    if (tab !== 'Files') {
      launchAndHide(entry.path, () => KobaService.Open(entry.path))
      return
    }
    KobaService.Open(entry.path).catch((err) => setError(String(err)))
  }

  // When the list changes, make the first item active and move keyboard focus
  // to the grid so it can be driven entirely from the keyboard. A just-created
  // folder takes that place instead — see pendingFocus.
  useEffect(() => {
    const found = pendingFocus ? entries.findIndex((e) => e.path === pendingFocus) : -1
    const index = found >= 0 ? found : 0
    setActiveIndex(index)
    setAnchorIndex(index)
    setSelected(new Set(found >= 0 && tab === 'Files' ? [pendingFocus] : []))
    if (pendingFocus) setPendingFocus('')
    if (entries.length > 0 && !renamePath) {
      requestAnimationFrame(() => {
        // preventScroll: when the grid is taller than its container, focusing
        // it scrolls the container to fit the grid in, which lands just past
        // the top padding rather than at the very top.
        gridRef.current?.focus({ preventScroll: true })
        // Only jump back to the top when nothing in particular is being
        // focused; the scroll-into-view effect below places the new folder.
        if (found < 0) gridRef.current?.parentElement?.scrollTo({ top: 0 })
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entries])

  // --- Window geometry -----------------------------------------------------
  //
  // Each layout remembers its own size and the window follows the layout. The
  // strip is one; Apps and Files are the management side and normally share
  // the other, since a window that changed shape every time you crossed
  // between them would be moving for no reason the user asked for.
  // separateSizes splits them, for a short wide launcher grid and a tall file
  // browser.
  //
  // The collapse has to happen here, and not only in what Go stores: the
  // *layout* is what the resize effect compares, and a layout that changed
  // between Apps and Files would re-centre the window on every crossing even
  // with the two sizes identical. Sharing means literally being the same
  // layout — which is 'apps', where the shared size has always been stored.
  //
  // The Dock strip's **height** is not remembered: it is one row of icons,
  // measured from what is on screen. Only the page can do that — the row
  // height depends on the icon tier and style.css derives the whole tile from
  // it, so Go would need a second copy of those numbers. Its width is
  // remembered like any other.
  const oneRow = tab === 'Dock'
  const layout: Layout =
    oneRow ? 'dock' : (separateSizes && tab === 'Files') ? 'files' : 'apps'
  const layoutRef = useRef(layout) // for the resize listener, which is stable
  layoutRef.current = layout

  // The row plus its gutters, in CSS pixels, or 0 when nothing is listed yet.
  // Measured from the row itself and not the scroller around it: .grid-wrap is
  // stretched to the window, so its height would only ever confirm the size the
  // window already is, and one left too tall could never shrink back.
  const measureRow = () => {
    const row = gridRef.current
    const wrap = row?.parentElement
    if (!row || !wrap) return 0
    const pad = getComputedStyle(wrap)
    return row.offsetHeight + parseFloat(pad.paddingTop) + parseFloat(pad.paddingBottom)
  }

  // Storing the geometry is debounced: a drag emits a resize per frame and each
  // store writes the config file. The pending one belongs to the layout that
  // was on screen when the resize happened, so switching layout has to commit
  // it first — see flushSize below.
  const saveTimer = useRef(0)
  const savePending = useRef<Layout | null>(null)

  // The strip's height is passed too; Go ignores it for that layout, which
  // keeps this one call for every layout.
  const saveSize = useCallback(async (which: Layout) => {
    const [width, height] = await Promise.all([Window.Width(), Window.Height()])
    await KobaService.SetWindowSize(which, width, height).catch(() => {})
  }, [])

  const flushSize = useCallback(async () => {
    const which = savePending.current
    if (!which) return
    savePending.current = null
    window.clearTimeout(saveTimer.current)
    await saveSize(which)
  }, [saveSize])

  useEffect(() => {
    const onResize = () => {
      savePending.current = layoutRef.current
      window.clearTimeout(saveTimer.current)
      saveTimer.current = window.setTimeout(() => {
        savePending.current = null
        void saveSize(layoutRef.current)
      }, WINDOW_SIZE_SAVE_MS)
    }
    window.addEventListener('resize', onResize)
    return () => { window.clearTimeout(saveTimer.current); window.removeEventListener('resize', onResize) }
  }, [saveSize])

  // Resizing the window is animated: switching mode changes the shape of the
  // launcher, and a window that jumps from a panel to a strip reads as a new
  // window rather than the same one changing. The tween is driven from here
  // because there is nothing to hand the job to — a native window has no CSS
  // transition, so each frame is its own SetSize.
  //
  // One call is kept in flight at a time; a frame that arrives while the last
  // has not come back is dropped rather than queued, so a slow bridge makes the
  // animation coarser instead of making it lag behind the pointer.
  const resizeFrame = useRef(0)
  const applySize = useCallback(async (
    toWidth: number, toHeight: number, minHeight: number, animate: boolean,
  ) => {
    cancelAnimationFrame(resizeFrame.current)
    const [fromWidth, fromHeight] = await Promise.all([Window.Width(), Window.Height()])
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches

    // The floor cannot be above the window at any point of the way, or the OS
    // clamps the step: it comes down before the tween and goes back up after.
    await Window.SetMinSize(LAUNCHER_MIN_WIDTH, Math.min(minHeight, fromHeight, toHeight))

    // Sizing alone would grow the window from its top-left corner and leave it
    // off-centre by half of what it gained. Centring after each step keeps it
    // where it was put and makes the change read as the launcher opening out
    // from the middle rather than reaching to the right and down.
    const step = async (width: number, height: number) => {
      await Window.SetSize(width, height)
      await Window.Center()
    }

    if (!animate || reduced || (fromWidth === toWidth && fromHeight === toHeight)) {
      await step(toWidth, toHeight)
      await Window.SetMinSize(LAUNCHER_MIN_WIDTH, minHeight)
      return
    }

    await new Promise<void>((done) => {
      const start = performance.now()
      let inFlight = false
      const tick = (now: number) => {
        const t = Math.min(1, (now - start) / RESIZE_MS)
        if (t >= 1) { void step(toWidth, toHeight).then(() => done()); return }
        if (!inFlight) {
          inFlight = true
          const eased = 1 - Math.pow(1 - t, 3)
          const width = Math.round(fromWidth + (toWidth - fromWidth) * eased)
          const height = Math.round(fromHeight + (toHeight - fromHeight) * eased)
          void step(width, height).finally(() => { inFlight = false })
        }
        resizeFrame.current = requestAnimationFrame(tick)
      }
      resizeFrame.current = requestAnimationFrame(tick)
    })
    await Window.SetMinSize(LAUNCHER_MIN_WIDTH, minHeight)
  }, [])

  // appliedLayout is the layout the window has actually been sized for, and it
  // is only set once the resize has gone through. Marking it up front looked
  // right and was not: switching tab reloads the listing, the new `entries`
  // re-runs this effect, and its cleanup cancels the apply that is still
  // waiting on Go. The re-run would then see no layout change and do nothing,
  // so the saved size was quietly dropped — Files, whose every visit begins
  // with a load, never got its size at all.
  const appliedLayout = useRef<Layout | null>(null)
  useEffect(() => {
    const changed = appliedLayout.current !== layout
    // Outside the strip there is nothing to do unless the layout just changed:
    // resizing on every listing change would fight the user's own resizing.
    if (!changed && !oneRow) return

    let cancelled = false
    void (async () => {
      // Commit the previous layout's pending size while the window still has
      // it. Our own resize below would otherwise restart the debounce, and by
      // the time it fired both the geometry and the layout would have moved on.
      if (changed) await flushSize()
      if (cancelled) return

      const [width, height, saved] = await Promise.all([
        Window.Width(),
        Window.Height(),
        KobaService.WindowSize(layout).catch(() => null),
      ])
      if (cancelled) return
      // SetSize speaks device-independent pixels while the measurement is in
      // CSS pixels; the two part company under display scaling, so convert with
      // the ratio the window itself gives.
      const scale = window.innerHeight > 0 ? height / window.innerHeight : 1

      // A zero means nothing was ever saved, so keep what the window has.
      const targetWidth = saved?.width || width
      let targetHeight = saved?.height || height
      let minHeight = LAUNCHER_MIN_HEIGHT
      if (oneRow) {
        const row = measureRow()
        if (!row) return // nothing listed yet; the next render measures it
        targetHeight = Math.max(1, Math.round(row * scale))
        minHeight = targetHeight // the floor has to come down before the size can
      }
      // The first application is a restore, not a change: the window is being
      // put back the size it was left at, so there is nothing to animate from.
      const animate = appliedLayout.current !== null
      await applySize(targetWidth, targetHeight, minHeight, animate)
      if (!cancelled) appliedLayout.current = layout
    })()
    return () => { cancelled = true; cancelAnimationFrame(resizeFrame.current) }
  }, [layout, oneRow, entries, flushSize, applySize])

  // Keep the active item scrolled into view as it moves. The Dock does not
  // scroll — it slides the row under a fixed centre instead, below.
  useEffect(() => {
    if (oneRow) return
    const el = gridRef.current?.children[activeIndex] as HTMLElement | undefined
    el?.scrollIntoView({ block: 'nearest' })
  }, [oneRow, activeIndex, entries])

  // --- The Dock: the active item is the centre --------------------------
  //
  // The strip does not scroll under a moving cursor; the cursor stays put and
  // the row slides beneath it, so whatever is in the middle is what Enter (or
  // a click) will run. The row is translated rather than scrolled: a scroller
  // would need half-a-window of padding at each end for the first and last
  // items to reach the centre, and percentage padding on a flex item resolves
  // against the *parent's* width — which is 200px wider whenever the category
  // panel is open, putting the centre 100px off.
  const [dockOffset, setDockOffset] = useState(0)

  // The strip has no ends: the list is laid out several times over, so there is
  // always another icon coming into view on either side. `copies` is odd and
  // the middle one is **home** — the copy the centre is normally in, with a
  // whole list rendered to its left and right. Short lists get more copies, or
  // a wide window would run past the two flanking ones and show a gap.
  const copies = oneRow && entries.length > 0
    ? Math.max(DOCK_MIN_COPIES, Math.ceil(DOCK_MIN_TILES / entries.length)) | 1
    : 1
  const homeBase = Math.floor(copies / 2) * entries.length

  // Which rendered tile is under the centre. It is an index into the repeated
  // list, so it says *which copy* as well as which item; activeIndex is the
  // item alone. Stepping off the end of home lets the row keep sliding the way
  // it was going, and the tile is put back in home afterwards — see below.
  const [centreSlot, setCentreSlot] = useState(0)
  const [noSlide, setNoSlide] = useState(false) // suppress the transition for one frame

  const slots = oneRow
    ? Array.from({ length: entries.length * copies }, (_, slot) => ({
        entry: entries[slot % entries.length], index: slot % entries.length, slot,
      }))
    : entries.map((entry, index) => ({ entry, index, slot: index }))

  // Rebuilt every render so the ResizeObserver below always calls a current
  // version, without having to re-observe when the active item changes.
  const centreDock = useRef(() => {})
  centreDock.current = () => {
    const row = gridRef.current
    const wrap = row?.parentElement
    const el = row?.children[oneRow ? centreSlot : activeIndex] as HTMLElement | undefined
    if (!row || !wrap || !el) return
    // offsetLeft is measured from the row (style.css makes it the offset
    // parent in this mode); the row starts at the wrap's left padding, and
    // clientWidth spans both paddings.
    const padLeft = parseFloat(getComputedStyle(wrap).paddingLeft)
    setDockOffset(Math.round(wrap.clientWidth / 2 - padLeft - el.offsetLeft - el.offsetWidth / 2))
  }

  useLayoutEffect(() => {
    if (!oneRow) { setDockOffset(0); return }
    centreDock.current()
  }, [oneRow, centreSlot, activeIndex, entries, catsOpen])

  // A new listing (or entering the mode) starts from home, with no slide: there
  // is nothing to slide from.
  useLayoutEffect(() => {
    if (!oneRow) return
    setNoSlide(true)
    setCentreSlot(homeBase)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [oneRow, entries, copies])

  // Put the centre back in the home copy once its slide has played. The list
  // repeats, so home holds a tile that looks exactly like the one on screen and
  // the swap is invisible — as long as the transition is off for that frame,
  // which is what noSlide is for. Without it the row would slide a whole lap
  // back, which is the jump this mode exists to avoid.
  //
  // A held arrow key can walk further than one copy before any of this settles;
  // that case is put back at once rather than waited out, so the centre can
  // never leave the tiles that are actually rendered.
  useEffect(() => {
    if (!oneRow || entries.length === 0) return
    const home = homeBase + activeIndex
    if (centreSlot === home) return
    const rehome = () => { setNoSlide(true); setCentreSlot(home) }
    // The centre is under a different *item*, not just a different copy of the
    // same one: something outside the strip moved the selection (Home/End, a
    // new listing), so there is no slide to wait for and the highlight would
    // otherwise sit on the wrong tile until there was.
    const sameItem = ((centreSlot % entries.length) + entries.length) % entries.length === activeIndex
    if (!sameItem || Math.abs(centreSlot - home) >= entries.length) { rehome(); return }
    const timer = window.setTimeout(rehome, DOCK_SLIDE_MS)
    return () => window.clearTimeout(timer)
  }, [oneRow, centreSlot, activeIndex, entries, homeBase])

  // One frame without the transition is all it takes; anything longer and the
  // next step would jump instead of sliding.
  useEffect(() => {
    if (!noSlide) return
    const frame = requestAnimationFrame(() => setNoSlide(false))
    return () => cancelAnimationFrame(frame)
  }, [noSlide, centreSlot])

  // Move the centre along the strip, in either direction, without end. The
  // slot is what moves; the item follows from it.
  const stepDock = (delta: number) => {
    const n = entries.length
    if (n === 0) return
    const slot = centreSlot + delta
    setCentreSlot(slot)
    setActiveIndex(((slot % n) + n) % n)
  }

  // The centre moves with the window, and with the category panel sliding in
  // and out beside the strip.
  useEffect(() => {
    const wrap = gridRef.current?.parentElement
    if (!oneRow || !wrap) return
    const observer = new ResizeObserver(() => centreDock.current())
    observer.observe(wrap)
    return () => observer.disconnect()
  }, [oneRow, entries])

  // The wheel walks the strip rather than scrolling it — with the row
  // translated there is nothing to scroll, and a wheel that moved the icons
  // without moving the selection would break the one rule of the mode. Deltas
  // are accumulated so a trackpad's many small ones step once, like a notch.
  const wheelDelta = useRef(0)
  const onDockWheel = (e: React.WheelEvent) => {
    if (entries.length === 0) return
    wheelDelta.current += e.deltaY !== 0 ? e.deltaY : e.deltaX
    const steps = Math.trunc(wheelDelta.current / WHEEL_STEP)
    if (steps === 0) return
    wheelDelta.current -= steps * WHEEL_STEP
    endCatDetour()
    stepDock(steps)
  }

  // --- Files selection ----------------------------------------------------
  // Selection is a Files-only idea: on Apps the active item is the only notion
  // of "current", so the helpers below leave the set empty there and every
  // operation falls back to the item it was invoked on.

  const selectOnly = (entry: Entry, index: number) => {
    setActiveIndex(index)
    setAnchorIndex(index)
    setSelected(new Set(tab === 'Files' ? [entry.path] : []))
  }

  const toggleSelect = (entry: Entry, index: number) => {
    setActiveIndex(index)
    setAnchorIndex(index)
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(entry.path)) next.delete(entry.path)
      else next.add(entry.path)
      return next
    })
  }

  const selectRange = (index: number) => {
    setActiveIndex(index)
    const [lo, hi] = anchorIndex <= index ? [anchorIndex, index] : [index, anchorIndex]
    setSelected(new Set(entries.slice(lo, hi + 1).map((e) => e.path)))
  }

  // What an operation acts on: the whole selection when the item invoked on is
  // part of it, otherwise just that item — the rule Explorer's context menu
  // follows, so a right-click outside the selection does not act on it.
  const targetsFor = (entry: Entry): Entry[] =>
    selected.has(entry.path) ? entries.filter((e) => selected.has(e.path)) : [entry]

  // Keyboard shortcuts have no clicked item to reason about, so they act on the
  // selection whenever there is one. Ctrl-clicking the active item *off* leaves
  // it focused but unselected, and Delete then has to mean the selection rather
  // than the one item that is visibly not part of it.
  const selectionOr = (entry: Entry): Entry[] =>
    selected.size > 0 ? entries.filter((e) => selected.has(e.path)) : [entry]

  const selectedCount = entries.reduce((n, e) => (selected.has(e.path) ? n + 1 : n), 0)

  // Names the modals and toasts use for a set of items.
  const describe = (items: Entry[]) =>
    items.length === 1 ? `“${items[0].name}”` : `${items.length} items`

  // --- Explorer operations ------------------------------------------------

  const startRename = (entry: Entry) => {
    setMenu(null)
    setRenamePath(entry.path)
    setRenameValue(entry.name)
  }

  const commitRename = () => {
    const path = renamePath
    const name = renameValue.trim()
    setRenamePath('')
    if (!name) return
    KobaService.Rename(path, name)
      .then(reload)
      .catch((err) => setError(String(err)))
  }

  // Copy fills both clipboards: the Windows one, so the files can be pasted
  // into Explorer, and koba's own, so Ctrl+V here duplicates them. Remembering
  // it locally is what makes the second half work — the Windows clipboard is
  // readable from the webview only as text, and a paste has to know it is a
  // copy rather than a move.
  const doCopyFile = (items: Entry[]) => {
    setMenu(null)
    setClip({ mode: 'copy', paths: items.map((e) => e.path) })
    KobaService.CopyToClipboard(items.map((e) => e.path))
      .then(() => showToast(items.length === 1 ? 'Copied file' : `Copied ${items.length} files`))
      .catch((err) => setError(String(err)))
  }

  // The Windows file-properties sheet, as Explorer's context menu offers.
  const doProperties = (entry: Entry) => {
    setMenu(null)
    KobaService.Properties(entry.path).catch((err) => setError(String(err)))
  }

  const doCopyPath = (items: Entry[]) => {
    setMenu(null)
    // One path per line, so pasting several into a shell or an editor works.
    KobaService.CopyText(items.map((e) => e.path).join('\r\n'))
      .then(() => showToast(items.length === 1 ? 'Copied path' : `Copied ${items.length} paths`))
      .catch((err) => setError(String(err)))
  }

  const doDelete = (items: Entry[]) => {
    KobaService.Delete(items.map((e) => e.path))
      .then(() => { setConfirmDel(null); reload() })
      .catch((err) => { setConfirmDel(null); setError(String(err)) })
  }

  const doCreateFolder = () => {
    const target = newFolder
    const name = newFolderName.trim()
    setNewFolder(null)
    if (!target || !name) return
    KobaService.CreateFolder(target.parent, name)
      .then((created) => {
        // Land on what was just made. On Files that is the grid's active item;
        // on Apps the new directory is a category, so the equivalent is to
        // select it — either way the next thing you do is put something in it.
        if (tab !== 'Files') setSelectedCat(created)
        else setPendingFocus(created)
        reload()
      })
      .catch((err) => setError(String(err)))
  }

  // Opens the create-directory prompt for a surface: the Files grid creates a
  // folder, the category panel creates a category.
  const promptNewFolder = (parent: string, title: string) => {
    setMenu(null)
    setNewFolderName('')
    setNewFolder({ parent, title })
  }

  // Cut & paste complements dragging: a drag can only reach what is on screen
  // (a sub-folder or an ancestor crumb), so moving into a different branch —
  // cut here, navigate anywhere, paste — needs this.
  const doCut = (items: Entry[]) => {
    setMenu(null)
    setClip({ mode: 'cut', paths: items.map((e) => e.path) })
    showToast('Cut ' + describe(items))
  }

  // A cut is spent by its paste — the items are somewhere else now, so pasting
  // again would fail. A copy is not: Explorer lets one copy be pasted into
  // several folders, and so does this.
  const doPaste = () => {
    setMenu(null)
    if (!clip) return
    if (clip.mode === 'copy') {
      KobaService.Copy(clip.paths, filesPath)
        .then(reload)
        .catch((err) => { reload(); setError(String(err)) })
      return
    }
    setClip(null)
    doMove(clip.paths, filesPath)
  }

  const doMove = (srcs: string[], destDir: string) => {
    setDragPaths([]); setDropFolder('')
    // Moving something back where it already lives is a no-op, not an error, so
    // those are dropped before the call rather than reported.
    const moving = srcs.filter(
      (src) => src.replace(/[\\/][^\\/]+$/, '').toLowerCase() !== destDir.toLowerCase(),
    )
    if (moving.length === 0) return
    KobaService.Move(moving, destDir)
      .then(reload)
      .catch((err) => { reload(); setError(String(err)) })
  }

  // Keyboard navigation over the grid: arrows move the active item, Enter runs
  // it, F2 renames and Delete removes (Files only).
  const onGridKeyDown = (e: React.KeyboardEvent<HTMLUListElement>) => {
    if (entries.length === 0) return
    const active = entries[activeIndex]
    // Alt+Enter opens the properties sheet, matching Explorer. Checked before
    // plain Enter so it does not launch the item instead.
    if (e.key === 'Enter' && e.altKey) {
      e.preventDefault()
      doProperties(active)
      return
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      activate(active)
      return
    }
    if (e.key === 'F2') {
      e.preventDefault()
      startRename(active)
      return
    }
    // The rest operate on the selection when there is one, else the active item.
    const targets = selectionOr(active)
    if (tab === 'Files' && e.key === 'Delete') {
      e.preventDefault()
      setConfirmDel(targets)
      return
    }
    // Ctrl+X cuts for a later paste elsewhere, Ctrl+C copies the files
    // themselves — to the Windows clipboard and to koba's, so Ctrl+V here
    // duplicates them (Files only); Escape clears whichever is pending.
    if (tab === 'Files' && e.ctrlKey && (e.key === 'x' || e.key === 'X')) {
      e.preventDefault()
      doCut(targets)
      return
    }
    if (tab === 'Files' && e.ctrlKey && (e.key === 'c' || e.key === 'C')) {
      e.preventDefault()
      doCopyFile(targets)
      return
    }
    if (tab === 'Files' && e.ctrlKey && (e.key === 'a' || e.key === 'A')) {
      e.preventDefault()
      setSelected(new Set(entries.map((en) => en.path)))
      return
    }
    if (e.key === 'Escape' && (clip || selected.size > 0)) {
      e.preventDefault()
      setClip(null)
      setSelected(new Set())
      return
    }

    // Ctrl+arrows are window-level shortcuts (switch tab / category), so the
    // grid must not also move the active item. Shift+arrows are ours, though:
    // they extend the selection.
    if (e.ctrlKey || e.altKey || e.metaKey) return

    // Back in the grid: put away a panel that only opened to cycle categories.
    // It sits above the Dock's own arrow handling because that branch returns
    // early — which is exactly why the strip used to keep the panel on screen
    // while Apps put it away. Both surfaces answer to the same rule, so the
    // rule belongs before either of them acts on the key.
    if (GRID_NAV_KEYS.includes(e.key)) endCatDetour()

    // The Dock strip has no ends to stop at: it is one row repeated, so the
    // arrows just keep it moving and the list comes round again. In the tiled
    // grids the ends stay hard, since there a row above or below is what "past
    // the end" would have meant.
    if (oneRow && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
      e.preventDefault()
      stepDock(e.key === 'ArrowRight' ? 1 : -1)
      return
    }

    const cols = gridRef.current ? columnCount(gridRef.current) : 1
    let next = activeIndex
    switch (e.key) {
      case 'ArrowRight': next = activeIndex + 1; break
      case 'ArrowLeft': next = activeIndex - 1; break
      case 'ArrowDown': next = activeIndex + cols; break
      case 'ArrowUp': next = activeIndex - cols; break
      case 'Home': next = 0; break
      case 'End': next = entries.length - 1; break
      default: return
    }
    e.preventDefault()
    if (next < 0 || next >= entries.length) return
    if (tab === 'Files' && e.shiftKey) selectRange(next)
    else selectOnly(entries[next], next)
  }

  // Files breadcrumb trail.
  const filesRootName = filesRoot ? (splitSegments(filesRoot).pop() ?? 'Files') : 'Files'
  const rel = filesRoot && filesPath.startsWith(filesRoot) ? filesPath.slice(filesRoot.length) : ''
  const relSegments = splitSegments(rel)
  const crumbs = [
    { name: filesRootName, path: filesRoot },
    ...relSegments.map((seg, i) => ({
      name: seg,
      path: filesRoot + relSegments.slice(0, i + 1).map((s) => '\\' + s).join(''),
    })),
  ]
  const inSubdir = tab === 'Files' && crumbs.length > 1

  // Apps category list = the root plus its sub-directories.
  const appsRootName = appsRoot ? (splitSegments(appsRoot).pop() ?? 'Apps') : 'Apps'
  const catItems: CatItem[] = [
    { name: appsRootName, path: appsRoot },
    ...appCats.map((d) => ({ name: d.name, path: d.path })),
  ]

  // Keep the selected category in view, the way the grid keeps its active item
  // there. Ctrl+↑/↓ walks the list while the panel scrolls, and the highlight
  // is the only thing saying which category is current — off-screen, it says
  // nothing at all.
  const selectedCatRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    selectedCatRef.current?.scrollIntoView({ block: 'nearest' })
  }, [selectedCat, catsOpen, catItems.length])

  // Whether the category panel is open only because Ctrl+↑/↓ opened it. That
  // detour ends the moment a plain arrow moves the grid again, and a panel
  // that opened itself then closes itself — it is covering the icons, and the
  // category it was there to show is already chosen. One the user opened, by
  // the pull-tab or by clicking a category, is theirs and stays put.
  const catsAutoOpened = useRef(false)

  // Called wherever the user goes back to picking an icon. Everything that
  // moves the grid has to say so — the arrows on either surface, and the wheel
  // over the strip — since the detour is over the moment the icons move again,
  // whichever gesture moved them.
  const endCatDetour = () => {
    if (!catsAutoOpened.current) return
    catsAutoOpened.current = false
    setCatsOpen(false)
  }

  // Window-level keyboard shortcuts: Ctrl+Left/Right switch tab, and (on Dock
  // and Apps, which share a category) Ctrl+Up/Down cycle categories, opening
  // the panel. A ref keeps the listener free of stale state — the set of tabs
  // included, since Dock comes and goes with the setting.
  const navRef = useRef({ tab, tabs, catItems, selectedCat, selectTab, catsOpen })
  navRef.current = { tab, tabs, catItems, selectedCat, selectTab, catsOpen }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const st = navRef.current
      if (!e.ctrlKey) return

      // Ctrl+Left / Ctrl+Right: move between the tabs. This is the only way out
      // of Dock, which has no bottom bar to click.
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault()
        const delta = e.key === 'ArrowRight' ? 1 : -1
        const n = st.tabs.length
        const next = st.tabs[(st.tabs.indexOf(st.tab) + delta + n) % n]
        if (next !== st.tab) st.selectTab(next)
        return
      }

      // Ctrl+Up / Ctrl+Down: cycle the categories. Dock and Apps show the same
      // ones, so both get this; Files has its own navigation.
      if (st.tab === 'Files') return
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
      if (st.catItems.length === 0) return
      e.preventDefault()
      const idx = Math.max(0, st.catItems.findIndex((c) => c.path === st.selectedCat))
      const delta = e.key === 'ArrowDown' ? 1 : -1
      const next = st.catItems[(idx + delta + st.catItems.length) % st.catItems.length]
      // Remember that this opened the panel, so going back to the grid can
      // close it again. A panel the user opened is theirs, and stays.
      if (!st.catsOpen) catsAutoOpened.current = true
      setCatsOpen(true)
      setSelectedCat(next.path)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Ctrl+V, scoped to the tab it happens on: on Apps it runs the active
  // app with the clipboard text as its first argument (e.g. "copy full
  // path" in Files, then paste onto an editor shortcut); on Files it completes
  // a cut or a copy. Ignored while a rename/modal has focus, so those keep
  // normal paste.
  const pasteRef = useRef({ tab, entries, activeIndex, busy: false, launch: launchAndHide, hasClip: false, paste: () => {} })
  pasteRef.current = {
    tab,
    entries,
    activeIndex,
    busy: Boolean(renamePath) || Boolean(confirmDel) || Boolean(newFolder),
    launch: launchAndHide,
    hasClip: clip !== null,
    paste: doPaste,
  }
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const st = pasteRef.current
      if (st.busy) return
      if (st.tab === 'Files') {
        if (!st.hasClip) return
        e.preventDefault()
        st.paste()
        return
      }
      const activeApp = st.entries[st.activeIndex]
      if (!activeApp) return
      const text = e.clipboardData?.getData('text')?.trim()
      if (!text) return
      e.preventDefault()
      st.launch(activeApp.path, () => KobaService.RunWith(activeApp.path, [text]))
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [])

  // Window show/hide transitions. The Go side reveals the window and emits
  // "koba:shown" so we can play the entrance; to hide it emits "koba:hiderequest"
  // instead of hiding directly, letting the exit animation finish before we call
  // Window.Hide() ourselves (Go hides anyway if we never do).
  // While the window is hidden the panel stays transparent ('hidden'), so a
  // freshly shown window cannot paint a frame at full opacity before the
  // entrance animation starts — that one frame is what read as a flicker.
  const hideWithEffect = useCallback(() => {
    setWinAnim('out')
    window.setTimeout(() => { Window.Hide(); setWinAnim('hidden') }, WINDOW_OUT_MS)
  }, [])

  const reveal = useCallback(() => {
    setWinAnim('in')
    window.setTimeout(() => setWinAnim(''), WINDOW_IN_MS)
    // Dock is the fast way in, so a launcher that has it always comes up there
    // — whatever tab the last visit wandered off to. setTab rather than
    // selectTab: the category it was left on is kept, since that is the one
    // thing about the strip worth carrying between visits.
    if (dockTabRef.current) setTab('Dock')
    // The launcher is hidden most of the time, so files may have changed behind
    // its back; refresh every time it comes up.
    reloadRef.current()
  }, [])

  // Read the live values inside the stable listeners below.
  const winAnimRef = useRef(winAnim)
  winAnimRef.current = winAnim
  const dockTabRef = useRef(dockTab)
  dockTabRef.current = dockTab
  const oneRowRef = useRef(oneRow)
  oneRowRef.current = oneRow

  // Escape hides the window — but only when it is the last thing Escape could
  // mean. Anything on screen that Escape dismisses claims it first: a context
  // menu, a rename, a prompt, a pending cut/copy or a selection. Those are
  // handled where they live; this only has to know that they are up, which is
  // why it is a flag rather than an ordering between listeners (two window
  // listeners run in registration order, and the menu's is added after this).
  const escBusyRef = useRef(false)
  escBusyRef.current =
    Boolean(menu) || Boolean(renamePath) || Boolean(confirmDel) || Boolean(newFolder) ||
    tabMenu || clip !== null || selected.size > 0

  useEffect(() => {
    const offShown = Events.On('koba:shown', reveal)
    const offHide = Events.On('koba:hiderequest', () => hideWithEffect())

    // "Hide when it loses focus": Go only emits this while the setting is on,
    // so what is left to decide here is where it applies. The **Dock strip
    // only** — Tile is where the things that legitimately take focus live (the
    // native picker behind the +, the properties sheet, a drag starting in
    // Explorer), and a window that vanished for those would be unusable. A
    // window already hidden, or on its way out, has nothing to do either.
    const offBlur = Events.On('koba:blur', () => {
      if (!oneRowRef.current) return
      if (winAnimRef.current === 'hidden' || winAnimRef.current === 'out') return
      hideWithEffect()
    })

    // Escape puts the launcher away, whatever the mode or tab — the same thing
    // the ✕ and the hotkey do. See escBusyRef for what outranks it.
    const onEscape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || escBusyRef.current) return
      if (winAnimRef.current === 'hidden' || winAnimRef.current === 'out') return
      e.preventDefault()
      hideWithEffect()
    }
    window.addEventListener('keydown', onEscape)

    // Backstops for revealing. The window is shown with Focus(), so 'focus' is
    // a reliable second signal if the event is missed; any input is a last
    // resort, so the panel can never stay stuck invisible.
    const revealIfHidden = () => { if (winAnimRef.current === 'hidden') reveal() }
    window.addEventListener('focus', revealIfHidden)
    window.addEventListener('keydown', revealIfHidden)
    window.addEventListener('mousemove', revealIfHidden)

    // The window starts hidden, but if this page loads while it is already up
    // (dev reload, or the very first show) there is nothing to wait for.
    if (document.hasFocus()) reveal()

    return () => {
      offShown(); offHide(); offBlur()
      window.removeEventListener('keydown', onEscape)
      window.removeEventListener('focus', revealIfHidden)
      window.removeEventListener('keydown', revealIfHidden)
      window.removeEventListener('mousemove', revealIfHidden)
    }
  }, [hideWithEffect, reveal])

  // Close the context menu on any outside click, scroll, or Escape. The menu
  // scrolls itself when it is taller than the window, so its own scrolling must
  // not count — the listener is on capture, which sees that too.
  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(null)
    const onScroll = (e: Event) => {
      if (e.target instanceof Node && menuRef.current?.contains(e.target)) return
      setMenu(null)
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu(null) }
    window.addEventListener('click', close)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('keydown', onKey)
    }
  }, [menu])

  // The Dock's tab menu closes the same way, minus the scroll: it hangs off the
  // strip, which does not scroll. The click that opens it stops propagating at
  // the pull-tab, so this listener cannot see it and shut the menu again in the
  // same gesture. Escape closes it before Escape can mean "hide" (escBusyRef).
  useEffect(() => {
    if (!tabMenu) return
    const close = () => setTabMenu(false)
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); setTabMenu(false) }
    }
    window.addEventListener('click', close)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('keydown', onKey)
    }
  }, [tabMenu])

  // Ctrl+←/→ can leave the strip with the menu still open; it is only rendered
  // on Dock, so without this it would be waiting there on the way back.
  useEffect(() => { setTabMenu(false) }, [tab])

  // Keep the whole menu on screen. The launcher is a short strip — about three
  // rows of icons — so a menu opened in its lower half runs off the bottom
  // almost every time, and the items that fall off (Delete, Properties) are the
  // ones a truncated menu hides.
  //
  // It **flips** rather than slides: a menu nudged just far enough to fit ends
  // up under the pointer, where the click that opened it can land on an item.
  // Growing up from the click keeps the pointer at a corner, which is what
  // every other context menu does. Sliding is only the fallback for a menu
  // taller (or wider) than the window itself, and that one also scrolls.
  //
  // Measuring has to happen before the browser paints, hence the layout effect:
  // the first position is the raw click point, and a frame showing the menu
  // there would be a visible jump.
  const menuRef = useRef<HTMLUListElement>(null)
  const [menuPos, setMenuPos] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    if (!menu) { setMenuPos(null); return }
    const el = menuRef.current
    if (!el) return
    const margin = 8
    const { width, height } = el.getBoundingClientRect()
    const fit = (at: number, size: number, limit: number) =>
      at + size <= limit - margin ? at : Math.max(margin, Math.min(at - size, limit - margin - size))
    setMenuPos({
      left: fit(menu.x, width, window.innerWidth),
      top: fit(menu.y, height, window.innerHeight),
    })
  }, [menu])

  const openItemMenu = (e: React.MouseEvent, entry: Entry, index: number) => {
    e.preventDefault()
    e.stopPropagation()
    // Right-clicking inside the selection keeps it (the menu then acts on the
    // whole thing); right-clicking outside it selects just that item first.
    if (selected.has(entry.path)) setActiveIndex(index)
    else selectOnly(entry, index)
    setMenu({ x: e.clientX, y: e.clientY, entry })
  }

  const emptyState = () => {
    if (tab === 'Files') {
      return inSubdir
        ? <p>This folder is empty.</p>
        : <p className="hint">Drop files into the <b>Files</b> folder.</p>
    }
    return selectedCat === appsRoot
      ? <p className="hint">Drop shortcuts (.lnk) into the <b>Apps</b> folder.</p>
      : <p>No apps in this category.</p>
  }

  const gridRegion = (
    <>
      {error && <div className="error" role="alert">{error}</div>}
      {!error && loading && <div className="empty">Loading…</div>}
      {!error && !loading && entries.length === 0 && (
        <div className="empty">{emptyState()}</div>
      )}
      {!error && !loading && entries.length > 0 && (
        <ul
          className="grid"
          tabIndex={0}
          ref={gridRef}
          onKeyDown={onGridKeyDown}
          onWheel={oneRow ? onDockWheel : undefined}
          style={oneRow ? { transform: `translateX(${dockOffset}px)` } : undefined}
          data-no-slide={oneRow && noSlide ? '' : undefined}
          aria-label="items"
        >
          {/* On the Dock the list is rendered several times over, so `slot`
              (which copy) and `i` (which item) part company. The centre is a
              slot: only the one under it is active, not its look-alikes. */}
          {slots.map(({ entry, index: i, slot }) => {
            const isApp = tab !== 'Files' && !entry.isDir
            const isFolder = tab === 'Files' && entry.isDir
            const renaming = renamePath === entry.path
            const isActive = oneRow ? slot === centreSlot : i === activeIndex
            return (
              <li key={`${slot}:${entry.path}`}>
                <button
                  className={`item ${isActive ? 'is-active' : ''} ${selected.has(entry.path) ? 'is-selected' : ''} ${dropFolder === entry.path ? 'is-drop' : ''} ${launching?.path === entry.path ? 'is-launching' : ''} ${clip?.mode === 'cut' && clip.paths.includes(entry.path) ? 'is-cut' : ''}`}
                  tabIndex={-1}
                  aria-selected={selected.has(entry.path) || isActive}
                  // Ctrl-click toggles one item, Shift-click takes a range from
                  // the anchor, a plain click replaces the selection.
                  onClick={(e) => {
                    const modified = e.ctrlKey || e.metaKey || e.shiftKey || e.altKey
                    if (tab === 'Files' && (e.ctrlKey || e.metaKey)) toggleSelect(entry, i)
                    else if (tab === 'Files' && e.shiftKey) selectRange(i)
                    else selectOnly(entry, i)
                    // Bring the copy that was actually clicked to the centre,
                    // rather than its twin somewhere off screen.
                    if (oneRow) setCentreSlot(slot)
                    gridRef.current?.focus()
                    // Single-click activation, when it is switched on. A
                    // *modified* click is a selection gesture and never opens
                    // anything; nor does a right-click, which fires contextmenu
                    // rather than click, so the menu and the properties sheet
                    // stay reachable in either mode.
                    if (activation === 'single' && !modified && !renaming) activate(entry)
                  }}
                  // In single mode the first of the two clicks has already
                  // opened the item; acting again here would open it twice.
                  onDoubleClick={() => {
                    if (!renaming && activation === 'double') activate(entry)
                  }}
                  onContextMenu={(e) => openItemMenu(e, entry, i)}
                  title={entry.path}
                  // Internal drag to move: onto a folder in Files, onto a
                  // category in Apps. Dragging an item that is part of the
                  // selection drags the whole selection.
                  draggable={!renaming}
                  onDragStart={(e) => {
                    const paths = targetsFor(entry).map((t) => t.path)
                    setDragPaths(paths)
                    e.dataTransfer.setData('text/plain', paths.join('\r\n'))
                    e.dataTransfer.effectAllowed = 'move'
                  }}
                  onDragEnd={() => { setDragPaths([]); setDropFolder('') }}
                  onDragOver={(e) => {
                    if (isFolder && dragPaths.length > 0 && !dragPaths.includes(entry.path)) {
                      e.preventDefault()
                      e.dataTransfer.dropEffect = 'move'
                      setDropFolder(entry.path)
                    }
                  }}
                  onDragLeave={() => { if (dropFolder === entry.path) setDropFolder('') }}
                  onDrop={(e) => {
                    if (isFolder && dragPaths.length > 0 && !dragPaths.includes(entry.path)) {
                      e.preventDefault()
                      doMove(dragPaths, entry.path)
                    }
                  }}
                  // Native OS-file drop onto an app runs it with the files as args.
                  {...(isApp ? { 'data-file-drop-target': true, 'data-koba-app': entry.path } : {})}
                >
                  <span className="item-icon">
                    {entry.icon
                      ? <img src={entry.icon} alt="" draggable={false} />
                      : <span className="item-icon-fallback">{entry.isDir ? '📁' : '📄'}</span>}
                  </span>
                  {renaming ? (
                    <input
                      className="item-rename"
                      autoFocus
                      value={renameValue}
                      onChange={(e) => setRenameValue(e.target.value)}
                      onClick={(e) => e.stopPropagation()}
                      onDoubleClick={(e) => e.stopPropagation()}
                      onBlur={commitRename}
                      onKeyDown={(e) => {
                        e.stopPropagation()
                        if (e.key === 'Enter') { e.preventDefault(); commitRename() }
                        else if (e.key === 'Escape') { e.preventDefault(); setRenamePath('') }
                      }}
                    />
                  ) : (
                    <span className="item-name">{entry.name}</span>
                  )}
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </>
  )

  // The tab bar doubles as the window's drag region and holds the window
  // controls. It sits at the bottom of the panel (see the render below), which
  // keeps the launcher from reading like an ordinary titled window.
  const navBar = (
    <nav className="tabs" role="tablist">
        {tabs.map((t) => (
          <button
            key={t}
            role="tab"
            aria-selected={tab === t}
            className={`tab ${tab === t ? 'is-active' : ''}`}
            onClick={() => selectTab(t)}
            title={`${t}  (Ctrl+← / →)`}
          >
            {t}
          </button>
        ))}
        {/* The version takes the space beside the tabs only while nothing else
            wants it: the breadcrumbs of a Files sub-directory replace it. */}
        {!inSubdir && version && (
          <span className="version">Koba {version}</span>
        )}
        {/* Files breadcrumbs live in the bar, using the space beside the tabs. */}
        {inSubdir && (
          <div className="crumbs">
            {crumbs.map((c, i) => (
              <span key={c.path} className="crumb-wrap">
                {/* The root crumb would just repeat the "Files" tab beside it, so
                    it is drawn as the leading separator — still clickable, and
                    still a drop target for moving an item back to the root. */}
                {i > 1 && <span className="crumb-sep">›</span>}
                <button
                  className={`crumb ${i === 0 ? 'crumb-root' : ''} ${dropFolder === c.path ? 'is-drop' : ''}`}
                  onClick={() => setFilesPath(c.path)}
                  disabled={i === crumbs.length - 1}
                  title={i === 0 ? c.name : undefined}
                  // Dropping an item on an ancestor crumb moves it up a level.
                  onDragOver={(e) => {
                    if (dragPaths.length > 0 && i < crumbs.length - 1) {
                      e.preventDefault()
                      e.dataTransfer.dropEffect = 'move'
                      setDropFolder(c.path)
                    }
                  }}
                  onDragLeave={() => { if (dropFolder === c.path) setDropFolder('') }}
                  onDrop={(e) => {
                    if (dragPaths.length > 0 && i < crumbs.length - 1) {
                      e.preventDefault()
                      doMove(dragPaths, c.path)
                    }
                  }}
                >
                  {i === 0 ? '›' : c.name}
                </button>
              </span>
            ))}
          </div>
        )}
        {/* Only worth saying once there is more than one: a single selection is
            already obvious from the highlight. */}
        {tab === 'Files' && selectedCount > 1 && (
          <span className="selcount">{selectedCount} selected</span>
        )}
        <div className="nav-spacer" />
        <button
          className={`winbtn refreshbtn ${refreshing ? 'is-refreshing' : ''}`}
          onClick={() => refreshAll()}
          aria-label="refresh"
          title="Refresh  (F5)"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M20 11a8 8 0 1 0-2.3 5.7" /><polyline points="20 4 20 11 13 11" />
          </svg>
        </button>
        <button className="winbtn hidebtn" onClick={hideWithEffect} aria-label="hide" title="Hide to tray">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <line x1="6" y1="6" x2="18" y2="18" /><line x1="6" y1="18" x2="18" y2="6" />
          </svg>
        </button>
    </nav>
  )

  return (
    <div
      className={`app ${launching?.hides ? 'is-launching' : ''} ${winAnim ? 'win-' + winAnim : ''}`}
      data-file-drop-target
      data-koba-tab={tab}
      data-koba-files-dir={filesPath}
    >
      {dropError && (
        <div className="drop-error" role="alert">
          {dropError}
          <button className="drop-error-close" onClick={() => setDropError('')} aria-label="dismiss">✕</button>
        </div>
      )}

      {/* Dock and Apps are the same surface — the selected category's
          shortcuts, and the panel that picks the category. What differs is the
          shape, which dock-layout supplies: one non-wrapping row, no +. */}
      {tab !== 'Files' ? (
        <main className={`content apps-layout ${oneRow ? 'dock-layout' : ''}`}>
          <div className="grid-wrap">{gridRegion}</div>
          {/* Add a shortcut: floats over the bottom-right of the grid, so it is
              where new items land without taking any room from the icons. */}
          <button
            className={`fab addshortcut ${catsOpen ? 'is-open' : ''}`}
            onClick={() =>
              KobaService.AddShortcut(selectedCat)
                .then((name) => { if (name) { reload(); showToast('Added ' + name) } })
                .catch((err) => setError(String(err)))
            }
            aria-label="add shortcut"
            title="Add shortcut from an .exe"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" />
            </svg>
          </button>
          {/* The Dock's way out, and the mirror of the category pull-tab on the
              other edge: the strip drops the bottom bar, so Apps and Files were
              reachable only by Ctrl+←/→. One tab, one small menu — a bar of two
              buttons would be the thing the strip exists to be rid of, and the
              gutter it sits in costs the icons nothing. */}
          {oneRow && (
            <>
              <button
                className={`tab-handle ${tabMenu ? 'is-open' : ''}`}
                // The window listener that closes the menu must not see the
                // click that opened it, or the two cancel out.
                onClick={(e) => { e.stopPropagation(); setTabMenu((v) => !v) }}
                aria-label="Go to another tab"
                aria-expanded={tabMenu}
                title="Apps / Files  (Ctrl+← / →)"
              >
                {tabMenu ? '◀' : '▶'}
              </button>
              {tabMenu && (
                <ul className="ctxmenu tabmenu" onClick={(e) => e.stopPropagation()}>
                  {tabs.filter((t) => t !== 'Dock').map((t) => (
                    <li key={t}>
                      {/* No per-item key hint: Ctrl+←/→ walks the tabs rather
                          than naming one, so it belongs on the tab's title. */}
                      <button onClick={() => { setTabMenu(false); selectTab(t) }}>{t}</button>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
          {/* Pull-tab on the right edge, vertically centred: the way in and out
              of the category panel. It rides along as the panel slides open. */}
          <button
            className={`cat-handle ${catsOpen ? 'is-open' : ''}`}
            onClick={() => { catsAutoOpened.current = false; setCatsOpen((v) => !v) }}
            aria-label={catsOpen ? 'Hide categories' : 'Show categories'}
            aria-expanded={catsOpen}
            title={catsOpen ? 'Hide categories' : 'Show categories  (Ctrl+↑ / ↓)'}
            // Dragging a shortcut onto the closed tab opens the panel, so it
            // can be dropped on a category without breaking off the drag.
            onDragOver={(e) => { if (dragPaths.length > 0) { e.preventDefault(); setCatsOpen(true) } }}
          >
            {catsOpen ? '▶' : '◀'}
          </button>
          {catsOpen && (
            <aside className="catlist">
              <div className="catlist-title">
                <span>Categories</span>
                {/* The panel's own + adds to the panel: a new category. */}
                <button
                  className="catlist-add"
                  onClick={() => promptNewFolder(appsRoot, 'New category')}
                  aria-label="add category"
                  title="New category"
                >
                  +
                </button>
                <button
                  className="catlist-close"
                  onClick={() => { catsAutoOpened.current = false; setCatsOpen(false) }}
                  aria-label="collapse categories"
                  title="Collapse"
                >
                  ✕
                </button>
              </div>
              {/* The categories are the only part that scrolls: the header
                  carries the + and the ✕, which stay reachable however short
                  the window is. */}
              <div className="catlist-items">
              {catItems.map((c) => (
                <button
                  key={c.path}
                  ref={selectedCat === c.path ? selectedCatRef : undefined}
                  className={`cat ${selectedCat === c.path ? 'is-active' : ''} ${dropFolder === c.path ? 'is-drop' : ''}`}
                  onClick={() => { catsAutoOpened.current = false; setSelectedCat(c.path) }}
                  title={c.name}
                  // Dropping a shortcut on a category moves it there.
                  onDragOver={(e) => {
                    if (dragPaths.length === 0) return
                    e.preventDefault()
                    e.dataTransfer.dropEffect = 'move'
                    setDropFolder(c.path)
                  }}
                  onDragLeave={() => { if (dropFolder === c.path) setDropFolder('') }}
                  onDrop={(e) => {
                    if (dragPaths.length === 0) return
                    e.preventDefault()
                    doMove(dragPaths, c.path)
                  }}
                >
                  {c.name}
                </button>
              ))}
              {/* Inside the scroller, not pinned under it: it is a hint, and a
                  short panel needs the row for a category more than for this. */}
              <p className="catlist-hint">Ctrl+↑ / ↓ to switch</p>
              </div>
            </aside>
          )}
        </main>
      ) : (
        <main className="content files-layout">
          <div className="grid-wrap">{gridRegion}</div>
          {/* Same corner, same rule as Apps: adds what this grid holds —
              here a folder (files themselves arrive by drag & drop). */}
          <button
            className="fab"
            onClick={() => promptNewFolder(filesPath, 'New folder')}
            aria-label="new folder"
            title="New folder"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" />
            </svg>
          </button>
        </main>
      )}

      {/* The Dock tab drops the bottom bar entirely — tabs, breadcrumbs and the
          ✕ — because the bar is most of what the strip is not. What is left
          reaches the same places: the left-edge pull-tab or Ctrl+←/→ for the
          other tabs (which bring the bar back with them), the hotkey or the
          tray to hide, and the strip's own padding to drag the window. */}
      {!oneRow && navBar}

      {/* Right-click context menu (Files). */}
      {menu && (
        <ul
          className="ctxmenu"
          ref={menuRef}
          style={{ left: menuPos?.left ?? menu.x, top: menuPos?.top ?? menu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          {tab === 'Files' ? (
            <>
                {/* Rename is the one item that stays singular — there is one
                    name field, so it applies to the item clicked. */}
                <li><button onClick={() => startRename(menu.entry)}>Rename<span className="ctxkey">F2</span></button></li>
                <li><button onClick={() => doCut(targetsFor(menu.entry))}>Cut<span className="ctxkey">Ctrl+X</span></button></li>
                {clip && (
                  <li><button onClick={doPaste}>Paste here<span className="ctxkey">Ctrl+V</span></button></li>
                )}
                <li><button onClick={() => doCopyFile(targetsFor(menu.entry))}>Copy<span className="ctxkey">Ctrl+C</span></button></li>
                <li><button onClick={() => doCopyPath(targetsFor(menu.entry))}>Copy full path</button></li>
                <li><button className="danger" onClick={() => { const items = targetsFor(menu.entry); setMenu(null); setConfirmDel(items) }}>Delete<span className="ctxkey">Del</span></button></li>
                <li className="ctxsep" />
                <li><button onClick={() => doProperties(menu.entry)}>Properties<span className="ctxkey">Alt+Enter</span></button></li>
            </>
          ) : (
            <>
              <li><button onClick={() => startRename(menu.entry)}>Rename<span className="ctxkey">F2</span></button></li>
              <li><button onClick={() => doProperties(menu.entry)}>Properties<span className="ctxkey">Alt+Enter</span></button></li>
            </>
          )}
        </ul>
      )}

      {/* Delete confirmation. */}
      {confirmDel && (
        <div className="modal-backdrop" onClick={() => setConfirmDel(null)}>
          {/* Escape cancels, as it does in the other prompts. The keydown
              reaches here from the autofocused button below. Without it the
              dialog would swallow Escape entirely: it outranks hide-on-Escape,
              so nothing at all would happen. */}
          <div
            className="modal"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); setConfirmDel(null) } }}
          >
            <p className="modal-title">Delete {describe(confirmDel)}?</p>
            <p className="modal-body">
              {confirmDel.length === 1 ? 'It will be' : 'They will be'} moved to the Recycle Bin.
            </p>
            <div className="modal-actions">
              <button className="btn" onClick={() => setConfirmDel(null)}>Cancel</button>
              <button className="btn danger" autoFocus onClick={() => doDelete(confirmDel)}>Delete</button>
            </div>
          </div>
        </div>
      )}

      {/* New folder prompt. */}
      {newFolder && (
        <div className="modal-backdrop" onClick={() => setNewFolder(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <p className="modal-title">{newFolder.title}</p>
            <input
              className="modal-input"
              autoFocus
              value={newFolderName}
              placeholder="Name"
              onChange={(e) => setNewFolderName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') { e.preventDefault(); doCreateFolder() }
                else if (e.key === 'Escape') { e.preventDefault(); setNewFolder(null) }
              }}
            />
            <div className="modal-actions">
              <button className="btn" onClick={() => setNewFolder(null)}>Cancel</button>
              <button className="btn primary" onClick={doCreateFolder}>Create</button>
            </div>
          </div>
        </div>
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  )
}

export default App
