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

type Pane = 'display' | 'directory'
const PANES: { value: Pane; label: string }[] = [
  { value: 'display', label: 'Display' },
  { value: 'directory', label: 'Directory' },
]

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
  const [iconSize, setIconSize] = useState('')
  const [savedIconSize, setSavedIconSize] = useState('')
  const [resolution, setResolution] = useState(0)
  const [savedResolution, setSavedResolution] = useState(0)
  const [resolutions, setResolutions] = useState<number[]>([])
  const [onTop, setOnTop] = useState(true)
  const [savedOnTop, setSavedOnTop] = useState(true)
  const [transparent, setTransparent] = useState(true)
  const [savedTransparent, setSavedTransparent] = useState(true)
  const [status, setStatus] = useState<Status>({ kind: 'idle', text: '' })
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    KobaService.Root().then((r) => { setDraft(r); setSaved(r) })
    KobaService.DefaultRoot().then(setFallback).catch(() => {})
    KobaService.IconSize().then((s) => { setIconSize(s); setSavedIconSize(s) })
    KobaService.IconResolution().then((r) => { setResolution(r); setSavedResolution(r) })
    KobaService.IconResolutions().then((r) => setResolutions(r ?? []))
    KobaService.AlwaysOnTop().then((v) => { setOnTop(v); setSavedOnTop(v) })
    KobaService.Transparent().then((v) => { setTransparent(v); setSavedTransparent(v) })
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
      setStatus({ kind: 'saved', text: 'Saved.' })
    } catch (e) {
      setStatus({ kind: 'error', text: String(e) })
    } finally {
      setBusy(false)
    }
  }, [draft, saved, iconSize, savedIconSize, resolution, savedResolution,
      onTop, savedOnTop, transparent, savedTransparent])

  const displayDirty =
    iconSize !== savedIconSize ||
    resolution !== savedResolution ||
    onTop !== savedOnTop ||
    transparent !== savedTransparent
  const directoryDirty = draft.trim() !== '' && draft !== saved
  const dirty = displayDirty || directoryDirty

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
            {p.value !== pane &&
              (p.value === 'display' ? displayDirty : directoryDirty) && (
              <span className="tab-dot" aria-label="unsaved changes" />
            )}
          </button>
        ))}
      </div>

      <div className="settings-body">
        {pane === 'display' ? (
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
        ) : (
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
