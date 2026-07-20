import { useState, useEffect, useCallback, useRef } from 'react'
import { Window, Events } from '@wailsio/runtime'
import { KobaService } from '../bindings/changeme'
import type { Entry } from '../bindings/changeme'

type DropResult = { added: string[]; errors: string[] }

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

type Tab = 'Programs' | 'Files'
const TABS: Tab[] = ['Programs', 'Files']

// Split a path into its non-empty segments, accepting either separator.
function splitSegments(path: string): string[] {
  return path.split(/[\\/]/).filter(Boolean)
}

function App() {
  const [tab, setTab] = useState<Tab>('Programs')

  // Files: Explorer-style navigation.
  const [filesRoot, setFilesRoot] = useState<string>('')
  const [filesPath, setFilesPath] = useState<string>('')

  // Programs: sub-directories act as selectable categories (right-side list).
  const [programsRoot, setProgramsRoot] = useState<string>('')
  const [programCats, setProgramCats] = useState<Entry[]>([]) // sub-directories
  const [selectedCat, setSelectedCat] = useState<string>('')  // selected category path
  const [catsOpen, setCatsOpen] = useState<boolean>(false)    // category panel collapsed by default

  const [entries, setEntries] = useState<Entry[]>([]) // items shown in the main grid
  const [activeIndex, setActiveIndex] = useState<number>(0) // keyboard-focused item
  const [error, setError] = useState<string>('')
  const [dropError, setDropError] = useState<string>('') // drop failures (e.g. duplicates)
  const [loading, setLoading] = useState<boolean>(true)

  const gridRef = useRef<HTMLUListElement | null>(null)

  // Resolve both category roots once.
  useEffect(() => {
    KobaService.CategoryRoot('Files')
      .then((p) => { setFilesRoot(p); setFilesPath(p) })
      .catch((err) => setError(String(err)))
    KobaService.CategoryRoot('Programs')
      .then((p) => { setProgramsRoot(p); setSelectedCat(p) })
      .catch((err) => setError(String(err)))
  }, [])

  // The Programs categories are the sub-directories directly under Programs/.
  const loadProgramCats = useCallback(async () => {
    if (!programsRoot) return
    try {
      const list = await KobaService.ListDir(programsRoot)
      setProgramCats((list ?? []).filter((e) => e.isDir))
    } catch (err) {
      setError(String(err))
    }
  }, [programsRoot])

  useEffect(() => { loadProgramCats() }, [loadProgramCats])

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

  // Files registered via drag & drop are handled in Go; it emits the result so
  // we can refresh the lists and surface any errors (e.g. duplicates).
  useEffect(() => {
    const off = Events.On('koba:dropresult', (ev: { data?: DropResult } & Partial<DropResult>) => {
      const res: DropResult = ev.data ?? { added: ev.added ?? [], errors: ev.errors ?? [] }
      setDropError((res.errors ?? []).join('\n'))
      load()
      loadProgramCats()
    })
    return () => { off() }
  }, [load, loadProgramCats])

  const refresh = () => { load(); loadProgramCats() }

  const selectTab = (t: Tab) => {
    if (t === 'Files') setFilesPath(filesRoot)
    if (t === 'Programs') setSelectedCat(programsRoot)
    setDropError('')
    setTab(t)
  }

  // Double-click / Enter: navigate into a Files sub-directory, otherwise open
  // the item. Launching a Program hides the window to the tray afterwards (get
  // out of the way, launcher-style); opening a File keeps the window up.
  const activate = (entry: Entry) => {
    if (tab === 'Files' && entry.isDir) {
      setFilesPath(entry.path)
      return
    }
    const launching = tab === 'Programs'
    KobaService.Open(entry.path)
      .then(() => { if (launching) Window.Hide() })
      .catch((err) => setError(String(err)))
  }

  // When the list changes, make the first item active and move keyboard focus
  // to the grid so it can be driven entirely from the keyboard.
  useEffect(() => {
    setActiveIndex(0)
    if (entries.length > 0) {
      requestAnimationFrame(() => gridRef.current?.focus())
    }
  }, [entries])

  // Keep the active item scrolled into view as it moves.
  useEffect(() => {
    const el = gridRef.current?.children[activeIndex] as HTMLElement | undefined
    el?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, entries])

  // Keyboard navigation over the grid: arrows move the active item, Enter runs it.
  const onGridKeyDown = (e: React.KeyboardEvent<HTMLUListElement>) => {
    if (entries.length === 0) return
    if (e.key === 'Enter') {
      e.preventDefault()
      activate(entries[activeIndex])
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

  // Programs category list = the root plus its sub-directories.
  const programsRootName = programsRoot ? (splitSegments(programsRoot).pop() ?? 'Programs') : 'Programs'
  const catItems = [
    { name: programsRootName, path: programsRoot },
    ...programCats.map((d) => ({ name: d.name, path: d.path })),
  ]

  const emptyState = () => {
    if (tab === 'Files') {
      return inSubdir
        ? <p>This folder is empty.</p>
        : <p className="hint">Drop files into the <b>Files</b> folder.</p>
    }
    return selectedCat === programsRoot
      ? <p className="hint">Drop shortcuts (.lnk) into the <b>Programs</b> folder.</p>
      : <p>No programs in this category.</p>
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
          {entries.map((entry, i) => (
            <li key={entry.path}>
              <button
                className={`item ${i === activeIndex ? 'is-active' : ''}`}
                tabIndex={-1}
                aria-selected={i === activeIndex}
                onClick={() => { setActiveIndex(i); gridRef.current?.focus() }}
                onDoubleClick={() => activate(entry)}
                title={entry.path}
              >
                <span className="item-icon">
                  {entry.icon
                    ? <img src={entry.icon} alt="" draggable={false} />
                    : <span className="item-icon-fallback">{entry.isDir ? '📁' : '📄'}</span>}
                </span>
                <span className="item-name">{entry.name}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  )

  return (
    <div
      className="app"
      data-file-drop-target
      data-koba-tab={tab}
      data-koba-files-dir={filesPath}
    >
      <nav className="tabs" role="tablist">
        {TABS.map((t) => (
          <button
            key={t}
            role="tab"
            aria-selected={tab === t}
            className={`tab ${tab === t ? 'is-active' : ''}`}
            onClick={() => selectTab(t)}
          >
            {t}
          </button>
        ))}
        <div className="nav-spacer" />
        {tab === 'Programs' && (
          <button
            className={`winbtn cats-toggle ${catsOpen ? 'is-active' : ''}`}
            onClick={() => setCatsOpen((v) => !v)}
            aria-label="toggle categories"
            aria-pressed={catsOpen}
            title={catsOpen ? 'Hide categories' : 'Show categories'}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <line x1="8" y1="6" x2="21" y2="6" /><line x1="8" y1="12" x2="21" y2="12" /><line x1="8" y1="18" x2="21" y2="18" />
              <line x1="3" y1="6" x2="3.01" y2="6" /><line x1="3" y1="12" x2="3.01" y2="12" /><line x1="3" y1="18" x2="3.01" y2="18" />
            </svg>
          </button>
        )}
        <button className="winbtn refresh" onClick={refresh} aria-label="refresh" title="Refresh">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <polyline points="23 4 23 10 17 10" /><polyline points="1 20 1 14 7 14" />
            <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
          </svg>
        </button>
        <button className="winbtn hidebtn" onClick={() => Window.Hide()} aria-label="hide" title="Hide to tray">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <line x1="6" y1="6" x2="18" y2="18" /><line x1="6" y1="18" x2="18" y2="6" />
          </svg>
        </button>
      </nav>

      {dropError && (
        <div className="drop-error" role="alert">
          {dropError}
          <button className="drop-error-close" onClick={() => setDropError('')} aria-label="dismiss">✕</button>
        </div>
      )}

      {inSubdir && (
        <div className="crumbs">
          {crumbs.map((c, i) => (
            <span key={c.path} className="crumb-wrap">
              {i > 0 && <span className="crumb-sep">›</span>}
              <button
                className="crumb"
                onClick={() => setFilesPath(c.path)}
                disabled={i === crumbs.length - 1}
              >
                {c.name}
              </button>
            </span>
          ))}
        </div>
      )}

      {tab === 'Programs' ? (
        <main className="content programs-layout">
          <div className="grid-wrap">{gridRegion}</div>
          {catsOpen && (
            <aside className="catlist">
              <div className="catlist-title">
                <span>Categories</span>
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
                  className={`cat ${selectedCat === c.path ? 'is-active' : ''}`}
                  onClick={() => setSelectedCat(c.path)}
                  title={c.name}
                >
                  {c.name}
                </button>
              ))}
            </aside>
          )}
        </main>
      ) : (
        <main className="content">{gridRegion}</main>
      )}
    </div>
  )
}

export default App
