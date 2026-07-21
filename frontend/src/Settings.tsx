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

// Settings is the tray's "Settings..." window. It shares the launcher's bundle
// and is selected by the ?window=settings query (see main.tsx).
export default function Settings() {
  // draft is what the field shows; saved is what the backend is actually using,
  // so the Save button can tell whether there is anything to apply.
  const [draft, setDraft] = useState('')
  const [saved, setSaved] = useState('')
  const [fallback, setFallback] = useState('')
  const [iconSize, setIconSize] = useState('')
  const [savedIconSize, setSavedIconSize] = useState('')
  const [resolution, setResolution] = useState(0)
  const [savedResolution, setSavedResolution] = useState(0)
  const [resolutions, setResolutions] = useState<number[]>([])
  const [status, setStatus] = useState<Status>({ kind: 'idle', text: '' })
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    KobaService.Root().then((r) => { setDraft(r); setSaved(r) })
    KobaService.DefaultRoot().then(setFallback).catch(() => {})
    KobaService.IconSize().then((s) => { setIconSize(s); setSavedIconSize(s) })
    KobaService.IconResolution().then((r) => { setResolution(r); setSavedResolution(r) })
    KobaService.IconResolutions().then((r) => setResolutions(r ?? []))
  }, [])

  // The two settings are independent, but picking a grid size pre-selects the
  // extraction size that suits it — a starting point the user can then move.
  const chooseIconSize = useCallback(async (size: string) => {
    setIconSize(size)
    setStatus({ kind: 'idle', text: '' })
    try {
      setResolution(await KobaService.RecommendedIconResolution(size))
    } catch { /* leave the current resolution alone */ }
  }, [])

  const browse = useCallback(async () => {
    try {
      const picked = await KobaService.PickRoot()
      if (picked) {
        setDraft(picked)
        setStatus({ kind: 'idle', text: '' })
      }
    } catch (e) {
      setStatus({ kind: 'error', text: String(e) })
    }
  }, [])

  // One Save applies everything on the page, so the two settings never get out
  // of step with what the window is showing.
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
  }, [draft, saved, iconSize, savedIconSize, resolution, savedResolution])

  const dirty =
    (draft.trim() !== '' && draft !== saved) ||
    iconSize !== savedIconSize ||
    resolution !== savedResolution

  return (
    <div className="settings">
      <h1>Settings</h1>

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
            onChange={(e) => { setDraft(e.target.value); setStatus({ kind: 'idle', text: '' }) }}
            onKeyDown={(e) => { if (e.key === 'Enter' && dirty && !busy) save() }}
          />
          <button type="button" onClick={browse} disabled={busy}>Browse...</button>
        </div>
        {fallback && draft !== fallback && (
          <button
            type="button"
            className="linkish"
            onClick={() => { setDraft(fallback); setStatus({ kind: 'idle', text: '' }) }}
          >
            Reset to {fallback}
          </button>
        )}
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
          actually stores artwork at, so they are the whole choice. Picking a grid
          size suggests one; you can change it independently.
        </p>
        <div className="size-picker">
          {resolutions.map((px) => (
            <button
              key={px}
              type="button"
              className={`size-option res-option${resolution === px ? ' is-selected' : ''}`}
              aria-pressed={resolution === px}
              onClick={() => { setResolution(px); setStatus({ kind: 'idle', text: '' }) }}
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
