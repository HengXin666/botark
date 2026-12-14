import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeFileDurable } from './accountLogStore'

const FILE = 'account-local-ids.json'

/** Node-local map from account key to this node's account id; never replicated. */
export class AccountLocalIds {
  private readonly path: string
  private readonly map = new Map<string, string>()

  constructor(dir: string) {
    this.path = join(dir, FILE)
    try {
      const doc = JSON.parse(readFileSync(this.path, 'utf8')) as Record<string, unknown>
      for (const [account, id] of Object.entries(doc)) if (typeof id === 'string' && id) this.map.set(account, id)
    } catch {
      /* first run */
    }
  }

  get(account: string): string | undefined {
    return this.map.get(account)
  }

  /** Merge ids; writes only when something changed. */
  merge(pairs: Iterable<[string, string]>): void {
    let changed = false
    for (const [account, id] of pairs) {
      if (!account || !id || this.map.get(account) === id) continue
      this.map.set(account, id)
      changed = true
    }
    if (changed) writeFileDurable(this.path, JSON.stringify(Object.fromEntries(this.map), null, 2) + '\n')
  }
}
