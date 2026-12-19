/**
 * Node-maint bridge: pull http/https proxy nodes ranked by score/latency from the
 * local node-maint intelligence service and keep only those that actually egress.
 * See .agents/notes/implemented/architecture/2026-11-21-botark-subscription-self-contained.md
 */
import { probeProxyNode } from './proxyProbe'

export type NodeMaintProtocol = 'http' | 'https'

export interface NodeMaintRawNode {
  server: string
  port: number
  score: number
  /** Endpoint protocol: an https node is a TLS-to-proxy listener, not a plain http one. */
  mode: NodeMaintProtocol
  /** 公共代理列表里有带认证的节点；node-maint 的 canonical 会带这两个字段。 */
  username?: string
  password?: string
}

export interface NodeMaintLiveNode extends NodeMaintRawNode {
  egressIp?: string
}

const DEFAULT_BASE_URL = process.env['NODE_MAINT_BASE_URL']?.trim() || 'http://127.0.0.1:28530'
const NODES_PATH = '/api/nodes'
const LIST_TIMEOUT_MS = 5000
const FETCH_ATTEMPTS = 3
const PROBE_CONCURRENCY = 48
// 公共免费代理实测常见 5-8s 的 CONNECT/TLS 建立时间；3.5s 会把大量
// node-maint 已拨号成功的节点误杀。与 node-maint 的 8s 拨号超时对齐。
const PROBE_TIMEOUT_MS = 8000
const DEFAULT_FETCH_LIMIT = 500
/** node-maint 保底目标 300，这里同步至少要拿到 100 个实测可出网节点。 */
const MIN_LIVE_NODES = 100
/** 首轮候选不够时，再随机取一轮；node-maint 的 sort=random 每次返回不同样本。 */
const MAX_ROTATION_ATTEMPTS = 1
/** 补轮只取 250 个，避免首启同步被数百个 8s 探测拖到几分钟。 */
const ROTATION_DISCOVERY_LIMIT = 250
/** 只信任 node-maint 30 分钟内检测过的节点；与 node-maint 的 fresh 口径一致。 */
const ALIVE_MAX_AGE_SECONDS = 1800

async function fetchJson(url: string, timeoutMs: number): Promise<unknown> {
  const http = require('node:http') as typeof import('node:http')
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      if (res.statusCode !== 200) { res.resume(); reject(new Error('status ' + res.statusCode)); return }
      let body = ''
      res.on('data', (c: Buffer) => { body += c.toString() })
      res.on('end', () => { try { resolve(JSON.parse(body)) } catch (e) { reject(e) } })
    })
    req.on('timeout', () => { req.destroy(); reject(new Error('timeout')) })
    req.on('error', reject)
  })
}

export interface NodeMaintFetchOptions {
  /** true（默认）只取 node-maint 拨号成功的节点；false 用于保底回退。 */
  aliveOnly?: boolean
  /** true（默认）随机采样，保证多次同步在轮换；false 用于固定按分数取。 */
  rotate?: boolean
}

/** Pull proxy nodes of one protocol from node-maint.
 *
 * 默认 aliveOnly + random：只取 node-maint 已拨号成功的节点，并每次随机采样，
 * 这样 BotArk 不会永远盯着同一批高分节点，失效后能持续从池子里换新候选。
 */
export async function fetchByProtocol(
  protocol: NodeMaintProtocol,
  baseUrl = DEFAULT_BASE_URL,
  limit = DEFAULT_FETCH_LIMIT,
  options: NodeMaintFetchOptions = {}
): Promise<NodeMaintRawNode[]> {
  const aliveOnly = options.aliveOnly !== false
  const rotate = options.rotate !== false
  const qs =
    '?protocol=' + protocol +
    '&sort=' + (rotate ? 'random' : 'score') +
    '&order=desc&limit=' + limit +
    (aliveOnly ? '&alive=1&max_age_seconds=' + ALIVE_MAX_AGE_SECONDS : '')
  const data = (await fetchJson(baseUrl + NODES_PATH + qs, LIST_TIMEOUT_MS)) as { items?: unknown[] }
  const items = Array.isArray(data.items) ? data.items : []
  const out: NodeMaintRawNode[] = []
  for (const raw of items) {
    const n = raw as Record<string, unknown>
    const server = typeof n['server'] === 'string' ? n['server'] : ''
    const port = typeof n['port'] === 'number' ? n['port'] : 0
    const score = typeof n['score'] === 'number' ? n['score'] : 0
    if (!server || port <= 0) continue
    const node: NodeMaintRawNode = { server, port, score, mode: protocol }
    const canonical = n['canonical']
    let c: Record<string, unknown> | null = null
    if (typeof canonical === 'string' && canonical.trim()) {
      try {
        const parsed = JSON.parse(canonical) as unknown
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) c = parsed as Record<string, unknown>
      } catch {
        /* canonical is not JSON; keep the endpoint as-is */
      }
    } else if (canonical && typeof canonical === 'object' && !Array.isArray(canonical)) {
      c = canonical as Record<string, unknown>
    }
    if (c) {
      if (typeof c['username'] === 'string' && c['username']) node.username = c['username']
      if (typeof c['password'] === 'string' && c['password']) node.password = c['password']
    }
    out.push(node)
  }
  return out
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * node-maint keeps one SQLite connection behind a threadpool; two /api/nodes
 * queries fired together intermittently answer 500. Retry, and fetch the two
 * protocols one after another so this client creates no such collision itself.
 */
async function fetchWithRetry(
  protocol: NodeMaintProtocol,
  baseUrl: string,
  limit: number,
  options: NodeMaintFetchOptions = {}
): Promise<NodeMaintRawNode[]> {
  let last: unknown
  for (let attempt = 1; attempt <= FETCH_ATTEMPTS; attempt++) {
    try {
      return await fetchByProtocol(protocol, baseUrl, limit, options)
    } catch (err) {
      last = err
      if (attempt < FETCH_ATTEMPTS) await delay(150 * attempt)
    }
  }
  throw new Error(protocol + ' 查询失败: ' + (last instanceof Error ? last.message : String(last)))
}

function withHardTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([p, new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms))])
}

/** Keep only nodes whose proxy endpoint actually reaches the internet. */
export async function checkNodeMaintNodes(
  nodes: NodeMaintRawNode[],
  concurrency = PROBE_CONCURRENCY,
  timeoutMs = PROBE_TIMEOUT_MS
): Promise<NodeMaintLiveNode[]> {
  const live: NodeMaintLiveNode[] = []
  const hardMs = timeoutMs + 500
  for (let i = 0; i < nodes.length; i += concurrency) {
    const slice = nodes.slice(i, i + concurrency)
    const results = await Promise.all(slice.map(async (n) => {
      const probe = await withHardTimeout(
        probeProxyNode(
          { mode: n.mode, host: n.server, port: n.port, username: n.username, password: n.password },
          timeoutMs
        ),
        hardMs,
        { ok: false as const }
      )
      return probe.ok ? { ...n, egressIp: (probe as { egressIp?: string }).egressIp } : null
    }))
    for (const r of results) if (r) live.push(r)
  }
  return live
}

function endpointKey(n: NodeMaintRawNode): string {
  return n.mode + '://' + n.server + ':' + n.port
}

function mergeLive(live: NodeMaintLiveNode[], extra: NodeMaintLiveNode[]): NodeMaintLiveNode[] {
  const seen = new Set(live.map(endpointKey))
  const out = [...live]
  for (const node of extra) {
    const key = endpointKey(node)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(node)
  }
  return out
}

/** Pull http + https proxy nodes from node-maint and keep only those that egress.
 *
 * 轮换 + 保底：
 * - node-maint 每次按 sort=random 返回不同的 alive=1 样本；
 * - 首轮实测不足 100 时，再随机取一轮最多 250 个候选补足；
 * - 若 node-maint 尚未升级 alive 参数，则回退到全量候选，不直接返回 0。
 */
export async function syncNodeMaintLiveNodes(baseUrl = DEFAULT_BASE_URL, limit = DEFAULT_FETCH_LIMIT): Promise<NodeMaintLiveNode[]> {
  const failures: string[] = []
  const fetchOne = async (
    protocol: NodeMaintProtocol,
    aliveOnly = true,
    fetchLimit = limit
  ): Promise<NodeMaintRawNode[]> => {
    try {
      return await fetchWithRetry(protocol, baseUrl, fetchLimit, { aliveOnly, rotate: true })
    } catch (err) {
      failures.push(err instanceof Error ? err.message : String(err))
      return []
    }
  }

  let httpNodes = await fetchOne('http')
  let httpsNodes = await fetchOne('https')
  if (httpNodes.length === 0 && httpsNodes.length === 0 && failures.length > 0) {
    throw new Error('node-maint 节点查询失败: ' + failures.join('; '))
  }
  // 兼容旧版 node-maint：没有 alive 过滤时会返回全部节点，不会为空；
  // 若 alive 过滤后为空，则明确回退一次未过滤查询（而不是把"没有已验证节点"误报成"没有节点"）。
  if (httpNodes.length === 0 && httpsNodes.length === 0) {
    httpNodes = await fetchOne('http', false, Math.min(limit, ROTATION_DISCOVERY_LIMIT))
    httpsNodes = await fetchOne('https', false, Math.min(limit, ROTATION_DISCOVERY_LIMIT))
  }

  const checked = new Set([...httpNodes, ...httpsNodes].map(endpointKey))
  let live = mergeLive(
    await checkNodeMaintNodes(httpNodes),
    await checkNodeMaintNodes(httpsNodes)
  )

  for (let attempt = 0; attempt < MAX_ROTATION_ATTEMPTS && live.length < MIN_LIVE_NODES; attempt++) {
    // 补轮要探测 node-maint 尚未标记存活的候选：只对 alive=1 的集合重复抽样，
    // 当 alive 只有几十个时永远补不到 100。随机 500 个原始候选做发现轮。
    const [extraHttp, extraHttps] = await Promise.all([
      fetchOne('http', false, Math.min(limit, ROTATION_DISCOVERY_LIMIT)),
      fetchOne('https', false, Math.min(limit, ROTATION_DISCOVERY_LIMIT))
    ])
    const extraNodes = [...extraHttp, ...extraHttps].filter((n) => {
      const key = endpointKey(n)
      if (checked.has(key)) return false
      checked.add(key)
      return true
    })
    if (extraNodes.length === 0) break
    live = mergeLive(live, await checkNodeMaintNodes(extraNodes))
  }

  return live.sort((a, b) => b.score - a.score)
}
