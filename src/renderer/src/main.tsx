import '@fontsource-variable/inter'
import './styles/globals.css'
import { StrictMode, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { ErrorBoundary } from './components/ui/ErrorBoundary'

// Files dropped outside a drop zone must not navigate away from the app.
for (const type of ['dragover', 'drop'] as const) {
  window.addEventListener(type, (event) => event.preventDefault())
}

const container = document.getElementById('root')
if (!container) throw new Error('Root element #root not found')
const root = createRoot(container)

function render(node: ReactNode): void {
  root.render(
    <StrictMode>
      <ErrorBoundary>{node}</ErrorBoundary>
    </StrictMode>
  )
}

// The floating window only shows what the main window pushes to it. It must
// not load the workspace store: that store persists to the same localStorage
// as the main window and a second writer would overwrite newer data.
async function boot(): Promise<void> {
  if (new URLSearchParams(window.location.search).get('floating') === '1') {
    const { default: FloatingTaskWindow } = await import('./components/floating/FloatingTaskWindow')
    render(<FloatingTaskWindow />)
    return
  }
  const [{ registerBuiltInAdapters }, { isAndroidShell, startAndroidBridge }, { installWebBridge }] =
    await Promise.all([import('@adapters/index'), import('./lib/androidBridge'), import('./lib/webBridge')])
  // The Android WebView and the browser gateway both inject a bridge before
  // adapters are constructed; adapters read window.electron at construction.
  const androidShell = isAndroidShell()
  if (androidShell) startAndroidBridge()
  else installWebBridge()
  // Adapters must be registered before the store talks to them.
  registerBuiltInAdapters()
  if (androidShell) {
    const { default: MobileApp } = await import('./mobile/MobileApp')
    render(<MobileApp />)
  } else {
    const [{ default: App }, { trackWindowActivity }] = await Promise.all([
      import('./App'),
      import('./lib/windowActive')
    ])
    trackWindowActivity()
    render(<App />)
  }
}

void boot()
