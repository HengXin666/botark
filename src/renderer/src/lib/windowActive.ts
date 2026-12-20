// Whether the main window is shown and focused; continuous decoration only runs while it is
import { useSyncExternalStore } from 'react'

function isWindowActive(): boolean {
  return document.visibilityState === 'visible' && document.hasFocus()
}

function subscribe(listener: () => void): () => void {
  window.addEventListener('focus', listener)
  window.addEventListener('blur', listener)
  document.addEventListener('visibilitychange', listener)
  return () => {
    window.removeEventListener('focus', listener)
    window.removeEventListener('blur', listener)
    document.removeEventListener('visibilitychange', listener)
  }
}

export function useWindowActive(): boolean {
  return useSyncExternalStore(subscribe, isWindowActive, () => true)
}

// The main window keeps backgroundThrottling off, so Chromium never pauses its animations on its own
export function trackWindowActivity(): void {
  const apply = (): void => {
    document.documentElement.toggleAttribute('data-window-inactive', !isWindowActive())
  }
  subscribe(apply)
  apply()
}
