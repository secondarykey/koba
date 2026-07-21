import { useState, useEffect, useCallback } from 'react'
import { Window } from '@wailsio/runtime'
import { KobaService } from '../bindings/changeme'

type Status = { kind: 'idle' | 'saved' | 'error'; text: string }

// Settings is the tray's "Settings..." window. It shares the launcher's bundle
// and is selected by the ?window=settings query (see main.tsx).
export default function Settings() {
  // draft is what the field shows; saved is what the backend is actually using,
  // so the Save button can tell whether there is anything to apply.
  const [draft, setDraft] = useState('')
  const [saved, setSaved] = useState('')
  const [fallback, setFallback] = useState('')
  const [status, setStatus] = useState<Status>({ kind: 'idle', text: '' })
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    KobaService.Root().then((r) => { setDraft(r); setSaved(r) })
    KobaService.DefaultRoot().then(setFallback).catch(() => {})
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

  const save = useCallback(async () => {
    setBusy(true)
    try {
      const applied = await KobaService.SetRoot(draft)
      setDraft(applied)
      setSaved(applied)
      setStatus({ kind: 'saved', text: 'Saved. The launcher now uses this folder.' })
    } catch (e) {
      setStatus({ kind: 'error', text: String(e) })
    } finally {
      setBusy(false)
    }
  }, [draft])

  const dirty = draft.trim() !== '' && draft !== saved

  return (
    <div className="settings">
      <h1>Settings</h1>

      <section className="setting">
        <label htmlFor="root">Working directory</label>
        <p className="setting-help">
          Where koba keeps <code>Apps/</code> and <code>Files/</code>. Both are created
          if they are missing. Changing this does not move anything out of the old folder.
        </p>
        <div className="setting-row">
          <input
            id="root"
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
