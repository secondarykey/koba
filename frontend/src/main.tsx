import '@wailsio/runtime' // required for frameless window dragging (drag.js side effect)
import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import Settings from './Settings'
import { initTouchDrag } from './touchdrag'

// The runtime's drag support is mouse-only; this adds the touch half of it.
initTouchDrag()

// Every window shares this bundle; ?window=... picks the view (see main.go).
const view = new URLSearchParams(window.location.search).get('window')

// The launcher window is transparent and paints its own panel; the settings
// window is an ordinary opaque one. The attribute lets style.css tell them
// apart, since both are served the same stylesheet.
document.documentElement.dataset.window = view ?? 'main'

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    {view === 'settings' ? <Settings /> : <App />}
  </React.StrictMode>,
)
