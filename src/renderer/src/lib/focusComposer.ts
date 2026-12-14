const RETRY_DELAYS_MS = [0, 120, 400]

/** Ask the chat composer to take focus once the target conversation has rendered. */
export function focusComposerSoon(): void {
  for (const delay of RETRY_DELAYS_MS) {
    window.setTimeout(() => {
      requestAnimationFrame(() => window.dispatchEvent(new Event('bothub:focus-composer')))
    }, delay)
  }
}
