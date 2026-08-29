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
 *    None of that is enough on its own, because the cache is not merely late —
 *    it is late by *exactly the move that is still in flight*. So a target
 *    built while one is outstanding is short by that move, the window is asked
 *    back, and the next target is long by the correction. Written out, with
 *    `e` the error in the position last asked for:
 *
 *        e[n+1] = (1 - 2G)·e[n] + G·e[n-1]
 *
 *    where `G` is how much of the gap to the target each frame takes. At G = 1
 *    — asking for the target outright, which is what this did — a root of that
 *    sits at −1.62: the error alternates in sign and *grows*. It is not a
 *    rounding wobble, it is an unstable loop, which is why it trembled through
 *    a whole drag and only stopped once the finger was still enough for
 *    `SETTLE_PX` to swallow it. The roots come inside the unit circle below
 *    about G = 0.6, so `DAMPING` moves a *fraction* of the way each frame:
 *    stable, and it converges in a few frames, which at 60 Hz is not visible.
 *    It trails a fast drag by ten pixels or so and catches up when it slows —
 *    the trade a window that shakes was never worth.
 *
 *    `SETTLE_PX` then absorbs the last pixel. Neither end of the arithmetic is
 *    exact — the window's DIP position is rounded off its physical one and
 *    back, and the browser rounds its own — so a still finger produces a target
 *    that disagrees with itself by a pixel or two, and a move that small is
 *    not worth asking for.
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

// How much of the gap to the target to take each frame. Must stay under about
// 0.6 or the loop in (3) above is unstable — this is the number that decides
// whether the window follows the finger or shakes at it.
const DAMPING = 0.5

// How far a new position must be from the one already sent to be worth sending.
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
  // where the finger has asked the window to be, `sent` where it was last
  // actually asked to go. `latest` is *kept* rather than consumed: with the
  // move damped, one frame only closes half the gap, and the rest is closed by
  // the frames after it — including once the finger has stopped and there are
  // no new events to carry it.
  let latest: { dx: number, dy: number } | null = null
  let sent: { x: number, y: number } | null = null
  let inFlight = false
  let frame = 0

  const tick = () => {
    frame = 0
    if (!press || !dragging) return
    frame = requestAnimationFrame(tick)

    if (!latest) return
    if (inFlight) { probe?.skip('busy'); return }

    const p = press
    const { dx, dy } = latest
    inFlight = true
    const at = performance.now()
    void (async () => {
      try {
        const o = await p.origin
        // A release during the round trip ends the drag.
        if (press !== p) return
        // Where the finger says the window should be, and where it is now.
        // Taking the whole gap in one frame is the unstable case in (3): move a
        // damped fraction of it instead and let the next frames close in.
        const target = { x: o.x + dx, y: o.y + dy }
        const from = sent ?? o
        const to = {
          x: Math.round(from.x + (target.x - from.x) * DAMPING),
          y: Math.round(from.y + (target.y - from.y) * DAMPING),
        }
        // A move of a pixel or two is the rounding at either end disagreeing
        // with itself, not the finger. Asking for those is the tremble.
        if (Math.abs(to.x - from.x) < SETTLE_PX
          && Math.abs(to.y - from.y) < SETTLE_PX) { probe?.skip('settle'); return }
        sent = to
        probe?.ask(to.x, to.y)
        await Window.SetPosition(to.x, to.y)
        probe?.got(to.x, to.y, performance.now() - at)
      } catch { /* window gone, or a browser preview with nothing to move */
      } finally { inFlight = false }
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
    latest = { dx, dy }
    probe?.move(e, dx, dy)
  }

  const onEnd = (e: PointerEvent) => {
    if (!press || e.pointerId !== press.id) return
    const p = press
    const last = dragging ? latest : null
    try { p.el.releasePointerCapture(p.id) } catch { /* already gone */ }
    press = null
    dragging = false
    latest = null
    cancelAnimationFrame(frame)
    frame = 0
    probe?.end()

    // Damping means the window is still short of where the finger left it, and
    // there are no more frames to close the gap. This last move takes it whole:
    // the gesture is over, so nothing can be fed back into it.
    if (!last) return
    void p.origin
      .then(o => Window.SetPosition(Math.round(o.x + last.dx), Math.round(o.y + last.dy)))
      .catch(() => {})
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
