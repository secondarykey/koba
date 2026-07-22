import { useState, useEffect, useCallback } from 'react'
import { Window } from '@wailsio/runtime'
import { KobaService } from '../bindings/koba'

type Status = { kind: 'idle' | 'saved' | 'error'; text: string }

// Must match the tiers in config.go and the data-icon-size rules in style.css.
const ICON_SIZES = [
  { value: 'small', label: 'Small', px: 32 },
  { value: 'medium', label: 'Medium', px: 48 },
  { value: 'large', label: 'Large', px: 72 },
]

// Must match the view modes in config.go.
const VIEW_MODES = [
  { value: 'tile', label: 'Tile', help: 'Icons wrap into as many rows as the window has room for.' },
  { value: 'line', label: 'Line', help: 'Apps becomes one row and the window shrinks to it.' },
]

// Must match the activation modes in config.go.
const ACTIVATIONS = [
  { value: 'double', label: 'Double click' },
  { value: 'single', label: 'Single click' },
]

type Pane = 'display' | 'hotkey' | 'directory'
const PANES: { value: Pane; label: string }[] = [
  { value: 'display', label: 'Display' },
  { value: 'hotkey', label: 'Hotkey' },
  { value: 'directory', label: 'Directory' },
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
  const [viewMode, setViewMode] = useState('')
  const [savedViewMode, setSavedViewMode] = useState('')
  const [hideOnBlur, setHideOnBlur] = useState(false)
  const [savedHideOnBlur, setSavedHideOnBlur] = useState(false)
  const [activation, setActivation] = useState('')
  const [savedActivation, setSavedActivation] = useState('')
  const [iconSize, setIconSize] = useState('')
  const [savedIconSize, setSavedIconSize] = useState('')
  const [resolution, setResolution] = useState(0)
  const [savedResolution, setSavedResolution] = useState(0)
  const [resolutions, setResolutions] = useState<number[]>([])
  const [onTop, setOnTop] = useState(true)
  const [savedOnTop, setSavedOnTop] = useState(true)
  const [transparent, setTransparent] = useState(true)
  const [savedTransparent, setSavedTransparent] = useState(true)
  const [hotkey, setHotkey] = useState('')
  const [savedHotkey, setSavedHotkey] = useState('')
  const [defaultHotkey, setDefaultHotkey] = useState('')
  const [recording, setRecording] = useState(false)
  const [status, setStatus] = useState<Status>({ kind: 'idle', text: '' })
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    KobaService.Root().then((r) => { setDraft(r); setSaved(r) })
    KobaService.DefaultRoot().then(setFallback).catch(() => {})
    KobaService.ViewMode().then((m) => { setViewMode(m); setSavedViewMode(m) })
    KobaService.HideOnBlur().then((v) => { setHideOnBlur(v); setSavedHideOnBlur(v) })
    KobaService.Activation().then((a) => { setActivation(a); setSavedActivation(a) })
    KobaService.IconSize().then((s) => { setIconSize(s); setSavedIconSize(s) })
    KobaService.IconResolution().then((r) => { setResolution(r); setSavedResolution(r) })
    KobaService.IconResolutions().then((r) => setResolutions(r ?? []))
    KobaService.AlwaysOnTop().then((v) => { setOnTop(v); setSavedOnTop(v) })
    KobaService.Transparent().then((v) => { setTransparent(v); setSavedTransparent(v) })
    KobaService.Hotkey().then((h) => { setHotkey(h); setSavedHotkey(h) })
    KobaService.DefaultHotkey().then(setDefaultHotkey).catch(() => {})
  }, [])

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
      if (viewMode !== savedViewMode) {
        const applied = await KobaService.SetViewMode(viewMode)
        setViewMode(applied)
        setSavedViewMode(applied)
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
  }, [draft, saved, viewMode, savedViewMode, hideOnBlur, savedHideOnBlur,
      activation, savedActivation,
      iconSize, savedIconSize,
      resolution, savedResolution,
      onTop, savedOnTop, transparent, savedTransparent, hotkey, hotkeyDirty])

  const displayDirty =
    viewMode !== savedViewMode ||
    hideOnBlur !== savedHideOnBlur ||
    activation !== savedActivation ||
    iconSize !== savedIconSize ||
    resolution !== savedResolution ||
    onTop !== savedOnTop ||
    transparent !== savedTransparent
  const directoryDirty = draft.trim() !== '' && draft !== saved
  const paneDirty: Record<Pane, boolean> = {
    display: displayDirty,
    hotkey: hotkeyDirty,
    directory: directoryDirty,
  }
  const dirty = displayDirty || hotkeyDirty || directoryDirty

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
              <label>View mode</label>
              <p className="setting-help">
                How the <b>Apps</b> tab is laid out. Files keeps its Explorer layout
                either way.
              </p>
              <div className="size-picker">
                {VIEW_MODES.map((m) => (
                  <button
                    key={m.value}
                    type="button"
                    className={`size-option res-option${viewMode === m.value ? ' is-selected' : ''}`}
                    aria-pressed={viewMode === m.value}
                    onClick={() => { setViewMode(m.value); touch() }}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
              <p className="setting-note">
                {VIEW_MODES.find((m) => m.value === viewMode)?.help}
                {viewMode === 'line' && (
                  <> There is no bottom bar in Line: <code>Ctrl+←/→</code> switches tab,
                  and the hotkey or the tray hides the window.</>
                )}
              </p>
              <Toggle
                id="setting-hideonblur"
                checked={hideOnBlur}
                onChange={(v) => { setHideOnBlur(v); touch() }}
              >
                Hide when it loses focus
              </Toggle>
              <p className="setting-help">
                The strip puts itself away the moment you click something else. Line
                only — in Tile the picker behind the <b>+</b>, the properties sheet and
                a drag starting in Explorer all take the focus, and a window that
                vanished for those would be unusable.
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
              <label>Window</label>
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
