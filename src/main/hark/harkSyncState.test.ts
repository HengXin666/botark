import { describe, expect, it } from 'vitest'
import { HarkConversationSyncState } from './harkClient'

describe('HarkConversationSyncState working status', () => {
  it('keeps the narration object from a live snapshot instead of dropping it', () => {
    const state = new HarkConversationSyncState()
    state.applyFrame(
      JSON.stringify({
        type: 'snapshot',
        data: {
          activeActivity: [],
          activeWork: [],
          narration: {
            line: '正在运行代码检查和测试。',
            live: true,
            visible: true,
            working: true,
            since: 1795607614426
          },
          messages: []
        }
      })
    )
    expect(state.narration).toBe('正在运行代码检查和测试。')
    expect(state.activityText()).toBe('正在运行代码检查和测试。')
    expect(state.isWorking()).toBe(true)
  })

  it('reads object narration from narration_update and message_update', () => {
    const state = new HarkConversationSyncState()
    state.applyFrame(
      JSON.stringify({ type: 'snapshot', data: { messages: [{ id: 'm1', role: 'assistant' }] } })
    )
    state.applyFrame(
      JSON.stringify({
        type: 'patches',
        data: [
          {
            op: 'message_update',
            id: 'm1',
            fields: { narration: { line: '正在读取界面组件代码。', visible: true } }
          },
          {
            op: 'narration_update',
            value: { line: '正在检查并更新前端依赖。', working: true, visible: true }
          }
        ]
      })
    )
    expect(state.narration).toBe('正在检查并更新前端依赖。')
    expect(state.messages.get('m1')?.narration).toBe('正在读取界面组件代码。')
    expect(state.isWorking()).toBe(true)
  })

  it('clears the status when narration becomes invisible or the turn completes', () => {
    const state = new HarkConversationSyncState()
    state.applyFrame(
      JSON.stringify({
        type: 'snapshot',
        data: { narration: { line: '工作中', working: true, visible: true }, messages: [] }
      })
    )
    state.applyFrame(
      JSON.stringify({
        type: 'patches',
        data: [{ op: 'narration_update', value: { line: '工作中', visible: false, working: false } }]
      })
    )
    expect(state.narration).toBeNull()
    expect(state.isWorking()).toBe(false)
  })

  it('does not treat completed work as active', () => {
    const state = new HarkConversationSyncState()
    state.applyFrame(
      JSON.stringify({
        type: 'patches',
        data: [
          { op: 'active_work_set', value: [{ dispatchId: 'd1', state: 'working' }] },
          { op: 'request_update', value: { state: 'completed' } }
        ]
      })
    )
    expect(state.requestState).toBe('completed')
    expect(state.activeWorkCount).toBe(0)
    expect(state.isWorking()).toBe(false)
  })

  it('keeps the last line when a status-only narration patch arrives', () => {
    const state = new HarkConversationSyncState()
    state.applyFrame(
      JSON.stringify({
        type: 'snapshot',
        data: {
          narration: { line: '检查服务连接状态。', working: true, visible: true },
          messages: []
        }
      })
    )
    state.applyFrame(
      JSON.stringify({
        type: 'patches',
        data: [{ op: 'narration_update', value: { working: true, live: true, visible: true } }]
      })
    )
    expect(state.narration).toBe('检查服务连接状态。')
    expect(state.isWorking()).toBe(true)
  })

  it('binds narration_update to the assistant message that owns the subagent', () => {
    const state = new HarkConversationSyncState()
    state.applyFrame(
      JSON.stringify({
        type: 'snapshot',
        data: { messages: [{ id: 'msg_sub', role: 'assistant' }] }
      })
    )
    state.applyFrame(
      JSON.stringify({
        type: 'patches',
        data: [
          {
            op: 'narration_update',
            value: {
              messageId: 'msg_sub',
              line: 'ux-entity-card: Now the Android component',
              working: true,
              visible: true
            }
          }
        ]
      })
    )
    expect(state.narrationMessageId).toBe('msg_sub')
    expect(state.messages.get('msg_sub')?.narration).toBe('ux-entity-card: Now the Android component')
    expect(state.messages.get('msg_sub')?.lastNarration).toBe('ux-entity-card: Now the Android component')
    expect(state.touchedMessage()?.id).toBe('msg_sub')
  })

  it('keeps the last narration when a message settles', () => {
    const state = new HarkConversationSyncState()
    state.applyFrame(
      JSON.stringify({
        type: 'snapshot',
        data: { messages: [{ id: 'msg_sub', role: 'assistant' }] }
      })
    )
    state.applyFrame(
      JSON.stringify({
        type: 'patches',
        data: [
          { op: 'narration_update', value: { messageId: 'msg_sub', line: '检查组件样式', working: true } },
          { op: 'message_update', id: 'msg_sub', fields: { isStreaming: false } }
        ]
      })
    )
    expect(state.messages.get('msg_sub')?.narration).toBeUndefined()
    expect(state.messages.get('msg_sub')?.lastNarration).toBe('检查组件样式')
  })

  it('binds snapshot narration to the running subagent message', () => {
    const state = new HarkConversationSyncState()
    state.applyFrame(
      JSON.stringify({
        type: 'snapshot',
        shape: 'records',
        data: {
          narration: { messageId: 'msg_sub', line: 'Now the Android component', working: true },
          messages: {
            msg_sub: {
              id: 'msg_sub',
              role: 'assistant',
              content: '',
              toolCalls: [{ dispatchId: 'dispatch_sub', toolName: 'run_subagent', status: 'running' }]
            }
          }
        }
      })
    )
    const msg = state.messages.get('msg_sub')
    expect(msg?.narration).toBe('Now the Android component')
    expect(msg?.toolCalls?.[0]?.detail).toBe('Now the Android component')
  })

  it('tracks all messages changed by one batch', () => {
    const state = new HarkConversationSyncState()
    state.applyFrame(
      JSON.stringify({
        type: 'snapshot',
        data: {
          messages: [
            { id: 'm1', role: 'assistant', toolCalls: [{ dispatchId: 'd1', toolName: 'run_subagent', status: 'running' }] },
            { id: 'm2', role: 'assistant', toolCalls: [{ dispatchId: 'd2', toolName: 'run_subagent', status: 'running' }] }
          ]
        }
      })
    )
    state.applyFrame(
      JSON.stringify({
        type: 'patches',
        data: [
          { op: 'narration_update', value: { messageId: 'm1', line: '子任务一进行中', working: true } },
          { op: 'tool_update', id: 'm2', dispatchId: 'd2', fields: { status: 'completed' } }
        ]
      })
    )
    expect(state.touchedMessages().map((m) => m.id).sort()).toEqual(['m1', 'm2'])
  })

  it('attaches active_work entries to the matching tool chips', () => {
    const state = new HarkConversationSyncState()
    state.applyFrame(
      JSON.stringify({
        type: 'snapshot',
        shape: 'records',
        data: {
          messages: {
            m1: {
              id: 'm1',
              role: 'assistant',
              toolCalls: [
                { dispatchId: 'd1', toolName: 'run_subagent', status: 'running' },
                { dispatchId: 'd2', toolName: 'run_subagent', status: 'running' }
              ]
            }
          },
          activeWork: [
            { dispatchId: 'd1', messageId: 'm1', domain: 'helpers', state: 'working', lastEventAt: 1796909058554 },
            { dispatchId: 'd2', messageId: 'm1', domain: 'helpers', state: 'waiting', lastEventAt: 1796909118554 }
          ]
        }
      })
    )
    const tools = state.messages.get('m1')?.toolCalls ?? []
    expect(state.activeWork).toHaveLength(2)
    expect(tools[0]?.work).toMatchObject({ dispatchId: 'd1', state: 'working', domain: 'helpers' })
    expect(tools[1]?.work).toMatchObject({ dispatchId: 'd2', state: 'waiting' })
    expect(state.changedMessageIds.has('m1')).toBe(true)
  })

  it('clears work chips when active_work drops a dispatch', () => {
    const state = new HarkConversationSyncState()
    state.applyFrame(
      JSON.stringify({
        type: 'snapshot',
        shape: 'records',
        data: {
          messages: { m1: { id: 'm1', role: 'assistant', toolCalls: [{ dispatchId: 'd1', toolName: 'run_subagent', status: 'running' }] } },
          activeWork: [{ dispatchId: 'd1', messageId: 'm1', domain: 'helpers', state: 'working' }]
        }
      })
    )
    expect(state.messages.get('m1')?.toolCalls?.[0]?.work).toBeTruthy()
    state.applyFrame(JSON.stringify({ type: 'patches', data: [{ op: 'active_work_set', value: [] }] }))
    expect(state.activeWork).toEqual([])
    expect(state.messages.get('m1')?.toolCalls?.[0]?.work).toBeUndefined()
  })

  it('tracks per-tool progress from tool_add', () => {
    const state = new HarkConversationSyncState()
    state.applyFrame(
      JSON.stringify({
        type: 'snapshot',
        data: { messages: [{ id: 'msg_sub', role: 'assistant' }] }
      })
    )
    state.applyFrame(
      JSON.stringify({
        type: 'patches',
        data: [
          {
            op: 'tool_add',
            id: 'msg_sub',
            value: {
              dispatchId: 'dispatch_sub',
              toolName: 'run_subagent',
              status: 'running',
              handle: 'ux-entity-card',
              progress: { text: 'Now the Android component' }
            }
          }
        ]
      })
    )
    const tool = state.messages.get('msg_sub')?.toolCalls?.[0]
    expect(tool?.detail).toBe('Now the Android component')
    expect(tool?.handle).toBe('ux-entity-card')
    expect(state.touchedMessageId).toBe('msg_sub')
  })

  it('applies message-scoped agent activity panel patches', () => {
    const state = new HarkConversationSyncState()
    state.applyFrame(
      JSON.stringify({
        type: 'snapshot',
        data: { messages: [{ id: 'msg_sub', role: 'assistant' }] }
      })
    )
    state.applyFrame(
      JSON.stringify({
        type: 'patches',
        data: [
          {
            op: 'panel_add',
            id: 'msg_sub',
            value: {
              dispatchId: 'dispatch_child',
              kind: 'browser',
              status: 'running',
              title: '打开编辑器'
            }
          },
          {
            op: 'panel_update',
            dispatchId: 'dispatch_child',
            id: 'msg_sub',
            fields: { status: 'completed', title: '编辑器已打开' }
          }
        ]
      })
    )
    const tool = state.messages.get('msg_sub')?.toolCalls?.[0]
    expect(tool?.dispatchId).toBe('dispatch_child')
    expect(tool?.status).toBe('completed')
    expect(tool?.detail).toBe('编辑器已打开')
  })

  it('keeps live progress for every subagent of one message, not only the newest', () => {
    const state = new HarkConversationSyncState()
    const sub = (dispatchId: string, status: string) => ({ dispatchId, toolName: 'run_subagent', input: {}, status })
    state.applyFrame(
      JSON.stringify({
        type: 'snapshot',
        shape: 'records',
        data: {
          log: [{ id: 'm1' }],
          messages: {
            m1: { id: 'm1', role: 'assistant', content: '', toolCalls: [sub('tu_A', 'running'), sub('tu_B', 'running'), sub('tu_C', 'pending')] }
          }
        }
      })
    )
    const line = (handle: string, text: string, since: number, lineKey?: string) => ({
      op: 'narration_update',
      value: { line: handle + ': ' + text, lineHandle: handle, ...(lineKey ? { lineKey } : {}), messageId: 'm1', since, visible: true, working: true }
    })
    state.applyFrame(
      JSON.stringify({
        type: 'patches',
        data: [
          line('docs-org', '正在读取项目文档和规则。', 1),
          line('fix-gate', '正在检查代码仓库状态。', 2),
          line('ux-pass', '正在查看界面截图。', 3),
          { op: 'tool_update', id: 'm1', dispatchId: 'tu_C', fields: { status: 'completed' } },
          line('docs-org', '正在使用我的电脑', 4, 'narration.shell.command'),
          line('fix-gate', '正在运行类型检查。', 5),
          { op: 'narration_update', value: { line: '正在等待专家', lineKey: 'narration.helpers.wait_for_helpers', messageId: 'm1', visible: true, working: true } }
        ]
      })
    )
    const tools = state.messages.get('m1')?.toolCalls ?? []
    expect(tools.map((tool) => [tool.handle, tool.status, tool.detail])).toEqual([
      ['docs-org', 'running', '正在使用我的电脑'],
      ['fix-gate', 'running', '正在运行类型检查。'],
      ['ux-pass', 'completed', '正在查看界面截图。']
    ])
    expect(tools[0]?.steps).toEqual(['正在读取项目文档和规则。'])
    expect(tools[1]?.steps).toEqual(['正在检查代码仓库状态。', '正在运行类型检查。'])
    expect(state.messages.get('m1')?.narration).toBe('正在等待专家')
  })

  it('keeps each subagent progress across a reconnect snapshot', () => {
    const state = new HarkConversationSyncState()
    const snapshot = (narration?: Record<string, unknown>) =>
      JSON.stringify({
        type: 'snapshot',
        data: {
          ...(narration ? { narration } : {}),
          messages: [
            {
              id: 'm1',
              role: 'assistant',
              toolCalls: [
                { dispatchId: 'tu_A', toolName: 'run_subagent', status: 'running' },
                { dispatchId: 'tu_B', toolName: 'run_subagent', status: 'running' }
              ]
            }
          ]
        }
      })
    state.applyFrame(snapshot())
    state.applyFrame(
      JSON.stringify({
        type: 'patches',
        data: [
          { op: 'narration_update', value: { line: 'a: 正在读取文件内容。', lineHandle: 'a', messageId: 'm1' } },
          { op: 'narration_update', value: { line: 'b: 正在检查运行数据。', lineHandle: 'b', messageId: 'm1' } }
        ]
      })
    )
    state.applyFrame(snapshot({ line: 'b: 正在运行数据检查。', lineHandle: 'b', messageId: 'm1', working: true }))
    const tools = state.messages.get('m1')?.toolCalls ?? []
    expect(tools.map((tool) => [tool.handle, tool.detail])).toEqual([
      ['a', '正在读取文件内容。'],
      ['b', '正在运行数据检查。']
    ])
  })
})
