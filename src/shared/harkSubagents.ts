// Per-subagent progress for Hark run_subagent chips, shared by main and renderer
import { formatHarkWorkSummary, shortHarkDispatch, type HarkActiveWork } from './harkActivity'

/** Tool-call fields this module reads and writes. */
export interface HarkSubagentTool {
  dispatchId: string
  name: string
  status: string
  url?: string
  command?: string
  result?: string
  /** Current action line, without the "handle: " prefix. */
  detail?: string
  /** Subagent handle; Hark names it only on narration lines (lineHandle), so it is claimed there. */
  handle?: string
  isChildAgent?: boolean
  /** Recent specific steps, oldest first. */
  steps?: string[]
  /** Time of the last progress line, epoch ms. */
  stepAt?: number
  work?: HarkActiveWork
}

/** One narration line as it arrives on the sync stream. */
export interface HarkNarrationLine {
  text: string
  /** Hark's lineHandle, or the "handle: " prefix of the line. */
  handle: string | null
  /** True for generic class lines that carry a lineKey ("Using my computer"). */
  generic: boolean
  at?: number
}

export interface HarkToolView {
  id: string
  name: string
  toolType?: string
  status: 'running' | 'completed' | 'errored'
  summary?: string
  /** Latest specific step when the summary is a generic line. */
  lastStep?: string
  /** Lines shown when the chip is expanded. */
  details?: string[]
  stepAt?: number
}

const MAX_STEPS = 8
const HANDLE_PREFIX = /^([A-Za-z0-9][\w.-]{0,63}):\s+(.+)$/s
const RUNNING = /^(running|pending|active|started|waiting_for_input|awaiting_input)$/i
const FAILED = /^(failed|errored|error)$/i

export function isHarkSubagentTool(tool: Pick<HarkSubagentTool, 'name' | 'isChildAgent'>): boolean {
  return /^run_subagent$/i.test(tool.name) || tool.isChildAgent === true
}

/** Split "handle: text" when Hark did not send lineHandle separately. */
export function readNarrationLine(
  text: string,
  lineHandle: string | null,
  generic: boolean,
  at?: number
): HarkNarrationLine {
  const prefixed = HANDLE_PREFIX.exec(text)
  const handle = lineHandle || prefixed?.[1] || null
  const body =
    handle && text.toLowerCase().startsWith(handle.toLowerCase() + ':') ? text.slice(handle.length + 1).trim() : text
  return { text: body || text, handle, generic, ...(at !== undefined ? { at } : {}) }
}

/**
 * Index of the chip a narration line belongs to, and whether it claims a handle.
 * A new handle claims the first unclaimed subagent chip, running ones first, in
 * dispatch order; a line without a handle only binds when the message has one chip.
 */
export function findNarrationTool(
  tools: readonly HarkSubagentTool[],
  line: HarkNarrationLine
): { index: number; claim: boolean } {
  if (line.handle) {
    const handle = line.handle.toLowerCase()
    const owned = tools.findIndex((tool) => tool.handle?.toLowerCase() === handle)
    if (owned >= 0) return { index: owned, claim: false }
    const free = tools
      .map((tool, index) => ({ tool, index }))
      .filter(({ tool }) => isHarkSubagentTool(tool) && !tool.handle)
    const pick = free.find(({ tool }) => RUNNING.test(tool.status)) ?? free[0]
    if (pick) return { index: pick.index, claim: true }
    return { index: tools.length === 1 ? 0 : -1, claim: false }
  }
  return { index: tools.length === 1 ? 0 : -1, claim: false }
}

/** Write one narration line onto its chip; null when no chip owns it. */
export function applyNarrationToTools<T extends HarkSubagentTool>(
  tools: readonly T[],
  line: HarkNarrationLine
): T[] | null {
  const found = findNarrationTool(tools, line)
  if (found.index < 0) return null
  const out = [...tools]
  const index = found.claim ? found.index : moveOffFinishedChip(out, found.index)
  const claim = found.claim
  const tool = out[index]!
  const steps = tool.steps ?? []
  const nextSteps =
    line.generic || steps[steps.length - 1] === line.text ? steps : [...steps, line.text].slice(-MAX_STEPS)
  const next: T = {
    ...tool,
    detail: line.text,
    ...(claim && line.handle ? { handle: line.handle } : {}),
    ...(nextSteps.length ? { steps: nextSteps } : {}),
    ...(line.at !== undefined ? { stepAt: line.at } : {})
  }
  out[index] = next
  return out
}

/**
 * A handle still narrating on a finished chip was claimed by the wrong dispatch; Hark gives no
 * handle per dispatch. Swap its progress with the running chip that has been quiet longest.
 */
function moveOffFinishedChip<T extends HarkSubagentTool>(tools: T[], index: number): number {
  const tool = tools[index]!
  if (!tool.handle || RUNNING.test(tool.status)) return index
  let target = -1
  tools.forEach((other, i) => {
    if (i === index || !isHarkSubagentTool(other) || !RUNNING.test(other.status)) return
    if (target < 0 || (other.stepAt ?? 0) < (tools[target]!.stepAt ?? 0)) target = i
  })
  if (target < 0) return index
  const other = tools[target]!
  const progress = (from: HarkSubagentTool) => ({
    handle: from.handle,
    detail: from.detail,
    steps: from.steps,
    stepAt: from.stepAt
  })
  tools[target] = { ...other, ...progress(tool) }
  tools[index] = { ...tool, ...progress(other) }
  return target
}

function toolStatus(status: string): HarkToolView['status'] {
  return RUNNING.test(status) ? 'running' : FAILED.test(status) ? 'errored' : 'completed'
}

/** Chip view for one Hark tool call; message narration only fills a chip it provably owns. */
export function harkToolView(
  tool: HarkSubagentTool,
  message: { narration?: string | null; lastNarration?: string | null; toolCount: number }
): HarkToolView {
  const subagent = isHarkSubagentTool(tool)
  const messageNarration = message.narration?.trim() || message.lastNarration?.trim() || undefined
  const owned =
    messageNarration &&
    (message.toolCount === 1 ||
      (tool.handle && messageNarration.toLowerCase().startsWith(tool.handle.toLowerCase() + ':')))
      ? readNarrationLine(messageNarration, tool.handle ?? null, false).text
      : undefined
  const workLine = tool.work ? formatHarkWorkSummary(tool.work) : undefined
  const summary = tool.detail || owned || workLine || tool.url || tool.command || tool.result || undefined
  const steps = tool.steps ?? []
  const lastStep = steps[steps.length - 1]
  const details = [
    ...steps,
    ...(workLine && workLine !== summary ? [workLine] : []),
    ...(tool.url && tool.url !== summary ? [tool.url] : []),
    ...(tool.result && tool.result !== summary ? [tool.result.slice(0, 300)] : [])
  ]
  return {
    id: tool.dispatchId,
    name: subagent && tool.handle ? tool.handle : tool.name,
    ...(subagent ? { toolType: '子 Agent ' + shortHarkDispatch(tool.dispatchId) } : {}),
    status: toolStatus(tool.status),
    ...(summary ? { summary } : {}),
    ...(lastStep && lastStep !== summary ? { lastStep } : {}),
    ...(details.length ? { details } : {}),
    ...(tool.stepAt !== undefined ? { stepAt: tool.stepAt } : {})
  }
}
