/* Dragging the frameless window with a finger.
 *
 * Three things are missing for touch, and all three are fixed here.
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
 *    So the window is moved from here instead, with `Window.SetPosition`, which
 *    takes DIPs — what CSS pixels are here.
 *
 * 3. Which coordinate the move is computed from decides whether this works at
 *    all, and only one of the two is safe.
 *
 *    A **screen** coordinate is not measured. Windows delivers the contact
 *    relative to the window, and the renderer reconstructs the screen position
 *    by adding the window origin it has cached — a cache that is late by
 *    exactly the move still in flight. Computing a target from it therefore
 *    asks for a move that has already been made: the window is pulled back, the
 *    next target overcorrects, and with `e` the error in the position last
 *    asked for and `G` the fraction of the gap taken per frame,
 *
 *        e[n+1] = (1 - 2G)·e[n] + G·e[n-1]
 *
 *    which at G = 1 puts a root at −1.62 — the error alternates in sign and
 *    *grows*. That was a visible tremble through a whole drag. Damping it (the
 *    roots come inside the unit circle below about G = 0.6) held the window
 *    still, at the price of trailing the finger by however far it travelled
 *    during the loop's settling time.
 *
 *    A **client** coordinate has none of that: it is what Windows itself
 *    reports, against the window where it really is. So the finger's distance
 *    from the point it grabbed — `drift` below — is the exact distance the
 *    window still has to travel, in the window's own frame, with no cache and
 *    no scale in between. Apply it whole and the drift is zero again. There is
 *    no gap to close over several frames, so there is nothing to damp and
 *    nothing to lag: the window goes where the finger has put it.
 *
 *    The one thing left is that an event generated while a move was in flight
 *    describes a window that has since moved, so its drift still contains a
 *    correction already sent. `unseen` holds exactly that — every correction
 *    issued is added to it, and an event new enough to have seen them all
 *    (`settledAt`) clears it. Subtracting it is what stops a correction being
 *    counted twice, which is the whole of what made the screen-coordinate
 *    version unstable.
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

// Far enough to be a drag rather than a tap. A finger is much less steady than
// a mouse, which is why this waits for movement at all instead of starting on
// the press.
const DRAG_THRESHOLD_PX = 6

// A correction smaller than this is not the finger, it is the rounding at
// either end disagreeing with itself — the window's DIP position is rounded off
// its physical one and back, and the browser rounds its own. Asking for moves
// that small is a tremble; ignoring them costs nothing, since a drift that
// really is growing crosses the threshold within a frame or two.
const SETTLE_PX = 2

let started = false

// Which axes a press may be dragged along: both, one, or — the common case —
// none, because the element is not a drag region or the browser has kept the
// gesture for panning.
type Axis = 'both' | 'x' | 'y' | null

interface Point { x: number, y: number }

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

  // The press that may become a drag. The grab point is in client coordinates
  // — see (3) — and `origin` is where the window was when the press landed,
  // asked for at once so the answer is back before the finger has moved far
  // enough to need it. A press that ends as a tap simply throws it away.
  let press: {
    id: number
    el: Element
    axis: Exclude<Axis, null>
    grab: Point
    origin: Promise<Point>
  } | null = null
  let dragging = false

  // How far the finger has slipped from the point it grabbed: the distance the
  // window still owes it. `unseen` is the part of that already asked for but
  // not yet visible to the events being read, `sent` where the window was last
  // asked to go, and `settledAt` when that ask came back — it shares its clock
  // with `event.timeStamp`, which is what makes comparing the two meaningful.
  let drift: Point | null = null
  let unseen: Point = { x: 0, y: 0 }
  let sent: Point | null = null
  let inFlight = false
  let settledAt = 0
  let frame = 0

  // One move at a time, paced by the frame: a finger reports several times per
  // frame and only the last of them says anything the window can act on.
  const tick = () => {
    frame = 0
    if (!press || !dragging) return
    frame = requestAnimationFrame(tick)
    if (!drift || inFlight) return

    const p = press
    const d = drift
    inFlight = true
    void (async () => {
      try {
        const from = sent ?? await p.origin
        // A release during the round trip ends the drag.
        if (press !== p) return
        sent = from

        const by = { x: Math.round(d.x - unseen.x), y: Math.round(d.y - unseen.y) }
        if (Math.abs(by.x) < SETTLE_PX && Math.abs(by.y) < SETTLE_PX) return

        unseen = { x: unseen.x + by.x, y: unseen.y + by.y }
        sent = { x: from.x + by.x, y: from.y + by.y }
        await Window.SetPosition(sent.x, sent.y)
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
    drift = null
    sent = null
    unseen = { x: 0, y: 0 }
    inFlight = false
    settledAt = 0
    cancelAnimationFrame(frame)
    frame = 0
    if (e.pointerType === 'mouse' || !e.isPrimary) return
    const axis = dragAxis(e)
    if (!axis) return
    press = {
      id: e.pointerId,
      el: e.target as Element,
      axis,
      grab: { x: e.clientX, y: e.clientY },
      origin: Window.Position().then(p => ({ x: p.x, y: p.y })),
    }
  }

  const onMove = (e: PointerEvent) => {
    if (!press || e.pointerId !== press.id) return
    const dx = e.clientX - press.grab.x
    const dy = e.clientY - press.grab.y

    if (!dragging) {
      // Nothing has moved the window yet, so the drift is still the finger's
      // own displacement and can be measured against the threshold directly.
      if (!pastThreshold(press.axis, dx, dy)) return
      dragging = true
      dragged = true
      // The window slides out from under the finger, so without capture the
      // moves would start landing on whatever ends up beneath it — or on
      // nothing at all once the pointer is outside the window.
      try { press.el.setPointerCapture(press.id) } catch { /* not capturable */ }
      frame = requestAnimationFrame(tick)
    }

    e.preventDefault()
    // New enough to have seen every move asked for so far, so none of them is
    // still hiding in this drift.
    if (e.timeStamp >= settledAt) unseen = { x: 0, y: 0 }
    drift = { x: dx, y: dy }
  }

  const onEnd = (e: PointerEvent) => {
    if (!press || e.pointerId !== press.id) return
    try { press.el.releasePointerCapture(press.id) } catch { /* already gone */ }
    press = null
    dragging = false
    drift = null
    cancelAnimationFrame(frame)
    frame = 0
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
