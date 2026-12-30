import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MobileWorkspaceSnapshot } from '@shared/mobileSync'
import { MUSE_CHANNELS } from '@shared/ipc'
import { RestApi } from './restApi'
import { LOAI_ALIAS_MAX, LOAI_ALIAS_TTL_MS, LoaiAliasStore } from './loaiAliasStore'

// HX-AIOA#2403: loai_new_ 别名 → 真实会话的映射只在内存, BotArk 重启 (升级) 后丢失,
// 用别名取不到历史, /projects 也不再列别名, 下游回合卡卡死。

const TOKEN = 'test-api-token-1234567890'
const snapshot = {
  version: 1,
  updatedAtMs: Date.now(),
  hostName: 'test',
  selectedBotId: 'bot-loai',
  groups: [],
  bots: [
    { id: 'bot-loai', platformId: 'meta-muse', name: 'Loai One', groupId: 'g1', activeAccountId: 'l1', activeSessionId: 'sess-1', lastActivityAt: Date.now() }
  ],
  accounts: { l1: { id: 'l1', platformId: 'meta-muse', displayName: 'Loai One', handle: 'loai@example.com', status: 'online' } }
} as unknown as MobileWorkspaceSnapshot

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function dataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'botark-loai-alias-'))
  dirs.push(dir)
  return dir
}

type Row = Record<string, unknown>

/** 一个 BotArk 进程: 各自的 RestApi + HTTP 服务, 共用同一个数据目录即模拟重启 */
async function boot(dir: string, stream: (params: Row) => Promise<unknown> = async () => ({ session_id: 'sess-new', text: '好' })) {
  const sessions: Row[] = [{ id: 'sess-1', title: '主会话', pinned: false, archived: false, updatedAtMs: 2000, createdAtMs: 800, preview: 'b' }]
  const historyAsked: string[] = []
  const api = new RestApi({
    version: '1.0.0-test',
    getSnapshot: () => snapshot,
    invokeIpc: async (channel, args) => {
      if (channel === MUSE_CHANNELS.ensure) return { signedIn: true, ready: true, phase: 'ready' }
      if (channel === MUSE_CHANNELS.listSessions) return sessions
      if (channel === MUSE_CHANNELS.loadSessionHistory) {
        const id = String(args[1])
        historyAsked.push(id)
        if (id.startsWith('loai_new_')) throw new Error('session not found')
        return [
          { id: 'u1', role: 'user', text: '新会话', createdAt: 1 },
          { id: 'b1', role: 'assistant', text: '好', createdAt: 2 }
        ]
      }
      if (channel === MUSE_CHANNELS.rpc) return stream((args[0] as Row)['params'] as Row)
      return { ok: false, status: 404, message: 'not mocked' }
    },
    apiToken: TOKEN,
    loaiAliases: new LoaiAliasStore(dir)
  })
  const srv = createServer((req, res) => void api.handle(req, res, new URL(req.url || '/', 'http://localhost')))
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve))
  const base = 'http://127.0.0.1:' + (srv.address() as { port: number }).port
  const headers = { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' }
  return {
    sessions,
    historyAsked,
    async newProject(): Promise<string> {
      const response = await fetch(base + '/api/v1/accounts/l1/projects', { method: 'POST', headers, body: JSON.stringify({ title: 'x' }) })
      return String(((await response.json()) as { project: { id: string } }).project.id)
    },
    async send(body: Row): Promise<void> {
      const response = await fetch(base + '/api/v1/bots/bot-loai/messages', { method: 'POST', headers, body: JSON.stringify(body) })
      expect(response.status).toBe(200)
    },
    async projects(): Promise<Record<string, Row>> {
      const response = await fetch(base + '/api/v1/accounts/l1/projects', { headers })
      expect(response.status).toBe(200)
      const body = (await response.json()) as { projects: Row[] }
      return Object.fromEntries(body.projects.map((row) => [String(row['id']), row]))
    },
    async history(id: string): Promise<{ status: number; body: Row }> {
      const response = await fetch(base + '/api/v1/accounts/l1/projects/' + id + '/messages', { headers })
      return { status: response.status, body: (await response.json()) as Row }
    },
    close: () => {
      api.dispose()
      return new Promise<void>((resolve) => srv.close(() => resolve()))
    }
  }
}

describe('Loai loai_new_ alias survives a restart (HX-AIOA#2403)', () => {
  it('restores alias → session after restart: history goes through the mapping and the alias stays listed', async () => {
    const dir = dataDir()
    const first = await boot(dir)
    const alias = await first.newProject()
    expect(alias).toMatch(/^loai_new_/)
    first.sessions.push({ id: 'sess-new', title: '新会话', pinned: false, archived: false, updatedAtMs: 3000, createdAtMs: 3000, preview: 'c' })
    await first.send({ projectId: alias, text: '新会话' })
    await vi.waitFor(async () => expect((await first.projects())[alias]).toMatchObject({ aliasOf: 'sess-new', status: 'idle' }))
    await first.close()

    // 重启: 新进程, 同一数据目录
    const second = await boot(dir)
    second.sessions.push({ id: 'sess-new', title: '新会话', pinned: false, archived: false, updatedAtMs: 3000, createdAtMs: 3000, preview: 'c' })
    try {
      const history = await second.history(alias)
      expect(history.status).toBe(200)
      expect(history.body).toMatchObject({ projectId: alias })
      expect((history.body['messages'] as Row[]).map((row) => row['text'])).toEqual(['新会话', '好'])
      expect(second.historyAsked).toEqual(['sess-new'])

      const listed = await second.projects()
      // 别名常驻一行, 指向真实会话; 新进程不知道它在忙还是空闲, 不伪造 idle
      expect(listed[alias]).toMatchObject({ id: alias, aliasOf: 'sess-new', title: '新会话' })
      expect(listed[alias]).not.toHaveProperty('status')
      expect(listed['sess-new']).not.toHaveProperty('status')
    } finally {
      await second.close()
    }
  })

  it('a later send on the restored alias goes to the real session, not a new one', async () => {
    const dir = dataDir()
    const first = await boot(dir)
    const alias = await first.newProject()
    await first.send({ projectId: alias, text: '一' })
    await vi.waitFor(async () => expect((await first.projects())[alias]).toMatchObject({ aliasOf: 'sess-new' }))
    await first.close()

    const seen: Row[] = []
    const second = await boot(dir, async (params) => {
      seen.push(params)
      return { session_id: 'sess-new', text: '二' }
    })
    try {
      await second.send({ projectId: alias, text: '二' })
      await vi.waitFor(() => expect(seen).toHaveLength(1))
      expect(seen[0]).toMatchObject({ session_id: 'sess-new' })
      await vi.waitFor(async () => expect((await second.projects())[alias]).toMatchObject({ aliasOf: 'sess-new', status: 'idle' }))
    } finally {
      await second.close()
    }
  })

  it('lists a known alias with no session yet as aliasOf null without a status, also after restart; its history is empty', async () => {
    const dir = dataDir()
    const first = await boot(dir)
    const alias = await first.newProject()
    const listed = await first.projects()
    expect(listed[alias]).toMatchObject({ id: alias, aliasOf: null })
    expect(listed[alias]).not.toHaveProperty('status')
    await first.close()

    const second = await boot(dir)
    try {
      expect((await second.projects())[alias]).toMatchObject({ id: alias, aliasOf: null })
      expect((await second.projects())[alias]).not.toHaveProperty('status')
      const history = await second.history(alias)
      expect(history.status).toBe(200)
      expect(history.body).toMatchObject({ projectId: alias, messages: [], hasMore: false })
      // 没建出会话的别名不拿去问 Loai
      expect(second.historyAsked).toEqual([])
    } finally {
      await second.close()
    }
  })
})

describe('LoaiAliasStore', () => {
  it('persists to loai-aliases.json and reloads it', () => {
    const dir = dataDir()
    const store = new LoaiAliasStore(dir)
    store.remember('l1', 'loai_new_a')
    store.map('l1', 'loai_new_a', 'sess-a')
    store.remember('l2', 'loai_new_b')
    const file = JSON.parse(readFileSync(join(dir, 'loai-aliases.json'), 'utf8')) as { version: number; aliases: Row[] }
    expect(file.version).toBe(1)
    const again = new LoaiAliasStore(dir)
    expect(again.resolve('loai_new_a')).toBe('sess-a')
    expect(again.resolve('loai_new_b')).toBeNull()
    expect(again.list('l1').map((entry) => entry.alias)).toEqual(['loai_new_a'])
    expect(again.list('l2').map((entry) => entry.alias)).toEqual(['loai_new_b'])
  })

  it('ignores non-alias ids, drops expired entries on load and caps the count', () => {
    const dir = dataDir()
    let now = 1_000_000_000_000
    const store = new LoaiAliasStore(dir, { now: () => now })
    store.remember('l1', 'sess-plain')
    store.map('l1', 'loai_new_x', 'loai_new_y')
    expect(store.list('l1')).toEqual([])
    store.remember('l1', 'loai_new_old')
    now += LOAI_ALIAS_TTL_MS + 1
    store.remember('l1', 'loai_new_fresh')
    const reloaded = new LoaiAliasStore(dir, { now: () => now })
    expect(reloaded.list('l1').map((entry) => entry.alias)).toEqual(['loai_new_fresh'])

    const memory = new LoaiAliasStore(null, { now: () => now })
    memory.remember('l1', 'loai_new_first')
    for (let i = 0; i < LOAI_ALIAS_MAX + 5; i++) {
      now += 1
      memory.remember('l1', 'loai_new_' + i)
    }
    expect(memory.list('l1')).toHaveLength(LOAI_ALIAS_MAX)
    expect(memory.get('loai_new_first')).toBeNull()
    expect(memory.get('loai_new_' + (LOAI_ALIAS_MAX + 4))).not.toBeNull()
  })

  it('a corrupt file is moved aside and the store starts empty', () => {
    const dir = dataDir()
    writeFileSync(join(dir, 'loai-aliases.json'), '{not json')
    const store = new LoaiAliasStore(dir)
    expect(store.list('l1')).toEqual([])
    store.remember('l1', 'loai_new_z')
    expect(new LoaiAliasStore(dir).resolve('loai_new_z')).toBeNull()
    expect(new LoaiAliasStore(dir).list('l1')).toHaveLength(1)
  })
})
