/* Dragging the frameless window with a finger.
 *
 * Two things are missing for touch, and both are fixed here.
 *
 * 1. Wails' own drag support (`@wailsio/runtime`'s drag.ts) listens for
 *    `mousedown` / `mousemove` / `mouseup` only. Touch never gets there:
 *    WebView2 emits pointer/touch events for a finger and synthesises the
 *    compatibility mouse events only once a gesture has been recognised as a
 *    *tap* — a press-and-move is a pan, so no `mousemove` is ever produced and
 *    the drag is never armed. Its mobile check treats a Windows touchscreen as
 *    a desktop, so nothing else picks the gesture up either. Pointer events do
 *    see the finger, so the same three steps are repeated on those.
 *
 * 2. The message the runtime sends (`wails:drag`) is a dead end for touch.
 *    Go answers it with ReleaseCapture + WM_NCLBUTTONDOWN/HTCAPTION, which
 *    starts Windows' modal move loop — and that loop tracks *mouse* messages.
 *    The contact is already owned by WebView2's pointer-aware window, so it is
 *    never promoted to mouse input, and the loop sits there following nothing.
 *    So the window is moved from here instead: remember where it and the finger
 *    started, and call `Window.SetPosition` with the accumulated displacement.
 *    Screen coordinates are what make that stable — they do not move when the
 *    window does, so the delta stays a measure of the finger alone, whereas
 *    client coordinates would feed the window's own movement back in.
 *    `Window.SetPosition` takes DIPs, which is what CSS pixels are here.
 *
 * 3. It shakes unless the loop is closed carefully, and three things do that
 *    together. A screen coordinate is not measured — it is the browser's
 *    *cached* window origin plus the contact's position within the window — so
 *    while a move is in flight the events still describe the window as it was,
 *    and a target built from one asks for a move that has already been made.
 *    So: only one call is in flight at a time; events older than the last
 *    completed move (`settledAt`) are dropped rather than acted on; and the
 *    whole thing is paced by `requestAnimationFrame`, which collapses the
 *    several events a finger emits per frame into the one target that matters
 *    and gives the browser a frame to catch up in.
 *
 *    `SETTLE_PX` closes it. Neither end of this is exact — the window's DIP
 *    position is rounded off its physical one and back, and the browser rounds
 *    its own — so a still finger does not produce a still target, it produces
 *    one that disagrees with itself by a pixel or two. Asking for those moves
 *    is what a tremble is. A target within `SETTLE_PX` of the last one sent is
 *    therefore treated as the same target. A real drag covers far more than
 *    that in a frame, so nothing is lost.
 *
 * Mouse pointers are left to the runtime; handling them here as well would
 * drive the window twice for one gesture.
 *
 * The other half of this lives in style.css. A gesture the browser has claimed
 * as a pan is cancelled before it has moved far enough to count, so what can be
 * dragged is decided by `touch-action` — and it is read back here rather than
 * listed a second time. `none` frees the gesture entirely; `pan-y` (the tiled
 * grid, which scrolls vertically and does nothing horizontally) leaves the
 * horizontal axis free, so a sideways drag moves the window while an up-down
 * one still scrolls the icons; anything else means the browser owns the
 * gesture and this stays out of it.
 */

import { Window } from '@wailsio/runtime'
import type { Probe } from './touchdrag.debug'

// Far enough to be a drag rather than a tap. A finger is much less steady than
// a mouse, which is why this waits for movement at all instead of starting on
// the press.
const DRAG_THRESHOLD_PX = 6

// How far a new target must be from the one already sent to be worth sending.
// Below this it is the rounding at either end disagreeing with itself, not the
// finger — see (3) above.
const SETTLE_PX = 2

let started = false

// Which axes a press may be dragged along: both, one, or — the common case —
// none, because the element is not a drag region or the browser has kept the
// gesture for panning.
type Axis = 'both' | 'x' | 'y' | null

// Wails' rule for the first half, restated because drag.ts does not export it:
// --wails-draggable is inherited through the computed style, so the element
// under the finger decides on its own, and a point outside its client box is on
// a scrollbar. touch-action then says how much of the gesture is ours.
function dragAxis(e: PointerEvent): Axis {
  const el = e.target
  if (!(el instanceof Element)) return null
  const style = getComputedStyle(el)
  if (style.getPropertyValue('--wails-draggable').trim() !== 'drag') return null
  if (e.offsetX < 0 || e.offsetX >= el.clientWidth) return null
  if (e.offsetY < 0 || e.offsetY >= el.clientHeight) return null

  const ta = style.touchAction
  if (ta === 'none') return 'both'
  const panX = ta.includes('pan-x') || ta.includes('pan-left') || ta.includes('pan-right')
  const panY = ta.includes('pan-y') || ta.includes('pan-up') || ta.includes('pan-down')
  // The axis the browser is *not* panning along is the one left for us.
  if (panY && !panX) return 'x'
  if (panX && !panY) return 'y'
  return null
}

// Has the finger moved enough to mean a drag rather than a tap? On a
// single-axis surface the movement must also *lead* on that axis: the browser
// is still free to pan the other one, and it cancels the pointer the moment it
// decides to, so a drag armed off the panning axis would be taken away mid-way.
function pastThreshold(axis: Exclude<Axis, null>, dx: number, dy: number): boolean {
  if (axis === 'x') return Math.abs(dx) >= DRAG_THRESHOLD_PX && Math.abs(dx) > Math.abs(dy)
  if (axis === 'y') return Math.abs(dy) >= DRAG_THRESHOLD_PX && Math.abs(dy) > Math.abs(dx)
  return Math.abs(dx) >= DRAG_THRESHOLD_PX || Math.abs(dy) >= DRAG_THRESHOLD_PX
}

export function initTouchDrag(): void {
  if (started) return
  started = true

  // An on-screen readout of what the loop is doing, dev builds only — the
  // numbers are unreadable from anywhere else while a finger is holding the
  // window. The import is dynamic so a release build drops the module entirely.
  let probe: Probe | null = null
  if (import.meta.env.DEV) {
    void import('./touchdrag.debug').then(m => {
      probe = m.createProbe(
        () => Window.Position().then(p => ({ x: p.x, y: p.y })),
        async () => ({ width: await Window.Width(), height: await Window.Height() }),
      )
    })
  }

  // The press that may become a drag. `origin` is where the window was when it
  // started, fetched at once so the answer is back before the finger has moved
  // far enough; a press that ends as a tap simply throws it away.
  let press: {
    id: number
    el: Element
    axis: Exclude<Axis, null>
    x: number
    y: number
    origin: Promise<{ x: number, y: number }>
  } | null = null
  let dragging = false

  // The loop that actually moves the window — see (3) at the top. `latest` is
  // the newest displacement the finger has reported, `sent` the target the
  // window was last asked for, and `settledAt` when that ask came back;
  // it shares its clock with `event.timeStamp`, which is what makes comparing
  // the two meaningful.
  let latest: { dx: number, dy: number, t: number } | null = null
  let sent: { x: number, y: number } | null = null
  let inFlight = false
  let settledAt = 0
  let frame = 0

  const tick = () => {
    frame = 0
    if (!press || !dragging) return
    frame = requestAnimationFrame(tick)

    // Nothing new, a call still out, or an event that describes the window as
    // it was before the last move landed: all three would ask for a move that
    // has already been made.
    if (!latest) return
    if (inFlight) { probe?.skip('busy'); return }
    if (latest.t < settledAt) { probe?.skip('stale'); return }

    const p = press
    const { dx, dy } = latest
    latest = null
    inFlight = true
    const at = performance.now()
    void (async () => {
      try {
        const o = await p.origin
        // A release during the round trip ends the drag.
        if (press !== p) return
        const to = { x: Math.round(o.x + dx), y: Math.round(o.y + dy) }
        // The rounding at either end disagrees with itself by a pixel or two,
        // so a still finger still produces a slightly different target every
        // frame. Asking for those is the tremble.
        if (sent
          && Math.abs(to.x - sent.x) < SETTLE_PX
          && Math.abs(to.y - sent.y) < SETTLE_PX) { probe?.skip('settle'); return }
        sent = to
        probe?.ask(to.x, to.y)
        await Window.SetPosition(to.x, to.y)
        probe?.got(to.x, to.y, performance.now() - at)
      } catch { /* window gone, or a browser preview with nothing to move */
      } finally {
        settledAt = performance.now()
        inFlight = false
      }
    })()
  }

  // Set when a drag actually happened, so the click the webview synthesises
  // afterwards can be swallowed. Cleared by the next press rather than by the
  // release, which may never arrive at the element we started on.
  let dragged = false

  const onDown = (e: PointerEvent) => {
    press = null
    dragging = false
    dragged = false
    latest = null
    sent = null
    inFlight = false
    settledAt = 0
    cancelAnimationFrame(frame)
    frame = 0
    if (e.pointerType === 'mouse' || !e.isPrimary) return
    const axis = dragAxis(e)
    if (!axis) return
    const el = e.target as Element
    press = {
      id: e.pointerId,
      el,
      axis,
      x: e.screenX,
      y: e.screenY,
      origin: Window.Position().then(p => ({ x: p.x, y: p.y })),
    }
    probe?.down()
  }

  const onMove = (e: PointerEvent) => {
    if (!press || e.pointerId !== press.id) return
    const dx = e.screenX - press.x
    const dy = e.screenY - press.y

    if (!dragging) {
      if (!pastThreshold(press.axis, dx, dy)) return
      dragging = true
      dragged = true
      // The window slides out from under the finger, so without capture the
      // moves would start landing on whatever ends up beneath it — or on
      // nothing at all once the pointer is outside the window.
      try { press.el.setPointerCapture(press.id) } catch { /* not capturable */ }
      frame = requestAnimationFrame(tick)
    }

    // The move itself is left to the frame loop: a finger reports several times
    // per frame and only the last of them says anything the window can act on.
    e.preventDefault()
    latest = { dx, dy, t: e.timeStamp }
    probe?.move(e, dx, dy)
  }

  const onEnd = (e: PointerEvent) => {
    if (!press || e.pointerId !== press.id) return
    try { press.el.releasePointerCapture(press.id) } catch { /* already gone */ }
    press = null
    dragging = false
    latest = null
    cancelAnimationFrame(frame)
    frame = 0
    probe?.end()
  }

  const onClick = (e: Event) => {
    if (!dragged) return
    dragged = false
    e.stopImmediatePropagation()
    e.stopPropagation()
    e.preventDefault()
  }

  window.addEventListener('pointerdown', onDown, { capture: true })
  window.addEventListener('pointermove', onMove, { capture: true })
  window.addEventListener('pointerup', onEnd, { capture: true })
  window.addEventListener('pointercancel', onEnd, { capture: true })
  window.addEventListener('click', onClick, { capture: true })
}
