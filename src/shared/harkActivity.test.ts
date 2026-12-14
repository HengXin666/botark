import { describe, expect, it } from 'vitest'
import {
  formatHarkWorkSummary,
  parseHarkActiveActivity,
  parseHarkNarration,
  readHarkActiveWork,
  readHarkNarrationState
} from './harkActivity'

describe('Hark activity normalization', () => {
  it('reads the object narration emitted by a live Hark snapshot', () => {
    expect(
      parseHarkNarration({
        line: '正在运行代码检查和测试。',
        live: true,
        visible: true,
        working: true,
        since: 1795607614426
      })
    ).toEqual({ text: '正在运行代码检查和测试。', visible: true, working: true })
  })

  it('keeps lineArgs distinct and hides invisible lines', () => {
    expect(
      parseHarkNarration({ line: '检查文件', lineArgs: { path: '/tmp/a.ts' }, working: true })
    ).toEqual({ text: '检查文件 path=/tmp/a.ts', visible: true, working: true })
    expect(parseHarkNarration({ line: '进行中', visible: false, working: true })).toBeNull()
  })

  it('accepts legacy string narration', () => {
    expect(parseHarkNarration('检查服务连接状态。')).toEqual({
      text: '检查服务连接状态。',
      visible: true,
      working: null
    })
  })

  it('keeps the owning message id for per-subagent progress', () => {
    expect(
      readHarkNarrationState({
        messageId: 'msg_sub',
        line: 'ux-entity-card: Now the Android component',
        lineHandle: 'ux-entity-card',
        lineKey: 'narration.shell.command',
        since: 7,
        working: true,
        visible: true
      })
    ).toEqual({
      text: 'ux-entity-card: Now the Android component',
      visible: true,
      working: true,
      messageId: 'msg_sub',
      handle: 'ux-entity-card',
      generic: true,
      at: 7
    })
  })

  it('normalizes activeActivity arrays and objects', () => {
    expect(parseHarkActiveActivity([])).toBeNull()
    expect(parseHarkActiveActivity([{ label: '检查服务连接状态。' }])).toBe('检查服务连接状态。')
    expect(parseHarkActiveActivity({ type: 'shell' })).toBe('shell')
  })

  it('reads one active_work entry per running dispatch', () => {
    expect(
      readHarkActiveWork([
        { dispatchId: 'd1', messageId: 'm1', domain: 'helpers', state: 'working', lastEventAt: 1796909058554 },
        { dispatch_id: 'd2', message_id: 'm2', state: 'waiting', last_event_at_ms: 1796909118554 }
      ])
    ).toEqual([
      { dispatchId: 'd1', messageId: 'm1', domain: 'helpers', state: 'working', lastEventAt: 1796909058554 },
      { dispatchId: 'd2', messageId: 'm2', state: 'waiting', lastEventAt: 1796909118554 }
    ])
  })

  it('formats a distinct work line without repeating the chip title', () => {
    const line = formatHarkWorkSummary({
      dispatchId: 'd1',
      domain: 'helpers',
      state: 'working',
      lastEventAt: 1796909058554
    })
    expect(line).toContain('最近活动')
    expect(line).not.toContain('运行中')
    expect(formatHarkWorkSummary({ dispatchId: 'd2', state: 'waiting' })).toBe('等待你处理')
  })
})
