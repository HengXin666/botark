import { app } from 'electron'
import { randomBytes } from 'node:crypto'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import * as http from 'node:http'
import { join } from 'node:path'

function log(msg: string, err?: unknown): void {
  if (err) console.warn(msg, err instanceof Error ? err.message : err)
  else console.warn(msg)
}

export interface MihomoNode {
  server: string
  port: number
  uuid: string
  tls: boolean
  servername: string
  network: 'ws' | 'tcp'
  wsPath: string
  wsHost: string
  realityPublicKey?: string
  realityShortId?: string
}

export interface ProxyRelayNode {
  mode: 'http' | 'socks5'
  host: string
  port: number
  username?: string
  password?: string
}

interface RelayAuth {
  username: string
  password: string
}

interface Inbound {
  name: string
  type: 'socks'
  port: number
  listen: string
  proxy: string
  users?: RelayAuth[]
}

/** Single local port shared by every upstream node through a mihomo load-balance group. */
export const LOAD_BALANCE_PORT = 18800
export const RELAY_PORT = 29800
const LOAD_BALANCE_GROUP = 'botark-load-balance'
const RELAY_GROUP = 'botark-relay-load-balance'
const START_TIMEOUT_MS = 8000
const READY_POLL_MS = 100
const PROBE_URL = 'http://www.gstatic.com/generate_204'
const CONTROLLER_SOCKET_NAME = 'controller.sock'
/** How often a load-balance upstream is health-checked; a dead node is skipped after this. */
const HEALTH_CHECK_INTERVAL_S = 60
const RELOAD_TIMEOUT_MS = 3000

let child: ChildProcess | null = null
let loadBalanceNodes: MihomoNode[] = []
let relayNodes: ProxyRelayNode[] = []
let relayAuthCache: RelayAuth | null = null
const controllerSecret = randomBytes(16).toString('hex')

function binaryPath(): string {
  const env = process.env['BOTARK_MIHOMO_BIN']
  if (env && existsSync(env)) return env
  const candidates = [
    join(app.getAppPath(), 'resources', 'mihomo'),
    join(process.resourcesPath || '', 'mihomo'),
    '/home/hx/.local/bin/mihomo',
    '/usr/local/bin/mihomo'
  ]
  for (const c of candidates) if (c && existsSync(c)) return c
  return 'mihomo'
}

function configDir(): string {
  const dir = join(app.getPath('userData'), 'mihomo')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

function controllerSocketPath(): string {
  return join(configDir(), CONTROLLER_SOCKET_NAME)
}

function relayAuthPath(): string {
  return join(configDir(), 'relay-auth.json')
}

/** Stable LAN listener credentials for the mobile proxy gateway. */
export function relayAuth(): RelayAuth {
  if (relayAuthCache) return relayAuthCache
  const file = relayAuthPath()
  try {
    if (existsSync(file)) {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<RelayAuth>
      if (parsed.username && parsed.password) {
        relayAuthCache = { username: parsed.username, password: parsed.password }
        return relayAuthCache
      }
    }
  } catch {
    /* regenerate below */
  }
  const generated: RelayAuth = {
    username: 'botark_' + randomBytes(4).toString('hex'),
    password: randomBytes(18).toString('base64url')
  }
  try {
    writeFileSync(file, JSON.stringify(generated), { encoding: 'utf8', mode: 0o600 })
  } catch {
    /* best effort; still usable in-memory */
  }
  relayAuthCache = generated
  return generated
}

function toProxy(node: MihomoNode, name: string): Record<string, unknown> {
  const p: Record<string, unknown> = {
    name,
    type: 'vless',
    server: node.server,
    port: node.port,
    uuid: node.uuid,
    tls: node.tls,
    servername: node.servername,
    'skip-cert-verify': true
  }
  if (node.realityPublicKey) {
    p['reality-opts'] = { 'public-key': node.realityPublicKey, 'short-id': node.realityShortId || '' }
    p['client-fingerprint'] = 'chrome'
  }
  if (node.network === 'ws') {
    p['network'] = 'ws'
    p['ws-opts'] = { path: node.wsPath || '/', headers: { Host: node.wsHost || node.servername } }
  } else {
    p['network'] = 'tcp'
  }
  return p
}

function toRelayProxy(node: ProxyRelayNode, name: string): Record<string, unknown> {
  const p: Record<string, unknown> = {
    name,
    type: node.mode,
    server: node.host,
    port: node.port
  }
  if (node.username) p['username'] = node.username
  if (node.password) p['password'] = node.password
  return p
}

function nodeKey(node: MihomoNode): string {
  return node.server + ':' + node.port + ':' + node.uuid
}

function dedupeNodes(nodes: MihomoNode[]): MihomoNode[] {
  const seen = new Set<string>()
  const out: MihomoNode[] = []
  for (const node of nodes) {
    const key = nodeKey(node)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(node)
  }
  return out
}

function relayKey(node: ProxyRelayNode): string {
  return [node.mode, node.username || '', node.host, node.port, node.password || ''].join('|')
}

function dedupeRelays(nodes: ProxyRelayNode[]): ProxyRelayNode[] {
  const seen = new Set<string>()
  const out: ProxyRelayNode[] = []
  for (const node of nodes) {
    const key = relayKey(node)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(node)
  }
  return out
}

/**
 * Pure config renderer (exported for tests). All upstream proxies sit in one
 * load-balance group behind one local SOCKS listener — a single local port
 * instead of one listener per upstream node.
 */
export function buildMihomoConfig(input?: {
  nodes?: MihomoNode[]
  relays?: ProxyRelayNode[]
  auth?: RelayAuth
  controllerSocket?: string
}): Record<string, unknown> {
  const nodes = input?.nodes ?? loadBalanceNodes
  const relays = input?.relays ?? relayNodes
  const auth = input?.auth
  const nodeProxies = nodes.map((node, index) => toProxy(node, 'n' + index))
  const relayProxies = relays.map((node, index) => toRelayProxy(node, 'r' + index))
  const groups: Array<Record<string, unknown>> = []
  if (nodeProxies.length > 0) {
    groups.push({
      name: LOAD_BALANCE_GROUP,
      type: 'load-balance',
      proxies: nodeProxies.map((p) => p['name']),
      strategy: 'round-robin',
      url: PROBE_URL,
      interval: HEALTH_CHECK_INTERVAL_S
    })
  }
  if (relayProxies.length > 0) {
    groups.push({
      name: RELAY_GROUP,
      type: 'load-balance',
      proxies: relayProxies.map((p) => p['name']),
      strategy: 'round-robin'
    })
  }
  const listeners: Inbound[] = []
  if (nodeProxies.length > 0) {
    listeners.push({
      name: 'lb-in',
      type: 'socks',
      port: LOAD_BALANCE_PORT,
      listen: '127.0.0.1',
      proxy: LOAD_BALANCE_GROUP
    })
  }
  if (relayProxies.length > 0) {
    listeners.push({
      name: 'relay-lb-in',
      type: 'socks',
      port: RELAY_PORT,
      listen: '0.0.0.0',
      proxy: RELAY_GROUP,
      users: [auth || relayAuth()]
    })
  }
  return {
    'mixed-port': 0,
    'allow-lan': true,
    mode: 'global',
    'log-level': 'silent',
    'external-controller-unix': input?.controllerSocket ?? controllerSocketPath(),
    secret: controllerSecret,
    proxies: [...nodeProxies, ...relayProxies],
    'proxy-groups': groups,
    listeners,
    rules: ['MATCH,DIRECT']
  }
}

function stopChild(): void {
  if (child && !child.killed) {
    try {
      child.kill('SIGTERM')
    } catch {
      /* already gone */
    }
  }
  child = null
}

function controllerPing(): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get({ socketPath: controllerSocketPath(), path: '/version', timeout: 800 }, (res) => {
      res.resume()
      res.on('end', () => resolve(res.statusCode === 200))
    })
    req.on('error', () => resolve(false))
    req.on('timeout', () => {
      req.destroy()
      resolve(false)
    })
  })
}

async function waitForReady(proc: ChildProcess): Promise<boolean> {
  const deadline = Date.now() + START_TIMEOUT_MS
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) return false
    if (await controllerPing()) return true
    await new Promise((resolve) => setTimeout(resolve, READY_POLL_MS))
  }
  return false
}

/**
 * Ask the running controller to reload its config in place. Unlike a process
 * restart this keeps every live socket (accounts on LOAD_BALANCE_PORT keep
 * their connection instead of losing it for up to START_TIMEOUT_MS).
 */
function reloadControllerConfig(cfgPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    const body = JSON.stringify({ path: cfgPath })
    const req = http.request(
      {
        socketPath: controllerSocketPath(),
        path: '/configs?force=true',
        method: 'PUT',
        timeout: RELOAD_TIMEOUT_MS,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          Authorization: 'Bearer ' + controllerSecret
        }
      },
      (res) => {
        res.resume()
        res.on('end', () => resolve(res.statusCode === 204 || res.statusCode === 200))
      }
    )
    req.on('error', () => resolve(false))
    req.on('timeout', () => {
      req.destroy()
      resolve(false)
    })
    req.end(body)
  })
}

async function writeAndRestart(): Promise<void> {
  const dir = configDir()
  const cfgPath = join(dir, 'config.json')
  writeFileSync(cfgPath, JSON.stringify(buildMihomoConfig({ auth: relayAuth() }), null, 2), 'utf8')
  if (child && !child.killed && child.exitCode === null && (await reloadControllerConfig(cfgPath))) {
    log('[mihomo] reloaded pid=' + (child.pid || 0) + ' nodes=' + loadBalanceNodes.length)
    return
  }
  stopChild()
  try {
    const sock = controllerSocketPath()
    if (existsSync(sock)) unlinkSync(sock)
  } catch {
    /* best effort: a stale socket must not block a restart */
  }
  const bin = binaryPath()
  const proc = spawn(bin, ['-d', dir, '-f', cfgPath], { stdio: 'ignore' })
  child = proc
  proc.on('error', (err) => log('[mihomo] spawn error', err))
  proc.on('exit', (code) => { if (code !== 0 && code !== null) log('[mihomo] exited code=' + code) })
  const ready = await waitForReady(proc)
  log('[mihomo] running pid=' + (proc.pid || 0) + ' nodes=' + loadBalanceNodes.length + ' port=' + (loadBalanceNodes.length ? LOAD_BALANCE_PORT : 0) + (ready ? '' : ' not-ready'))
}

/**
 * Replace the whole upstream node list with one load-balanced set and one
 * shared local SOCKS listener. Returns the listener port and each proxy name.
 */
export async function replaceLoadBalanceNodes(nodes: MihomoNode[]): Promise<{ port: number; names: string[] }> {
  loadBalanceNodes = dedupeNodes(nodes)
  await writeAndRestart()
  persistMihomoBindings()
  return { port: LOAD_BALANCE_PORT, names: loadBalanceNodes.map((_, index) => 'n' + index) }
}

/** Ask mihomo's controller to probe one proxy by name; resolves to its delay in ms. */
export function probeMihomoNodeDelay(name: string, timeoutMs = 8000): Promise<number | undefined> {
  return new Promise((resolve) => {
    if (!name) { resolve(undefined); return }
    const path = '/proxies/' + encodeURIComponent(name) + '/delay?timeout=' + Math.max(1000, Math.floor(timeoutMs)) + '&url=' + encodeURIComponent(PROBE_URL)
    const req = http.get({ socketPath: controllerSocketPath(), path, timeout: timeoutMs + 2000 }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => (body += chunk))
      res.on('end', () => {
        if (res.statusCode !== 200) { resolve(undefined); return }
        try {
          const delay = (JSON.parse(body) as { delay?: number }).delay
          resolve(typeof delay === 'number' && delay > 0 ? delay : undefined)
        } catch {
          resolve(undefined)
        }
      })
    })
    req.on('error', () => resolve(undefined))
    req.on('timeout', () => { req.destroy(); resolve(undefined) })
  })
}

/** Expose ALL mobile relay upstreams through ONE authenticated SOCKS listener. */
export async function ensureProxyRelays(nodes: ProxyRelayNode[]): Promise<number[]> {
  const next = dedupeRelays(nodes)
  const changed = JSON.stringify(next) !== JSON.stringify(relayNodes)
  relayNodes = next
  if (changed) await writeAndRestart()
  const port = next.length > 0 ? RELAY_PORT : 0
  return nodes.map(() => port)
}

/** Drop all node bindings and stop mihomo. */
export function resetMihomo(): void {
  loadBalanceNodes = []
  relayNodes = []
  stopChild()
  const cfgPath = join(configDir(), 'config.json')
  try {
    writeFileSync(cfgPath, JSON.stringify(buildMihomoConfig({ auth: relayAuth() }), null, 2), 'utf8')
  } catch {
    /* best effort */
  }
}

export function stopMihomo(): void {
  stopChild()
}

export function mihomoStatus(): { running: boolean; nodes: number; ports: string[] } {
  return { running: Boolean(child && !child.killed), nodes: loadBalanceNodes.length, ports: loadBalanceNodes.length > 0 ? [String(LOAD_BALANCE_PORT)] : [] }
}

interface LegacyBindingNode { port: number; node: MihomoNode }

/** Load node bindings persisted from a prior session and restart mihomo for them. */
export async function restoreMihomoFromFile(): Promise<void> {
  const f = join(configDir(), 'bindings.json')
  if (!existsSync(f)) return
  try {
    const parsed = JSON.parse(readFileSync(f, 'utf8')) as unknown
    let legacyPorts: number[] = []
    if (Array.isArray(parsed)) {
      const legacy = parsed as LegacyBindingNode[]
      legacyPorts = legacy.map((item) => item.port)
      loadBalanceNodes = dedupeNodes(legacy.map((item) => item.node))
    } else if (parsed && typeof parsed === 'object') {
      const record = parsed as { nodes?: unknown; relays?: unknown }
      const rawNodes = Array.isArray(record.nodes) ? record.nodes : []
      if (rawNodes.length > 0 && typeof rawNodes[0] === 'object' && rawNodes[0] !== null && 'node' in rawNodes[0]) {
        const legacy = rawNodes as LegacyBindingNode[]
        legacyPorts = legacy.map((item) => item.port)
        loadBalanceNodes = dedupeNodes(legacy.map((item) => item.node))
      } else {
        loadBalanceNodes = dedupeNodes(rawNodes as MihomoNode[])
      }
      if (legacyPorts.length === 0 && Array.isArray(record.relays)) {
        relayNodes = dedupeRelays(record.relays as ProxyRelayNode[])
      }
    }
    if (loadBalanceNodes.length > 0 || relayNodes.length > 0) await writeAndRestart()
    if (legacyPorts.length > 0) {
      try {
        const { migrateLegacyMihomoProxySettings } = await import('./accountProxy')
        const migrated = await migrateLegacyMihomoProxySettings(legacyPorts, LOAD_BALANCE_PORT)
        log('[mihomo] migrated legacy per-port bindings accounts=' + migrated.accounts + ' pool=' + migrated.pool)
      } catch (err) {
        log('[mihomo] legacy proxy migration failed', err)
      }
    }
    persistMihomoBindings()
  } catch (err) {
    log('[mihomo] restore failed', err)
  }
}

/** Persist current node bindings so they survive a restart. */
export function persistMihomoBindings(): void {
  const data = { version: 2, nodes: loadBalanceNodes, relays: relayNodes }
  try {
    writeFileSync(join(configDir(), 'bindings.json'), JSON.stringify(data), 'utf8')
  } catch (err) {
    log('[mihomo] persist failed', err)
  }
}
