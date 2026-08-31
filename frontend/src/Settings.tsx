import { useState, useEffect, useCallback } from 'react'
import { Window } from '@wailsio/runtime'
import { KobaService, type StartupState } from '../bindings/koba'

type Status = { kind: 'idle' | 'saved' | 'error'; text: string }

// Must match the tiers in config.go and the data-icon-size rules in style.css.
const ICON_SIZES = [
  { value: 'small', label: 'Small', px: 32 },
  { value: 'medium', label: 'Medium', px: 48 },
  { value: 'large', label: 'Large', px: 72 },
]

// Must match the activation modes in config.go.
const ACTIVATIONS = [
  { value: 'double', label: 'Double click' },
  { value: 'single', label: 'Single click' },
]

// Must match the sort orders in config.go.
const SORT_ORDERS = [
  { value: 'name', label: 'Name' },
  { value: 'modified', label: 'Date modified' },
]

// The surfaces that sort independently — the Surface* constants in config.go.
// Dock is offered only while the Dock tab is, since a tab that is not there has
// no order worth setting.
type Surface = 'dock' | 'apps' | 'files'
const SURFACES: { value: Surface; label: string }[] = [
  { value: 'dock', label: 'Dock' },
  { value: 'apps', label: 'Apps' },
  { value: 'files', label: 'Files' },
]

// What the pickers show until the backend answers. Only ever on screen for the
// moment before the real orders arrive.
const SORT_DEFAULTS: Record<Surface, string> = { dock: 'name', apps: 'name', files: 'name' }

// The panes, split by what a setting is *about* rather than by what it happens
// to be stored next to. Display is the items — how they are drawn, ordered and
// opened; Window is the frame around them — how it sits on screen, which tabs it
// carries and what size it comes back at. The two were one pane until it grew
// long enough that finding anything in it meant reading all of it. Startup is
// neither: it is about koba as a program rather than about anything it shows,
// and it is the one setting that lives outside the config file entirely.
type Pane = 'display' | 'window' | 'hotkey' | 'directory' | 'startup'
const PANES: { value: Pane; label: string }[] = [
  { value: 'display', label: 'Display' },
  { value: 'window', label: 'Window' },
  { value: 'hotkey', label: 'Hotkey' },
  { value: 'directory', label: 'Directory' },
  { value: 'startup', label: 'Startup' },
]

// The non-character keys a hotkey may end on, keyed by KeyboardEvent.code and
// spelled the way normalizeHotkey in config.go writes them. Escape is missing on
// purpose: while recording it cancels, which is what Escape means everywhere
// else and is worth more than being able to bind it.
const NAMED_KEYS: Record<string, string> = {
  Space: 'Space',
  Enter: 'Enter',
  NumpadEnter: 'Enter',
  Tab: 'Tab',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Home: 'Home',
  End: 'End',
  PageUp: 'Page Up',
  PageDown: 'Page Down',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
}

// hotkeyFromEvent turns a keypress into koba's accelerator spelling, or null
// while only modifiers are held (so the field can wait for the real key).
//
// It reads event.code, not event.key: the key a modifier combination *produces*
// is not the key that was pressed — Alt+K reports a dead key or a symbol
// depending on the layout — whereas the code names the physical key, which is
// what the OS binds a global shortcut to.
function hotkeyFromEvent(e: React.KeyboardEvent): string | null {
  const mods: string[] = []
  if (e.ctrlKey) mods.push('Ctrl')
  if (e.altKey) mods.push('Alt')
  if (e.shiftKey) mods.push('Shift')

  const { code } = e
  let key = NAMED_KEYS[code] ?? ''
  if (!key && /^Key[A-Z]$/.test(code)) key = code.slice(3)
  if (!key && /^(Digit|Numpad)[0-9]$/.test(code)) key = code.slice(-1)
  if (!key && /^F([1-9]|1[0-9]|2[0-4])$/.test(code)) key = code
  if (!key) return null

  return [...mods, key].join('+')
}

// A labelled on/off switch. Used for the settings that are simply on or off,
// where a two-button picker would be more chrome than the choice deserves.
function Toggle({ id, checked, onChange, children }: {
  id: string
  checked: boolean
  onChange: (on: boolean) => void
  children: React.ReactNode
}) {
  return (
    <label className="toggle" htmlFor={id}>
      <input
        id={id}
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span>{children}</span>
    </label>
  )
}

// Settings is the tray's "Settings..." window. It shares the launcher's bundle
// and is selected by the ?window=settings query (see main.tsx).
export default function Settings() {
  const [pane, setPane] = useState<Pane>('display')

  // Every setting is kept as a draft beside the value the backend is actually
  // using, so Save can stay disabled until something really differs — and so
  // switching panes never applies anything by itself.
  const [draft, setDraft] = useState('')
  const [saved, setSaved] = useState('')
  const [fallback, setFallback] = useState('')
  const [dockTab, setDockTab] = useState(false)
  const [savedDockTab, setSavedDockTab] = useState(false)
  const [hideOnBlur, setHideOnBlur] = useState(false)
  const [savedHideOnBlur, setSavedHideOnBlur] = useState(false)
  const [separateSizes, setSeparateSizes] = useState(false)
  const [savedSeparateSizes, setSavedSeparateSizes] = useState(false)
  const [activation, setActivation] = useState('')
  const [savedActivation, setSavedActivation] = useState('')
  // One order per surface, kept in a record so the three rows are one loop
  // rather than three copies of the same pair of buttons.
  const [sort, setSort] = useState<Record<Surface, string>>(SORT_DEFAULTS)
  const [savedSort, setSavedSort] = useState<Record<Surface, string>>(SORT_DEFAULTS)
  const [dirsFirst, setDirsFirst] = useState(true)
  const [savedDirsFirst, setSavedDirsFirst] = useState(true)
  const [recentFirst, setRecentFirst] = useState(false)
  const [savedRecentFirst, setSavedRecentFirst] = useState(false)
  const [iconSize, setIconSize] = useState('')
  const [savedIconSize, setSavedIconSize] = useState('')
  const [resolution, setResolution] = useState(0)
  const [savedResolution, setSavedResolution] = useState(0)
  const [resolutions, setResolutions] = useState<number[]>([])
  const [prefetch, setPrefetch] = useState(true)
  const [savedPrefetch, setSavedPrefetch] = useState(true)
  const [onTop, setOnTop] = useState(true)
  const [savedOnTop, setSavedOnTop] = useState(true)
  const [transparent, setTransparent] = useState(true)
  const [savedTransparent, setSavedTransparent] = useState(true)
  // Start-at-sign-in is the one setting whose value does not live in koba's
  // config: it *is* a registry entry, so the backend reads it back rather than
  // remembering it, and what comes back carries the registered path and whether
  // Task Manager has switched it off. `savedStartup` is still the draft's
  // counterpart, just filled from that reading instead of from a stored value.
  const [startup, setStartup] = useState(false)
  const [savedStartup, setSavedStartup] = useState(false)
  const [startupPath, setStartupPath] = useState('')
  const [startupBlocked, setStartupBlocked] = useState(false)
  const [startupSupported, setStartupSupported] = useState(false)
  const [hotkey, setHotkey] = useState('')
  const [savedHotkey, setSavedHotkey] = useState('')
  const [defaultHotkey, setDefaultHotkey] = useState('')
  const [recording, setRecording] = useState(false)
  const [status, setStatus] = useState<Status>({ kind: 'idle', text: '' })
  const [busy, setBusy] = useState(false)

  // Every reading of the startup registration lands the same way, whether it
  // came from the initial load or from Save: the backend is the only thing that
  // knows what the registry now says, so the draft is set from it too rather
  // than left holding what was asked for.
  const applyStartup = useCallback((s: StartupState) => {
    setStartupSupported(s.supported)
    setStartupPath(s.path)
    setStartupBlocked(s.blocked)
    setStartup(s.enabled)
    setSavedStartup(s.enabled)
  }, [])

  useEffect(() => {
    KobaService.Root().then((r) => { setDraft(r); setSaved(r) })
    KobaService.DefaultRoot().then(setFallback).catch(() => {})
    KobaService.DockTab().then((v) => { setDockTab(v); setSavedDockTab(v) })
    KobaService.HideOnBlur().then((v) => { setHideOnBlur(v); setSavedHideOnBlur(v) })
    KobaService.SeparateSizes().then((v) => { setSeparateSizes(v); setSavedSeparateSizes(v) })
    KobaService.Activation().then((a) => { setActivation(a); setSavedActivation(a) })
    Promise.all(SURFACES.map((s) => KobaService.SortOrder(s.value)))
      .then((orders) => {
        const next = { ...SORT_DEFAULTS }
        SURFACES.forEach((s, i) => { next[s.value] = orders[i] })
        setSort(next)
        setSavedSort(next)
      })
      .catch(() => {})
    KobaService.FilesDirsFirst().then((v) => { setDirsFirst(v); setSavedDirsFirst(v) })
    KobaService.DockRecentFirst().then((v) => { setRecentFirst(v); setSavedRecentFirst(v) })
    KobaService.IconSize().then((s) => { setIconSize(s); setSavedIconSize(s) })
    KobaService.IconResolution().then((r) => { setResolution(r); setSavedResolution(r) })
    KobaService.IconResolutions().then((r) => setResolutions(r ?? []))
    KobaService.PrefetchIcons().then((v) => { setPrefetch(v); setSavedPrefetch(v) })
    KobaService.AlwaysOnTop().then((v) => { setOnTop(v); setSavedOnTop(v) })
    KobaService.Transparent().then((v) => { setTransparent(v); setSavedTransparent(v) })
    KobaService.Hotkey().then((h) => { setHotkey(h); setSavedHotkey(h) })
    KobaService.DefaultHotkey().then(setDefaultHotkey).catch(() => {})
    // A failure here leaves startupSupported false, so the pane says koba
    // cannot register itself rather than offering a switch that would error.
    KobaService.Startup().then(applyStartup).catch(() => {})
  }, [applyStartup])

  const touch = () => setStatus({ kind: 'idle', text: '' })

  // The two icon settings are independent, but picking a grid size pre-selects
  // the extraction size that suits it — a starting point the user can move.
  const chooseIconSize = useCallback(async (size: string) => {
    setIconSize(size)
    touch()
    try {
      setResolution(await KobaService.RecommendedIconResolution(size))
    } catch { /* leave the current resolution alone */ }
  }, [])

  // A global hotkey fires while the user is typing in another application, so
  // it has to be held with Ctrl or Alt — Shift alone would take that key away
  // from every other program. The backend enforces the same rule; checking it
  // here too is what lets the field say so the moment it is recorded.
  const hotkeyMods = hotkey.split('+').slice(0, -1)
  const hotkeyValid = hotkeyMods.includes('Ctrl') || hotkeyMods.includes('Alt')
  const hotkeyDirty = hotkeyValid && hotkey !== savedHotkey

  // Gated on `supported` as well as on the value, so a platform that cannot
  // register koba at all — or a backend that failed to read the registry —
  // can never arm Save with a write that is going to be refused. Declared up
  // here beside the hotkey's because save() closes over it.
  const startupDirty = startupSupported && startup !== savedStartup

  // Recording: the field takes the next combination pressed. Modifier-only
  // presses are ignored so the combination can be built up, and Escape leaves
  // recording without changing anything.
  const record = useCallback((e: React.KeyboardEvent) => {
    e.preventDefault()
    if (e.code === 'Escape') {
      setRecording(false)
      return
    }
    const combo = hotkeyFromEvent(e)
    if (!combo) return
    setHotkey(combo)
    setRecording(false)
    touch()
  }, [])

  const browse = useCallback(async () => {
    try {
      const picked = await KobaService.PickRoot()
      if (picked) {
        setDraft(picked)
        touch()
      }
    } catch (e) {
      setStatus({ kind: 'error', text: String(e) })
    }
  }, [])

  // One Save applies the whole window, both panes included: a Save button that
  // only committed the pane you happen to be looking at would quietly drop the
  // edits on the other one.
  const save = useCallback(async () => {
    setBusy(true)
    try {
      if (dockTab !== savedDockTab) {
        await KobaService.SetDockTab(dockTab)
        setSavedDockTab(dockTab)
      }
      if (activation !== savedActivation) {
        const applied = await KobaService.SetActivation(activation)
        setActivation(applied)
        setSavedActivation(applied)
      }
      if (hideOnBlur !== savedHideOnBlur) {
        await KobaService.SetHideOnBlur(hideOnBlur)
        setSavedHideOnBlur(hideOnBlur)
      }
      if (separateSizes !== savedSeparateSizes) {
        await KobaService.SetSeparateSizes(separateSizes)
        setSavedSeparateSizes(separateSizes)
      }
      for (const s of SURFACES) {
        if (sort[s.value] === savedSort[s.value]) continue
        const applied = await KobaService.SetSortOrder(s.value, sort[s.value])
        setSort((cur) => ({ ...cur, [s.value]: applied }))
        setSavedSort((cur) => ({ ...cur, [s.value]: applied }))
      }
      if (dirsFirst !== savedDirsFirst) {
        await KobaService.SetFilesDirsFirst(dirsFirst)
        setSavedDirsFirst(dirsFirst)
      }
      if (recentFirst !== savedRecentFirst) {
        await KobaService.SetDockRecentFirst(recentFirst)
        setSavedRecentFirst(recentFirst)
      }
      if (iconSize !== savedIconSize) {
        const applied = await KobaService.SetIconSize(iconSize)
        setIconSize(applied)
        setSavedIconSize(applied)
      }
      if (resolution !== savedResolution) {
        const applied = await KobaService.SetIconResolution(resolution)
        setResolution(applied)
        setSavedResolution(applied)
      }
      if (prefetch !== savedPrefetch) {
        await KobaService.SetPrefetchIcons(prefetch)
        setSavedPrefetch(prefetch)
      }
      if (onTop !== savedOnTop) {
        await KobaService.SetAlwaysOnTop(onTop)
        setSavedOnTop(onTop)
      }
      if (transparent !== savedTransparent) {
        await KobaService.SetTransparent(transparent)
        setSavedTransparent(transparent)
      }
      if (draft !== saved) {
        const applied = await KobaService.SetRoot(draft)
        setDraft(applied)
        setSaved(applied)
      }
      if (startupDirty) {
        applyStartup(await KobaService.SetStartOnLogin(startup))
      }
      // Last, because it is the one setting the OS can refuse (another app may
      // already own the combination): everything else is committed by then, and
      // the pane stays dirty with the rejected combination still on screen so
      // it can be changed and saved again.
      if (hotkeyDirty) {
        const applied = await KobaService.SetHotkey(hotkey)
        setHotkey(applied)
        setSavedHotkey(applied)
      }
      setStatus({ kind: 'saved', text: 'Saved.' })
    } catch (e) {
      setStatus({ kind: 'error', text: String(e) })
    } finally {
      setBusy(false)
    }
  }, [draft, saved, dockTab, savedDockTab, hideOnBlur, savedHideOnBlur,
      separateSizes, savedSeparateSizes,
      activation, savedActivation,
      sort, savedSort, dirsFirst, savedDirsFirst, recentFirst, savedRecentFirst,
      iconSize, savedIconSize,
      resolution, savedResolution, prefetch, savedPrefetch,
      onTop, savedOnTop, transparent, savedTransparent, hotkey, hotkeyDirty,
      startup, startupDirty, applyStartup])

  const displayDirty =
    iconSize !== savedIconSize ||
    resolution !== savedResolution ||
    prefetch !== savedPrefetch ||
    SURFACES.some((s) => sort[s.value] !== savedSort[s.value]) ||
    dirsFirst !== savedDirsFirst ||
    recentFirst !== savedRecentFirst ||
    activation !== savedActivation
  const windowDirty =
    onTop !== savedOnTop ||
    transparent !== savedTransparent ||
    dockTab !== savedDockTab ||
    hideOnBlur !== savedHideOnBlur ||
    separateSizes !== savedSeparateSizes
  const directoryDirty = draft.trim() !== '' && draft !== saved
  const paneDirty: Record<Pane, boolean> = {
    display: displayDirty,
    window: windowDirty,
    hotkey: hotkeyDirty,
    directory: directoryDirty,
    startup: startupDirty,
  }
  const dirty = displayDirty || windowDirty || hotkeyDirty || directoryDirty || startupDirty

  return (
    <div className="settings">
      <div className="settings-tabs" role="tablist">
        {PANES.map((p) => (
          <button
            key={p.value}
            role="tab"
            type="button"
            aria-selected={pane === p.value}
            className={`settings-tab${pane === p.value ? ' is-active' : ''}`}
            onClick={() => setPane(p.value)}
          >
            {p.label}
            {/* A dot on the pane you are not looking at, so unsaved edits over
                there are not invisible. */}
            {p.value !== pane && paneDirty[p.value] && (
              <span className="tab-dot" aria-label="unsaved changes" />
            )}
          </button>
        ))}
      </div>

      <div className="settings-body">
        {pane === 'display' && (
          <>
            <section className="setting">
              <label>Icon size</label>
              <p className="setting-help">How large each item is drawn in the grid.</p>
              <div className="size-picker">
                {ICON_SIZES.map((s) => (
                  <button
                    key={s.value}
                    type="button"
                    className={`size-option${iconSize === s.value ? ' is-selected' : ''}`}
                    aria-pressed={iconSize === s.value}
                    onClick={() => chooseIconSize(s.value)}
                  >
                    {/* A square the size of the real icon, so the choice is not blind. */}
                    <span className="size-swatch" style={{ width: s.px / 2, height: s.px / 2 }} />
                    <span>{s.label}</span>
                  </button>
                ))}
              </div>
            </section>

            <section className="setting">
              <label>Icon resolution</label>
              <p className="setting-help">
                The size icons are read from Windows at. These four are the sizes Windows
                actually stores artwork at, so they are the whole choice.
              </p>
              <div className="size-picker">
                {resolutions.map((px) => (
                  <button
                    key={px}
                    type="button"
                    className={`size-option res-option${resolution === px ? ' is-selected' : ''}`}
                    aria-pressed={resolution === px}
                    onClick={() => { setResolution(px); touch() }}
                  >
                    {px}px
                  </button>
                ))}
              </div>
              <p className="setting-note">
                If you keep a lot of items and startup feels slow, a smaller resolution may
                speed it up.
              </p>
            </section>

            <section className="setting">
              <label>Icon loading</label>
              <Toggle
                id="setting-prefetch"
                checked={prefetch}
                onChange={(v) => { setPrefetch(v); touch() }}
              >
                Load icons in the background after starting
              </Toggle>
              <p className="setting-help">
                Reads the icons for everything under the working directory a few seconds
                after koba starts, a trickle at a time, so the first tab you open is
                already drawn. Nothing waits for it — koba starts and opens exactly as
                fast either way, and turning it off only means each icon is read when the
                item is first listed.
              </p>
            </section>

            <section className="setting">
              <label>Sort items by</label>
              <p className="setting-help">
                The order items are listed in. Each tab keeps its own — the same
                shortcuts are looked at for different reasons, and the most recent
                thing is worth finding on <b>Files</b> long before it is on a row of
                launchers.
              </p>
              {SURFACES.filter((s) => s.value !== 'dock' || dockTab).map((s) => (
                <div key={s.value} className="sort-row">
                  <span className="sort-surface">{s.label}</span>
                  <div className="size-picker">
                    {SORT_ORDERS.map((o) => (
                      <button
                        key={o.value}
                        type="button"
                        className={`size-option res-option${sort[s.value] === o.value ? ' is-selected' : ''}`}
                        aria-pressed={sort[s.value] === o.value}
                        aria-label={`${s.label}: sort by ${o.label}`}
                        onClick={() => { setSort((cur) => ({ ...cur, [s.value]: o.value })); touch() }}
                      >
                        {o.label}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
              {dockTab && (
                <>
                  <Toggle
                    id="setting-recentfirst"
                    checked={recentFirst}
                    onChange={(v) => { setRecentFirst(v); touch() }}
                  >
                    Recently used first on Dock
                  </Toggle>
                  <p className="setting-help">
                    What you launch moves to the front of the strip, ahead of the order
                    above. It is <b>not remembered between runs</b>: koba starts each
                    session in its plain order and drifts towards whatever that session
                    turns out to be about, rather than opening on yesterday's work.
                  </p>
                </>
              )}
              <Toggle
                id="setting-dirsfirst"
                checked={dirsFirst}
                onChange={(v) => { setDirsFirst(v); touch() }}
              >
                Folders before files on Files
              </Toggle>
              <p className="setting-help">
                Keeps folders at the top whatever the order is, the way Explorer does:
                a folder is somewhere to go rather than something to open. Apps and Dock
                are unaffected — their sub-directories are categories, over in the panel.
              </p>
              <p className="setting-note">
                Date modified lists the newest first.
              </p>
            </section>

            <section className="setting">
              <label>Open an item with</label>
              <p className="setting-help">
                How the mouse launches an app or opens a file. <code>Enter</code> does it
                from the keyboard either way.
              </p>
              <div className="size-picker">
                {ACTIVATIONS.map((a) => (
                  <button
                    key={a.value}
                    type="button"
                    className={`size-option res-option${activation === a.value ? ' is-selected' : ''}`}
                    aria-pressed={activation === a.value}
                    onClick={() => { setActivation(a.value); touch() }}
                  >
                    {a.label}
                  </button>
                ))}
              </div>
              <p className="setting-note">
                Only a plain left click opens anything. Right-click still opens the menu,
                and Ctrl- or Shift-click still only selects, so nothing runs by accident
                in single-click mode.
              </p>
            </section>
          </>
        )}

        {pane === 'window' && (
          <>
            <section className="setting">
              <label>On screen</label>
              <Toggle id="setting-ontop" checked={onTop} onChange={(v) => { setOnTop(v); touch() }}>
                Always on top
              </Toggle>
              <p className="setting-help">
                With it off, koba goes behind whatever you click next; the hotkey
                still brings it back.
              </p>
              <Toggle
                id="setting-transparent"
                checked={transparent}
                onChange={(v) => { setTransparent(v); touch() }}
              >
                Transparent background
              </Toggle>
              <p className="setting-help">
                Lets the desktop show through the launcher's panel.
              </p>
            </section>

            <section className="setting">
              <label>Dock tab</label>
              <Toggle
                id="setting-docktab"
                checked={dockTab}
                onChange={(v) => { setDockTab(v); touch() }}
              >
                Show the Dock tab
              </Toggle>
              <p className="setting-help">
                A third tab beside <b>Apps</b> and <b>Files</b>, showing the same
                shortcuts Apps does as one endless row, with the window shrunk to
                it. The launcher opens on it. Apps and Files are unaffected — they
                are where shortcuts and files are organised.
              </p>
              <p className="setting-note">
                There is no bottom bar in Dock: <code>Ctrl+←/→</code> reaches the
                other tabs, and the hotkey or the tray hides the window.
              </p>
              <Toggle
                id="setting-hideonblur"
                checked={hideOnBlur}
                onChange={(v) => { setHideOnBlur(v); touch() }}
              >
                Hide when it loses focus
              </Toggle>
              <p className="setting-help">
                The strip puts itself away the moment you click something else. Dock
                only — on Apps and Files the picker behind the <b>+</b>, the properties
                sheet and a drag starting in Explorer all take the focus, and a window
                that vanished for those would be unusable.
              </p>
            </section>

            <section className="setting">
              <label>Window size</label>
              <Toggle
                id="setting-separatesizes"
                checked={separateSizes}
                onChange={(v) => { setSeparateSizes(v); touch() }}
              >
                Size Apps and Files separately
              </Toggle>
              <p className="setting-help">
                Off, the two share one remembered size — they are both where things
                get organised, and a window that changed shape every time you crossed
                between them would be moving for no reason you asked for. On, each
                keeps its own: a short wide grid of shortcuts, a tall file browser.
                Dock always has a width of its own, and its height is one row of icons.
              </p>
            </section>
          </>
        )}

        {pane === 'hotkey' && (
          <section className="setting">
            <label id="setting-hotkey-label">Show / hide koba</label>
            <p className="setting-help">
              The one shortcut that works from anywhere, whatever application you are in:
              it brings the launcher up, and puts it away again. Everything else koba
              listens for only works while its window is open.
            </p>
            <div className="setting-row">
              <button
                type="button"
                aria-labelledby="setting-hotkey-label"
                className={`hotkey-field${recording ? ' is-recording' : ''}`}
                onClick={() => { setRecording(true); touch() }}
                onKeyDown={recording ? record : undefined}
                onBlur={() => setRecording(false)}
              >
                {recording ? 'Press a combination...' : hotkey || '-'}
              </button>
              {defaultHotkey && hotkey !== defaultHotkey && (
                <button
                  type="button"
                  onClick={() => { setHotkey(defaultHotkey); setRecording(false); touch() }}
                >
                  Reset
                </button>
              )}
            </div>
            {hotkey && !hotkeyValid ? (
              <p className="setting-note is-warning">
                Hold Ctrl or Alt as well. A shortcut this global would otherwise take the
                key away from every other application.
              </p>
            ) : (
              <p className="setting-note">
                If another application already owns the combination, saving reports it and
                the old shortcut keeps working.
              </p>
            )}
          </section>
        )}

        {pane === 'directory' && (
          <section className="setting">
            {/* Not id="root": that is the app's mount element, and #root carries
                width/height 100vw/vh — an id collision hands the field the whole
                viewport's height. */}
            <label htmlFor="setting-root">Working directory</label>
            <p className="setting-help">
              Where koba keeps <code>Apps/</code> and <code>Files/</code>. Both are created
              if they are missing. Changing this does not move anything out of the old folder.
            </p>
            <div className="setting-row">
              <input
                id="setting-root"
                type="text"
                value={draft}
                spellCheck={false}
                onChange={(e) => { setDraft(e.target.value); touch() }}
                onKeyDown={(e) => { if (e.key === 'Enter' && dirty && !busy) save() }}
              />
              <button type="button" onClick={browse} disabled={busy}>Browse...</button>
            </div>
            {fallback && draft !== fallback && (
              <button
                type="button"
                className="linkish"
                onClick={() => { setDraft(fallback); touch() }}
              >
                Reset to {fallback}
              </button>
            )}
          </section>
        )}

        {pane === 'startup' && (
          <section className="setting">
            <label>Start with Windows</label>
            <p className="setting-help">
              koba spends its life in the tray waiting for the hotkey, so it is only
              any use once it is running. This puts it there as soon as you sign in,
              hidden as usual.
            </p>
            {startupSupported ? (
              <>
                <Toggle
                  id="setting-startup"
                  checked={startup}
                  onChange={(v) => { setStartup(v); touch() }}
                >
                  Start koba when I sign in
                </Toggle>
                {startupPath && (
                  <p className="setting-note setting-path">
                    Registered: <code>{startupPath}</code>
                  </p>
                )}
                {startupBlocked ? (
                  <p className="setting-note is-warning">
                    koba is registered, but Windows has been told to ignore it — that
                    is Task Manager's <b>Startup apps</b> tab, which switches an entry
                    off rather than removing it. Turning this back on clears that.
                  </p>
                ) : (
                  <p className="setting-note">
                    This is the same list Task Manager's <b>Startup apps</b> tab shows,
                    so it can be switched off from there too — koba reads it back rather
                    than remembering its own answer, and shows what it finds.
                  </p>
                )}
              </>
            ) : (
              <p className="setting-note">
                Only Windows can be asked to start koba at sign-in.
              </p>
            )}
          </section>
        )}
      </div>


      <div className={`settings-status ${status.kind}`}>{status.text}</div>

      <footer className="settings-actions">
        <button type="button" onClick={() => Window.Hide()}>Close</button>
        <button type="button" className="primary" onClick={save} disabled={!dirty || busy}>
          {busy ? 'Saving...' : 'Save'}
        </button>
      </footer>
    </div>
  )
}
