/* Dragging the frameless window with a finger.
 *
 * Wails' own drag support (`@wailsio/runtime`'s drag.ts) listens for
 * `mousedown` / `mousemove` / `mouseup` only, and starts the native move loop
 * when a *mousemove* arrives after a press on an element whose computed
 * `--wails-draggable` is `drag`. Touch never gets there: WebView2 emits
 * pointer/touch events for a finger and only synthesises the compatibility
 * mouse events once a gesture has been recognised as a *tap* — a press-and-move
 * is a pan, so no `mousemove` is ever produced and the drag is never armed.
 * There is no `pointerdown` listener in the runtime to pick it up either, since
 * its mobile check treats a Windows touchscreen as a desktop.
 *
 * So this repeats the same three steps on pointer events, which see the finger:
 * arm on a press over a drag region, and hand over to Go once the finger has
 * moved far enough to mean a drag rather than a tap. The message is the one the
 * runtime sends (`wails:drag`); Go answers it with ReleaseCapture +
 * WM_NCLBUTTONDOWN/HTCAPTION, and Windows' move loop then follows the contact.
 *
 * Mouse pointers are left alone — the runtime already handles those, and doing
 * it twice would post the message twice for one gesture.
 *
 * The other half of this lives in style.css: a drag region also needs
 * `touch-action: none`, or the browser claims the gesture as a pan and cancels
 * the pointer before it has moved far enough to count.
 */

// Far enough to be a drag rather than a tap. A finger is much less steady than
// a mouse, which is why this waits for movement at all instead of starting on
// the press.
const DRAG_THRESHOLD_PX = 6

let started = false

// Where the runtime posts to, in its order of preference (system.ts).
function invoke(msg: string): void {
  const w = window as any
  try {
    if (w.chrome?.webview?.postMessage) { w.chrome.webview.postMessage(msg); return }
    if (w.webkit?.messageHandlers?.external?.postMessage) {
      w.webkit.messageHandlers.external.postMessage(msg); return
    }
    w.wails?.invoke?.(msg)
  } catch { /* browser preview: nothing to drag */ }
}

// Wails' rule, restated because drag.ts does not export it: the property is
// inherited through the computed style, so the element under the finger decides
// on its own, and a point outside its client box is on a scrollbar.
function isDraggable(e: PointerEvent): boolean {
  const el = e.target
  if (!(el instanceof Element)) return false
  if (getComputedStyle(el).getPropertyValue('--wails-draggable').trim() !== 'drag') return false
  return e.offsetX >= 0 && e.offsetX < el.clientWidth
    && e.offsetY >= 0 && e.offsetY < el.clientHeight
}

export function initTouchDrag(): void {
  if (started) return
  started = true

  // The press that armed a possible drag: null once it has become one, or once
  // the gesture is over.
  let armed: { id: number, x: number, y: number } | null = null
  // Set when a drag was actually handed to Go, so the tap-equivalent click the
  // webview synthesises afterwards can be swallowed. Windows' move loop eats
  // the release, so this is cleared by the *next* press rather than by an up.
  let dragged = false

  const onDown = (e: PointerEvent) => {
    armed = null
    dragged = false
    if (e.pointerType === 'mouse' || !e.isPrimary) return
    if (!isDraggable(e)) return
    armed = { id: e.pointerId, x: e.clientX, y: e.clientY }
  }

  const onMove = (e: PointerEvent) => {
    if (!armed || e.pointerId !== armed.id) return
    if (Math.abs(e.clientX - armed.x) < DRAG_THRESHOLD_PX
      && Math.abs(e.clientY - armed.y) < DRAG_THRESHOLD_PX) return
    armed = null
    dragged = true
    e.preventDefault()
    invoke('wails:drag')
  }

  const onEnd = (e: PointerEvent) => {
    if (armed && e.pointerId === armed.id) armed = null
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
