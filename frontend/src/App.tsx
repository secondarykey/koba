import { useState, useEffect, useCallback, useRef } from 'react'
import { Window, Events } from '@wailsio/runtime'
import { KobaService } from '../bindings/koba'
import type { Entry } from '../bindings/koba'

type DropResult = { added?: string[]; errors?: string[]; ranApp?: string }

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

type Tab = 'Apps' | 'Files'
const TABS: Tab[] = ['Apps', 'Files']

// Window transition durations; must match the window-in/window-out keyframes in
// style.css. The exit stays well under the backend's own hide fallback (500ms).
const WINDOW_IN_MS = 220
const WINDOW_OUT_MS = 160

type CatItem = { name: string; path: string }
type Menu = { x: number; y: number; entry: Entry }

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

  const [entries, setEntries] = useState<Entry[]>([]) // items shown in the main grid
  const [activeIndex, setActiveIndex] = useState<number>(0) // keyboard-focused item
  const [error, setError] = useState<string>('')
  const [dropError, setDropError] = useState<string>('') // drop failures (e.g. duplicates)
  const [loading, setLoading] = useState<boolean>(true)

  // Explorer-style interactions (Files).
  const [menu, setMenu] = useState<Menu | null>(null)          // right-click context menu
  const [renamePath, setRenamePath] = useState<string>('')     // item being renamed (inline)
  const [renameValue, setRenameValue] = useState<string>('')
  const [confirmDel, setConfirmDel] = useState<Entry | null>(null) // delete confirmation target
  // New-folder prompt. The same dialog creates a Files folder and an Apps
  // category — both are just a directory — so it carries its target and label.
  const [newFolder, setNewFolder] = useState<{ parent: string; title: string } | null>(null)
  const [newFolderName, setNewFolderName] = useState<string>('')
  const [dragPath, setDragPath] = useState<string>('')         // internal drag source (move)
  const [cutPath, setCutPath] = useState<string>('')           // item cut with Ctrl+X, pending paste
  const [dropFolder, setDropFolder] = useState<string>('')     // folder highlighted as drop target
  const [toast, setToast] = useState<string>('')               // transient status (e.g. "Copied")
  const [launching, setLaunching] = useState<string>('')       // path of the item playing the launch effect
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


  // The Apps categories are the sub-directories directly under Apps/.
  const loadAppCats = useCallback(async () => {
    if (!appsRoot) return
    try {
      const list = await KobaService.ListDir(appsRoot)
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
        setEntries((await KobaService.ListDir(filesPath)) ?? [])
      } catch (err) {
        setError(String(err)); setEntries([])
      } finally { setLoading(false) }
    } else {
      if (!selectedCat) return
      setLoading(true)
      try {
        // In a category, show only the shortcuts; sub-directories are categories.
        const list = (await KobaService.ListDir(selectedCat)) ?? []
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
      reload()
    })
    return () => { off() }
  }, [reload])

  // Lets the stable window-level listeners below reload without re-subscribing.
  const reloadRef = useRef(reload)
  reloadRef.current = reload

  // Grid icon size. The tier drives the tile layout through CSS variables
  // (style.css keys off data-icon-size) and the backend extracts artwork to
  // match, so changing it has to re-list as well as re-style.
  useEffect(() => {
    const apply = (size: string) => { document.documentElement.dataset.iconSize = size }
    KobaService.IconSize().then(apply).catch(() => {})
    const off = Events.On('koba:iconsizechanged', (ev: { data?: string }) => {
      if (typeof ev.data === 'string' && ev.data) apply(ev.data)
      reloadRef.current()
    })
    return () => { off() }
  }, [])

  const selectTab = (t: Tab) => {
    if (t === 'Files') setFilesPath(filesRoot)
    if (t === 'Apps') setSelectedCat(appsRoot)
    setDropError('')
    setTab(t)
    // Switching tab reloads through the effect, but re-clicking the tab you are
    // already on changes no state — reload explicitly so a tab click always
    // refreshes the list. Together with the reload on show, this replaces a
    // manual refresh button.
    if (t === tab) reload()
  }

  // How long the launch animation plays before the window hides. Long enough to
  // read as "it fired", short enough not to feel like lag.
  const LAUNCH_MS = 380

  // launchAndHide plays the launch effect on an item, then hides to the tray.
  // run performs the actual launch; the effect starts immediately so the
  // feedback is instant even if the shell takes a moment.
  const launchAndHide = (path: string, run: () => Promise<void>) => {
    if (launching) return // one launch at a time
    setLaunching(path)
    const started = Date.now()
    run()
      .then(() => {
        // Let the animation finish (minus however long the launch itself took).
        const rest = Math.max(0, LAUNCH_MS - (Date.now() - started))
        window.setTimeout(() => {
          Window.Hide()
          setLaunching('')
          setWinAnim('hidden') // stay transparent until shown again
        }, rest)
      })
      .catch((err) => { setLaunching(''); setError(String(err)) })
  }

  // Double-click / Enter: navigate into a Files sub-directory, otherwise open
  // the item. Launching an app hides the window to the tray afterwards (get
  // out of the way, launcher-style); opening a File keeps the window up.
  const activate = (entry: Entry) => {
    if (tab === 'Files' && entry.isDir) {
      setFilesPath(entry.path)
      return
    }
    if (tab === 'Apps') {
      launchAndHide(entry.path, () => KobaService.Open(entry.path))
      return
    }
    KobaService.Open(entry.path).catch((err) => setError(String(err)))
  }

  // When the list changes, make the first item active and move keyboard focus
  // to the grid so it can be driven entirely from the keyboard.
  useEffect(() => {
    setActiveIndex(0)
    if (entries.length > 0 && !renamePath) {
      requestAnimationFrame(() => {
        // preventScroll: when the grid is taller than its container, focusing
        // it scrolls the container to fit the grid in, which lands just past
        // the top padding rather than at the very top.
        gridRef.current?.focus({ preventScroll: true })
        gridRef.current?.parentElement?.scrollTo({ top: 0 })
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entries])

  // Keep the active item scrolled into view as it moves.
  useEffect(() => {
    const el = gridRef.current?.children[activeIndex] as HTMLElement | undefined
    el?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, entries])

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

  const doCopyFile = (entry: Entry) => {
    setMenu(null)
    KobaService.CopyToClipboard(entry.path)
      .then(() => showToast('Copied file'))
      .catch((err) => setError(String(err)))
  }

  // The Windows file-properties sheet, as Explorer's context menu offers.
  const doProperties = (entry: Entry) => {
    setMenu(null)
    KobaService.Properties(entry.path).catch((err) => setError(String(err)))
  }

  const doCopyPath = (entry: Entry) => {
    setMenu(null)
    KobaService.CopyText(entry.path)
      .then(() => showToast('Copied path'))
      .catch((err) => setError(String(err)))
  }

  const doDelete = (entry: Entry) => {
    KobaService.Delete(entry.path)
      .then(() => { setConfirmDel(null); reload() })
      .catch((err) => { setConfirmDel(null); setError(String(err)) })
  }

  const doCreateFolder = () => {
    const target = newFolder
    const name = newFolderName.trim()
    setNewFolder(null)
    if (!target || !name) return
    KobaService.CreateFolder(target.parent, name)
      .then(reload)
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
  const doCut = (entry: Entry) => {
    setMenu(null)
    setCutPath(entry.path)
    showToast('Cut ' + entry.name)
  }

  const doPaste = () => {
    setMenu(null)
    if (!cutPath) return
    const src = cutPath
    setCutPath('')
    doMove(src, filesPath)
  }

  const doMove = (src: string, destDir: string) => {
    setDragPath(''); setDropFolder('')
    // Dropping something back where it already lives is a no-op, not an error.
    const parent = src.replace(/[\\/][^\\/]+$/, '')
    if (parent.toLowerCase() === destDir.toLowerCase()) return
    KobaService.Move(src, destDir)
      .then(reload)
      .catch((err) => setError(String(err)))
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
    if (tab === 'Files' && e.key === 'Delete') {
      e.preventDefault()
      setConfirmDel(active)
      return
    }
    // Ctrl+X cuts for a later paste elsewhere (Files); Escape clears it.
    if (tab === 'Files' && e.ctrlKey && (e.key === 'x' || e.key === 'X')) {
      e.preventDefault()
      doCut(active)
      return
    }
    if (e.key === 'Escape' && cutPath) {
      e.preventDefault()
      setCutPath('')
      return
    }

    // Ctrl+arrows are window-level shortcuts (switch tab / category), so the
    // grid must not also move the active item.
    if (e.ctrlKey || e.altKey || e.metaKey) return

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
    if (next >= 0 && next < entries.length) setActiveIndex(next)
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

  // Window-level keyboard shortcuts: Ctrl+Left/Right switch tab, and (on
  // Apps) Ctrl+Up/Down cycle categories, opening the panel. A ref keeps the
  // listener free of stale state.
  const navRef = useRef({ tab, catItems, selectedCat, selectTab })
  navRef.current = { tab, catItems, selectedCat, selectTab }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const st = navRef.current
      if (!e.ctrlKey) return

      // Ctrl+Left / Ctrl+Right: move between the Apps and Files tabs.
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault()
        const delta = e.key === 'ArrowRight' ? 1 : -1
        const next = TABS[(TABS.indexOf(st.tab) + delta + TABS.length) % TABS.length]
        if (next !== st.tab) st.selectTab(next)
        return
      }

      // Ctrl+Up / Ctrl+Down: cycle the Apps categories.
      if (st.tab !== 'Apps') return
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
      if (st.catItems.length === 0) return
      e.preventDefault()
      const idx = Math.max(0, st.catItems.findIndex((c) => c.path === st.selectedCat))
      const delta = e.key === 'ArrowDown' ? 1 : -1
      const next = st.catItems[(idx + delta + st.catItems.length) % st.catItems.length]
      setCatsOpen(true)
      setSelectedCat(next.path)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Ctrl+V, scoped to the tab it happens on: on Apps it runs the active
  // app with the clipboard text as its first argument (e.g. "copy full
  // path" in Files, then paste onto an editor shortcut); on Files it completes
  // a cut. Ignored while a rename/modal has focus, so those keep normal paste.
  const pasteRef = useRef({ tab, entries, activeIndex, busy: false, launch: launchAndHide, hasCut: false, paste: () => {} })
  pasteRef.current = {
    tab,
    entries,
    activeIndex,
    busy: Boolean(renamePath) || Boolean(confirmDel) || Boolean(newFolder),
    launch: launchAndHide,
    hasCut: Boolean(cutPath),
    paste: doPaste,
  }
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const st = pasteRef.current
      if (st.busy) return
      if (st.tab === 'Files') {
        if (!st.hasCut) return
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
    // The launcher is hidden most of the time, so files may have changed behind
    // its back; refresh every time it comes up.
    reloadRef.current()
  }, [])

  // Read the live value inside the stable listeners below.
  const winAnimRef = useRef(winAnim)
  winAnimRef.current = winAnim

  useEffect(() => {
    const offShown = Events.On('koba:shown', reveal)
    const offHide = Events.On('koba:hiderequest', () => hideWithEffect())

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
      offShown(); offHide()
      window.removeEventListener('focus', revealIfHidden)
      window.removeEventListener('keydown', revealIfHidden)
      window.removeEventListener('mousemove', revealIfHidden)
    }
  }, [hideWithEffect, reveal])

  // Close the context menu on any outside click, scroll, or Escape.
  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(null)
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu(null) }
    window.addEventListener('click', close)
    window.addEventListener('scroll', close, true)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('keydown', onKey)
    }
  }, [menu])

  const openItemMenu = (e: React.MouseEvent, entry: Entry, index: number) => {
    e.preventDefault()
    e.stopPropagation()
    setActiveIndex(index)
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
        <ul className="grid" tabIndex={0} ref={gridRef} onKeyDown={onGridKeyDown} aria-label="items">
          {entries.map((entry, i) => {
            const isApp = tab === 'Apps' && !entry.isDir
            const isFolder = tab === 'Files' && entry.isDir
            const renaming = renamePath === entry.path
            return (
              <li key={entry.path}>
                <button
                  className={`item ${i === activeIndex ? 'is-active' : ''} ${dropFolder === entry.path ? 'is-drop' : ''} ${launching === entry.path ? 'is-launching' : ''} ${cutPath === entry.path ? 'is-cut' : ''}`}
                  tabIndex={-1}
                  aria-selected={i === activeIndex}
                  onClick={() => { setActiveIndex(i); gridRef.current?.focus() }}
                  onDoubleClick={() => { if (!renaming) activate(entry) }}
                  onContextMenu={(e) => openItemMenu(e, entry, i)}
                  title={entry.path}
                  // Internal drag to move: onto a folder in Files, onto a
                  // category in Apps.
                  draggable={!renaming}
                  onDragStart={(e) => {
                    setDragPath(entry.path)
                    e.dataTransfer.setData('text/plain', entry.path)
                    e.dataTransfer.effectAllowed = 'move'
                  }}
                  onDragEnd={() => { setDragPath(''); setDropFolder('') }}
                  onDragOver={(e) => {
                    if (isFolder && dragPath && dragPath !== entry.path) {
                      e.preventDefault()
                      e.dataTransfer.dropEffect = 'move'
                      setDropFolder(entry.path)
                    }
                  }}
                  onDragLeave={() => { if (dropFolder === entry.path) setDropFolder('') }}
                  onDrop={(e) => {
                    if (isFolder && dragPath && dragPath !== entry.path) {
                      e.preventDefault()
                      doMove(dragPath, entry.path)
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
        {TABS.map((t) => (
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
                    if (dragPath && i < crumbs.length - 1) {
                      e.preventDefault()
                      e.dataTransfer.dropEffect = 'move'
                      setDropFolder(c.path)
                    }
                  }}
                  onDragLeave={() => { if (dropFolder === c.path) setDropFolder('') }}
                  onDrop={(e) => {
                    if (dragPath && i < crumbs.length - 1) {
                      e.preventDefault()
                      doMove(dragPath, c.path)
                    }
                  }}
                >
                  {i === 0 ? '›' : c.name}
                </button>
              </span>
            ))}
          </div>
        )}
        <div className="nav-spacer" />
        <button className="winbtn hidebtn" onClick={hideWithEffect} aria-label="hide" title="Hide to tray">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <line x1="6" y1="6" x2="18" y2="18" /><line x1="6" y1="18" x2="18" y2="6" />
          </svg>
        </button>
    </nav>
  )

  return (
    <div
      className={`app ${launching ? 'is-launching' : ''} ${winAnim ? 'win-' + winAnim : ''}`}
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

      {tab === 'Apps' ? (
        <main className="content apps-layout">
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
          {/* Pull-tab on the right edge, vertically centred: the way in and out
              of the category panel. It rides along as the panel slides open. */}
          <button
            className={`cat-handle ${catsOpen ? 'is-open' : ''}`}
            onClick={() => setCatsOpen((v) => !v)}
            aria-label={catsOpen ? 'Hide categories' : 'Show categories'}
            aria-expanded={catsOpen}
            title={catsOpen ? 'Hide categories' : 'Show categories  (Ctrl+↑ / ↓)'}
            // Dragging a shortcut onto the closed tab opens the panel, so it
            // can be dropped on a category without breaking off the drag.
            onDragOver={(e) => { if (dragPath) { e.preventDefault(); setCatsOpen(true) } }}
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
                  onClick={() => setCatsOpen(false)}
                  aria-label="collapse categories"
                  title="Collapse"
                >
                  ✕
                </button>
              </div>
              {catItems.map((c) => (
                <button
                  key={c.path}
                  className={`cat ${selectedCat === c.path ? 'is-active' : ''} ${dropFolder === c.path ? 'is-drop' : ''}`}
                  onClick={() => setSelectedCat(c.path)}
                  title={c.name}
                  // Dropping a shortcut on a category moves it there.
                  onDragOver={(e) => {
                    if (!dragPath) return
                    e.preventDefault()
                    e.dataTransfer.dropEffect = 'move'
                    setDropFolder(c.path)
                  }}
                  onDragLeave={() => { if (dropFolder === c.path) setDropFolder('') }}
                  onDrop={(e) => {
                    if (!dragPath) return
                    e.preventDefault()
                    doMove(dragPath, c.path)
                  }}
                >
                  {c.name}
                </button>
              ))}
              <p className="catlist-hint">Ctrl+↑ / ↓ to switch</p>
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

      {navBar}

      {/* Right-click context menu (Files). */}
      {menu && (
        <ul className="ctxmenu" style={{ left: menu.x, top: menu.y }} onClick={(e) => e.stopPropagation()}>
          {tab === 'Files' ? (
            <>
                <li><button onClick={() => startRename(menu.entry)}>Rename<span className="ctxkey">F2</span></button></li>
                <li><button onClick={() => doCut(menu.entry)}>Cut<span className="ctxkey">Ctrl+X</span></button></li>
                {cutPath && (
                  <li><button onClick={doPaste}>Paste here<span className="ctxkey">Ctrl+V</span></button></li>
                )}
                <li><button onClick={() => doCopyFile(menu.entry)}>Copy</button></li>
                <li><button onClick={() => doCopyPath(menu.entry)}>Copy full path</button></li>
                <li><button className="danger" onClick={() => { const en = menu.entry; setMenu(null); setConfirmDel(en) }}>Delete<span className="ctxkey">Del</span></button></li>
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
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <p className="modal-title">Delete “{confirmDel.name}”?</p>
            <p className="modal-body">It will be moved to the Recycle Bin.</p>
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
