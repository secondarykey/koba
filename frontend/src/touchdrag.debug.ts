/* An on-screen readout for touch dragging, dev builds only.
 *
 * The interesting numbers cannot be read from a transcript — the window is
 * being dragged by a finger at the time, and reaching DevTools on a touch panel
 * means letting go. So they are painted into the corner of the launcher
 * instead, and `import.meta.env.DEV` keeps the whole file out of a release
 * build (touchdrag.ts never imports it otherwise, so it is tree-shaken away).
 *
 * What each line is for:
 *
 *   env   Does the window agree with the page about what a pixel is?
 *         `Window.SetPosition` speaks DIPs and the page speaks CSS pixels; if
 *         `dip` and `css` differ, every displacement is being applied at the
 *         wrong scale and the window cannot help but fight the finger.
 *   mv    The raw event. `sx` is the screen coordinate the target is computed
 *         from — hold the finger still and it should not move. If it does, it
 *         is being reconstructed from the window's own position and the loop is
 *         closed the wrong way round.
 *   ask   What was asked for against what the window actually ended up at, and
 *         how long the round trip took. A `Δ` that is never zero is rounding.
 *   osc   The spread of the asked-for position over the last half second. This
 *         is the tremble, measured: a still finger should give 0.
 */

interface Sample { x: number, t: number }

export interface Probe {
  down(): void
  move(e: PointerEvent, dx: number, dy: number): void
  skip(reason: 'settle' | 'stale' | 'busy'): void
  ask(x: number, y: number): void
  got(x: number, y: number, ms: number): void
  end(): void
}

const OSC_WINDOW_MS = 500

export function createProbe(readPosition: () => Promise<{ x: number, y: number }>,
                            readSize: () => Promise<{ width: number, height: number }>): Probe {
  const box = document.createElement('div')
  box.setAttribute('style', [
    'position:fixed', 'left:0', 'bottom:0', 'z-index:2147483647',
    'pointer-events:none', 'white-space:pre', 'font:11px/1.35 ui-monospace,Consolas,monospace',
    'color:#0f0', 'background:rgba(0,0,0,0.82)', 'padding:4px 6px', 'display:none',
  ].join(';'))
  document.body.appendChild(box)

  let env = 'env  (measuring…)'
  let moves = 0
  let mv = 'mv   —'
  let ask = 'ask  —'
  let skips = { settle: 0, stale: 0, busy: 0 }
  let asked: Sample[] = []
  let painting = 0

  async function measureEnv(): Promise<void> {
    try {
      const size = await readSize()
      env = `env  dpr ${devicePixelRatio.toFixed(2)}`
        + `  css ${innerWidth}x${innerHeight}  dip ${size.width}x${size.height}`
    } catch {
      env = 'env  unavailable'
    }
  }

  function paint(): void {
    if (painting) return
    painting = requestAnimationFrame(() => {
      painting = 0
      const now = performance.now()
      asked = asked.filter(s => now - s.t < OSC_WINDOW_MS)
      const xs = asked.map(s => s.x)
      const osc = xs.length ? Math.max(...xs) - Math.min(...xs) : 0
      box.textContent = [
        env,
        mv,
        ask,
        `osc  ${osc}px over ${OSC_WINDOW_MS}ms  (${asked.length} moves)`,
        `skip settle ${skips.settle}  stale ${skips.stale}  busy ${skips.busy}`,
      ].join('\n')
    })
  }

  return {
    down() {
      moves = 0
      skips = { settle: 0, stale: 0, busy: 0 }
      asked = []
      mv = 'mv   —'
      ask = 'ask  —'
      box.style.display = 'block'
      void measureEnv().then(paint)
      paint()
    },
    move(e, dx, dy) {
      moves++
      mv = `mv   sx ${e.screenX} sy ${e.screenY}  cx ${e.clientX} cy ${e.clientY}`
        + `  d ${dx >= 0 ? '+' : ''}${dx},${dy >= 0 ? '+' : ''}${dy}  n=${moves}`
      paint()
    },
    skip(reason) { skips[reason]++; paint() },
    ask(x, y) {
      ask = `ask  ${x},${y}  →  …`
      asked.push({ x, t: performance.now() })
      paint()
    },
    got(x, y, ms) {
      void readPosition().then(p => {
        ask = `ask  ${x},${y}  got ${p.x},${p.y}`
          + `  Δ${p.x - x},${p.y - y}  rt ${Math.round(ms)}ms`
        paint()
      }).catch(() => {})
    },
    end() {
      // Left on screen after the release: the numbers are what there is to read.
      paint()
    },
  }
}
