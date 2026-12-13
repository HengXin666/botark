import { describe, expect, it } from 'vitest'
import { applyNarrationToTools, harkToolView, readNarrationLine, type HarkSubagentTool } from './harkSubagents'

const subagents = (): HarkSubagentTool[] => [
  { dispatchId: 'tu_AAAAAA', name: 'run_subagent', status: 'running' },
  { dispatchId: 'tu_BBBBBB', name: 'run_subagent', status: 'running' }
]

describe('readNarrationLine', () => {
  it('takes the handle from lineHandle and strips it from the text', () => {
    expect(readNarrationLine('docs-org: 正在检查项目文件。', 'docs-org', false)).toEqual({
      text: '正在检查项目文件。',
      handle: 'docs-org',
      generic: false
    })
  })

  it('reads a "handle: " prefix when lineHandle is missing', () => {
    expect(readNarrationLine('fix-gate: 正在运行类型检查。', null, false).handle).toBe('fix-gate')
  })

  it('leaves a plain line without a handle', () => {
    expect(readNarrationLine('正在等待专家', null, true)).toEqual({ text: '正在等待专家', handle: null, generic: true })
  })
})

describe('applyNarrationToTools', () => {
  it('gives each handle its own chip so older subagents keep updating', () => {
    let tools = subagents()
    tools = applyNarrationToTools(tools, readNarrationLine('docs-org: 正在读取项目文档。', 'docs-org', false, 1))!
    tools = applyNarrationToTools(tools, readNarrationLine('fix-gate: 正在检查代码仓库状态。', 'fix-gate', false, 2))!
    tools = applyNarrationToTools(tools, readNarrationLine('docs-org: 正在打包文档文件。', 'docs-org', false, 3))!
    expect(tools.map((tool) => [tool.handle, tool.detail])).toEqual([
      ['docs-org', '正在打包文档文件。'],
      ['fix-gate', '正在检查代码仓库状态。']
    ])
    expect(tools[0]?.steps).toEqual(['正在读取项目文档。', '正在打包文档文件。'])
    expect(tools[0]?.stepAt).toBe(3)
  })

  it('keeps generic lines out of the step history', () => {
    let tools = subagents().slice(0, 1)
    tools = applyNarrationToTools(tools, readNarrationLine('a: 正在检查代码变更。', 'a', false))!
    tools = applyNarrationToTools(tools, readNarrationLine('a: 正在使用我的电脑', 'a', true))!
    expect(tools[0]?.detail).toBe('正在使用我的电脑')
    expect(tools[0]?.steps).toEqual(['正在检查代码变更。'])
  })

  it('does not paint a handle-less line onto a chip of a multi-subagent message', () => {
    expect(applyNarrationToTools(subagents(), readNarrationLine('正在等待专家', null, true))).toBeNull()
  })

  it('claims running chips before finished ones', () => {
    const tools: HarkSubagentTool[] = [
      { dispatchId: 'd1', name: 'run_subagent', status: 'completed' },
      { dispatchId: 'd2', name: 'run_subagent', status: 'running' }
    ]
    const next = applyNarrationToTools(tools, readNarrationLine('late: 正在查看', 'late', false))!
    expect(next[1]?.handle).toBe('late')
    expect(next[0]?.handle).toBeUndefined()
  })
})

describe('harkToolView', () => {
  it('names the chip by its handle and shows the last specific step under a generic line', () => {
    const view = harkToolView(
      {
        dispatchId: 'tu_AAAAAA',
        name: 'run_subagent',
        status: 'running',
        handle: 'docs-org',
        detail: '正在使用我的电脑',
        steps: ['正在读取项目文档。', '正在打包文档文件。'],
        stepAt: 5
      },
      { toolCount: 3 }
    )
    expect(view).toMatchObject({
      name: 'docs-org',
      toolType: '子 Agent AAAAAA',
      status: 'running',
      summary: '正在使用我的电脑',
      lastStep: '正在打包文档文件。',
      details: ['正在读取项目文档。', '正在打包文档文件。'],
      stepAt: 5
    })
  })

  it('keeps a finished subagent showing what it did', () => {
    const view = harkToolView(
      {
        dispatchId: 'd',
        name: 'run_subagent',
        status: 'completed',
        handle: 'a',
        detail: '正在创建合并请求。',
        steps: ['正在创建合并请求。']
      },
      { toolCount: 2 }
    )
    expect(view.status).toBe('completed')
    expect(view.summary).toBe('正在创建合并请求。')
    expect(view.lastStep).toBeUndefined()
  })

  it('does not lend the message narration to a chip that does not own it', () => {
    const view = harkToolView(
      { dispatchId: 'd', name: 'run_subagent', status: 'running', handle: 'b' },
      { narration: 'a: 正在读取', toolCount: 2 }
    )
    expect(view.summary).toBeUndefined()
  })

  it('moves a handle off a finished chip it was wrongly claimed onto', () => {
    let tools: HarkSubagentTool[] = [
      { dispatchId: 'd1', name: 'run_subagent', status: 'running' },
      { dispatchId: 'd2', name: 'run_subagent', status: 'running' }
    ]
    tools = applyNarrationToTools(tools, readNarrationLine('ux: 正在比对', 'ux', false, 1))!
    tools = applyNarrationToTools(tools, readNarrationLine('fix: 正在检查', 'fix', false, 2))!
    tools[1] = { ...tools[1]!, status: 'completed' }
    tools = applyNarrationToTools(tools, readNarrationLine('fix: 正在运行类型检查。', 'fix', false, 3))!
    expect(tools.map((tool) => [tool.dispatchId, tool.status, tool.handle])).toEqual([
      ['d1', 'running', 'fix'],
      ['d2', 'completed', 'ux']
    ])
    expect(tools[1]?.detail).toBe('正在比对')
  })
})
