# Touch dragging

Why `frontend/src/touchdrag.ts` exists and how it moves the window with a finger. Read this before touching it: the design is driven by a control-loop stability problem.

- `frontend/src/touchdrag.ts` — the same drag regions, **for a finger**. The runtime
  handles only the mouse (`drag.ts` listens for `mousedown`/`mousemove`/`mouseup`, and
  WebView2 synthesises those for touch only once a gesture is a *tap*, never for a
  press-and-move), and the message it sends is a dead end for touch anyway:
  `WM_NCLBUTTONDOWN`/`HTCAPTION` starts Windows' modal move loop, which tracks mouse
  messages, while the contact stays owned by WebView2's pointer-aware window. So the
  window is moved from here with `Window.SetPosition`, one call in flight, paced by a
  frame.
  **It is driven by `clientX`/`clientY`, and that is the whole design.** A *screen*
  coordinate is not measured — Windows reports the contact relative to the window and
  the renderer adds the window origin it has **cached**, late by exactly the move in
  flight — so a target built from one is polluted by the window's own movement, and the
  loop it closes is unstable (`e[n+1] = (1-2G)e[n] + G·e[n-1]`, a root at −1.62 at
  G = 1): a tremble through the whole drag. Damping it below G ≈ 0.6 held it still but
  made it trail the finger. A *client* coordinate is what Windows itself reports against
  the window where it really is, so the finger's distance from the point it grabbed is
  the exact distance the window still owes it, in the window's own frame — apply it
  whole and it is zero again. Nothing to damp, nothing to lag. `unseen` covers the one
  leak: an event generated mid-flight still carries a correction already sent, so every
  correction accumulates there and is cleared by an event new enough to have seen them
  all. `SETTLE_PX` drops sub-pixel-rounding corrections, which neither end computes
  exactly.
  Which surfaces respond is decided by **`touch-action` alone** and read back from the
  computed style rather than listed twice: `none` (the bottom bar, the empty state, the
  Dock strip) frees the gesture, and `pan-y` (the tiled grid) leaves the horizontal axis
  free, so a sideways drag moves the window while up-down still scrolls the icons — a
  gesture the browser claims as a pan is cancelled before it can be told from a tap, so
  a surface that does not opt out cannot be dragged.
