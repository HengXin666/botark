import { describe, it, expect } from 'vitest'
import { MUSE_HOOK_SCRIPT, museDomSendScript } from './hookScript'

function makeEnv() {
  let composerReady = false
  const editor: any = {
    offsetParent: {},
    tagName: 'DIV',
    focus() {},
    dispatchEvent() {
      doc.body.innerText += 'x'.repeat(40)
    }
  }
  const doc: any = {
    body: { innerText: 'muse' },
    querySelector: () => null,
    querySelectorAll: (sel: string) => {
      if (sel.includes('contenteditable')) return composerReady ? [editor] : []
      return []
    },
    execCommand: () => true
  }
  const win: any = {}
  const run = new Function(
    'window',
    'document',
    'setInterval',
    'clearInterval',
    'InputEvent',
    'KeyboardEvent',
    'Event',
    MUSE_HOOK_SCRIPT
  )
  run(win, doc, () => 0, () => undefined, class {}, class {}, class {})
  return { win, doc, setReady: () => { composerReady = true } }
}

describe('Muse DOM composer fallback', () => {
  it('waits for a composer that appears after the first paint instead of throwing', async () => {
    const env = makeEnv()
    // Simulate the page finishing hydration shortly after the RPC arrives.
    setTimeout(() => env.setReady(), 300)
    setTimeout(() => { env.doc.body.innerText += 'x'.repeat(40) }, 1000)
    const p = new Function('window', 'return ' + museDomSendScript('hello'))(env.win)
    const res = await p
    expect(res).toMatchObject({ ok: true, mode: 'dom' })
  })

  it('reports the page-not-ready state when no composer ever appears', async () => {
    const env = makeEnv()
    const p = new Function('window', 'return ' + museDomSendScript('hello'))(env.win)
    await expect(p).rejects.toThrow('No chat composer found in muse.ai DOM')
  }, 20000)
})
