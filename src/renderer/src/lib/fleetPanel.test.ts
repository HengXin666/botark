import { describe, expect, it } from 'vitest'
import {
  FLEET_TIER_OPTIONS,
  buildRunRequest,
  clampAdd,
  clampDelay,
  expansionSummary,
  targetAfterAdd,
  planHeadline,
  pro1RunSummary,
  mirrorIsOld,
  registerChannelView,
  stageTierText,
  tierSourceNotice,
  unmaterializedBots
} from './fleetPanel'
import { parseFleetPlan, parseFleetRunReply, parseFleetStatus, fleetPlanQuery } from '@shared/fleet'

const plan = (registerCount: number | null) =>
  parseFleetPlan({ ok: true, target_pro2: 17, register_count: registerCount, fuel_count: 35 }, 200)

const derived = (fields: Record<string, unknown>) =>
  parseFleetPlan({ ok: true, pro2_count: 16, derived_target_pro2: 18, inviter_have: 2, register_count: 35, ...fields }, 200)

describe('two field run payload', () => {
  it('sends only add and delay when the gateway reads add', () => {
    const request = buildRunRequest({ add: 3, delay: 40, plan: derived({}), planAddAware: true, dryRun: false })
    expect(request).toEqual({ add: 3, delay: 40, dry_run: false })
    expect('target_pro2' in request).toBe(false)
    expect('register_count' in request).toBe(false)
    expect('prefix' in request).toBe(false)
    expect('domains' in request).toBe(false)
  })

  it('spells out target and inviter when the gateway ignores add', () => {
    const request = buildRunRequest({
      add: 3,
      delay: 40,
      plan: derived({ pro2_count: 16, derived_target_pro2: undefined }),
      planAddAware: false,
      dryRun: false
    })
    expect(request.target_pro2).toBe(19)
    expect(request.inviter_count).toBe(5)
    expect(request.delay).toBe(40)
  })

  it('keeps only the two business fields in the add aware payload', () => {
    const request = buildRunRequest({ add: 3, delay: 40, plan: derived({}), planAddAware: true, dryRun: false })
    expect(Object.keys(request).sort()).toEqual(['add', 'delay', 'dry_run'])
  })

  it('falls back on the pool count when the plan has no derived one', () => {
    const plain = parseFleetPlan({ ok: true, pro2_count: 16, target_pro2: 17, inviter_have: 2 }, 200)
    const request = buildRunRequest({ add: 2, delay: 25, plan: plain, planAddAware: false, dryRun: false })
    expect(request.target_pro2).toBe(18)
    expect(request.inviter_count).toBe(4)
  })

  it('keeps add and delay inside the accepted range', () => {
    expect(clampAdd(0)).toBe(1)
    expect(clampAdd(999)).toBe(50)
    expect(clampAdd(Number.NaN)).toBe(1)
    expect(clampDelay(1)).toBe(5)
    expect(clampDelay(9999)).toBe(120)
    expect(clampDelay(25)).toBe(25)
  })
})

describe('target after add', () => {
  it('adds the delta to the current pool count, not the echoed default target', () => {
    const pooled = parseFleetPlan({ ok: true, pro2_count: 22, target_pro2: 17, inviter_have: 2 }, 200)
    expect(targetAfterAdd(pooled, 3)).toBe(25)
    const request = buildRunRequest({ add: 3, delay: 25, plan: pooled, planAddAware: false, dryRun: false })
    expect(request.target_pro2).toBe(25)
  })

  it('uses the derived target as is, because it already carries the delta', () => {
    const answered = parseFleetPlan({ ok: true, pro2_count: 17, derived_target_pro2: 20, inviter_have: 2 }, 200)
    expect(targetAfterAdd(answered, 3)).toBe(20)
    expect(expansionSummary(answered, 3)).toContain('目标 20')
    expect(expansionSummary(answered, 3)).not.toContain('目标 23')
  })

  it('survives a missing plan', () => {
    expect(targetAfterAdd(null, 3)).toBe(3)
    expect(() => expansionSummary(null, 3)).not.toThrow()
    expect(() => buildRunRequest({ add: 3, delay: 25, plan: null, planAddAware: false, dryRun: false })).not.toThrow()
  })
})

describe('expansion summary line', () => {
  it('says where Pro2 stands and how many accounts would be registered', () => {
    const line = expansionSummary(derived({ derived_target_pro2: undefined }), 2)
    expect(line).toContain('当前 Pro2 16 -> 目标 18')
    expect(line).toContain('本次将注册 35 个号')
  })

  it('says no registration is needed when the plan wants none', () => {
    expect(expansionSummary(derived({ register_count: 0 }), 1)).toContain('本次不需注册新号')
  })

  it('asks for a plan read before it can say anything', () => {
    expect(expansionSummary(null, 1)).toContain('还没读到网关计划')
  })
})

describe('plan headline wording', () => {
  it('names a zero register count as a skipped stage', () => {
    expect(planHeadline(plan(0))).toContain('注册 0 (网关会跳过注册段)')
    expect(planHeadline(plan(35))).toContain('注册 35')
    expect(planHeadline(plan(null))).not.toContain('注册')
  })
})

describe('regression: gateway fuel fallback shape', () => {
  it('parses a register stage whose total comes from the fallback', () => {
    const reply = parseFleetRunReply(
      {
        ok: true,
        job_id: 'j35',
        running: false,
        dry_run: true,
        stages: [
          {
            name: 'register',
            status: 'ok',
            success: 0,
            failed: 0,
            total: 35,
            error: '',
            detail: 'would register 35 accounts prefix=hkfz delay=25.0'
          }
        ]
      },
      200
    )
    expect(reply.stages[0]?.total).toBe(35)
    expect(reply.stages[0]?.detail).toBe('would register 35 accounts prefix=hkfz delay=25.0')
  })

  it('parses the explicit skip semantics for register_count 0', () => {
    const reply = parseFleetRunReply(
      {
        ok: true,
        job_id: 'j0',
        running: false,
        dry_run: true,
        stages: [
          {
            name: 'register',
            status: 'ok',
            success: 0,
            failed: 0,
            total: 0,
            error: '',
            detail: 'register_count is 0, would skip registering'
          }
        ]
      },
      200
    )
    expect(reply.stages[0]?.total).toBe(0)
    expect(reply.stages[0]?.detail).toContain('would skip registering')
  })
})

describe('register channel view', () => {
  const block = (fields: Record<string, unknown>) =>
    parseFleetPlan({ ok: true, register: fields }, 200).register

  it('reads the verdict the gateway reports', () => {
    expect(block({ verdict: 'running' })?.verdict).toBe('running')
    expect(block({ verdict: 'stopped' })?.verdict).toBe('stopped')
    expect(block({ verdict: 'unknown' })?.verdict).toBe('unknown')
  })

  it('keeps an unrecognised verdict empty instead of guessing one', () => {
    expect(block({ verdict: 'weird' })?.verdict).toBe('')
    expect(block({})?.verdict).toBe('')
  })

  it('shows a running batch as progress, never as a failure', () => {
    const view = registerChannelView(
      block({ verdict: 'running', running: true, ok: true, reason: '', last_job: '20261128-224119-740211' })
    )
    expect(view.tone).toBe('progress')
    expect(view.text).toContain('20261128-224119-740211')
    expect(view.text).toContain('不是故障')
  })

  it('shows a stopped batch as progress rather than a channel fault', () => {
    const view = registerChannelView(block({ verdict: 'stopped', running: false, ok: false, reason: '' }))
    expect(view.tone).toBe('progress')
    expect(view.text).toContain('已被手动停止')
    expect(view.text).toContain('不是通道故障')
  })

  it('shows the upstream text verbatim when the batch failed', () => {
    const raw = 'hkx@loliko.top ERROR URLError(SSLEOFError(8, \'[SSL: UNEXPECTED_EOF_WHILE_READING]\'))'
    const view = registerChannelView(block({ verdict: 'failed', ok: false, reason: raw }))
    expect(view.tone).toBe('failure')
    expect(view.text).toBe(raw)
  })

  it('says the upstream gave no text when a failed batch carries an empty reason', () => {
    const view = registerChannelView(block({ verdict: 'failed', ok: false, reason: '' }))
    expect(view.tone).toBe('failure')
    expect(view.text).toBe('上游未给出失败文本')
  })

  it('names an undecidable batch that carries a job id', () => {
    const view = registerChannelView(block({ verdict: 'unknown', ok: false, reason: '', last_job: '20261129-044540-1871d0' }))
    expect(view.tone).toBe('failure')
    expect(view.text).toContain('20261129-044540-1871d0')
    expect(view.text).not.toContain('register_channel_unknown')
  })

  it('stays hidden when an undecidable batch has no job id', () => {
    expect(registerChannelView(block({ verdict: 'unknown', ok: false, reason: '' })).tone).toBe('hidden')
  })

  it('stays hidden for a healthy channel', () => {
    expect(registerChannelView(block({ verdict: 'ok', ok: true, reason: '' })).tone).toBe('hidden')
    expect(registerChannelView(null)).toEqual({ tone: 'hidden', text: '' })
  })

  it('falls back to the flags when the gateway sends no verdict at all', () => {
    expect(registerChannelView(block({ running: true })).tone).toBe('progress')
    expect(registerChannelView(block({ reason: 'boom' }))).toEqual({ tone: 'failure', text: 'boom' })
    expect(registerChannelView(block({})).tone).toBe('hidden')
  })

  it('never surfaces an internal machine token as an upstream reason', () => {
    const view = registerChannelView(block({ verdict: 'unknown', reason: 'register_channel_unknown' }))
    expect(view.text).not.toContain('register_channel_unknown')
  })
})

describe('tier source notice', () => {
  const planWith = (fields: Record<string, unknown>) =>
    parseFleetPlan({ ok: true, pro2_count: 12, ...fields }, 200)

  it('says the tier counts are merged, not measured today', () => {
    const notice = tierSourceNotice(
      planWith({ tier_sources: { cache: 47, pool: 45, none: 3 }, quota: { source: 'cache+pool', age_s: 1125242.1 } })
    )
    expect(notice).toContain('缓存 47 / 池文件 45')
    expect(notice).toContain('无档位 3')
    expect(notice).toContain('不是当天实测')
    expect(notice).toContain('13 天前')
  })

  it('warns when the sampling time is unknown', () => {
    const notice = tierSourceNotice(planWith({ tier_sources: { cache: 1, pool: 1, none: 0 }, quota: null }))
    expect(notice).toContain('采样时间未知')
  })

  it('stays hidden when the gateway sends no tier sources', () => {
    expect(tierSourceNotice(planWith({}))).toBeNull()
  })

  it('does not call a fresh reading stale', () => {
    const notice = tierSourceNotice(
      planWith({ tier_sources: { cache: 95, pool: 0, none: 0 }, quota: { source: 'cache', age_s: 30 } })
    )
    expect(notice).toContain('30 秒前')
    expect(notice).toContain('读数较新')
    expect(notice).not.toContain('不是当天实测')
  })

  it('calls an old reading stale', () => {
    const notice = tierSourceNotice(
      planWith({ tier_sources: { cache: 95, pool: 0, none: 0 }, quota: { source: 'cache', age_s: 86400 * 2 } })
    )
    expect(notice).toContain('2 天前')
    expect(notice).toContain('不是当天实测')
  })
})

describe('stage tier text', () => {
  const stage = (tiers: unknown) => ({
    name: 'register',
    stage: 'register',
    status: 'ok' as const,
    success: 2,
    failed: 0,
    total: 2,
    error: '',
    detail: '',
    tiers: tiers as never
  })

  it('prints the measured split when tiers are available', () => {
    const text = stageTierText(
      stage({ pro2: 1, pro1: 1, failed: 0, unknown: 0, available: true })
    )
    expect(text).toBe('实测档位: Pro2 1 / Pro1 1')
  })

  it('never reads as zero successes when tiers are unavailable', () => {
    const text = stageTierText(stage({ pro2: null, pro1: null, failed: null, unknown: null, available: false }))
    expect(text).toBe('档位数据未产生 (不能据此判断成功数量)')
    expect(text).not.toContain('0')
  })

  it('has nothing to say when the stage carries no tiers', () => {
    expect(stageTierText(stage(null))).toBeNull()
  })

  it('shows failures that the tier split counted', () => {
    const text = stageTierText(stage({ pro2: 0, pro1: 0, failed: 3, unknown: 0, available: true }))
    expect(text).toContain('失败 3')
  })

  it('shows a registered free tier account instead of hiding it', () => {
    const text = stageTierText(stage({ pro2: 0, pro1: 0, skip: 3, failed: 0, unknown: 0, available: true }))
    expect(text).toContain('免费档 3')
    expect(text).toContain('不能当满血号用')
  })

  it('says nothing about the free tier when its count is missing', () => {
    const text = stageTierText(stage({ pro2: 1, pro1: 0, failed: 0, unknown: 0, available: true }))
    expect(text).toBe('实测档位: Pro2 1 / Pro1 0')
    expect(text).not.toContain('免费档')
  })

  it('hides a free tier count of zero', () => {
    const text = stageTierText(stage({ pro2: 2, pro1: 0, skip: 0, failed: 0, unknown: 0, available: true }))
    expect(text).toBe('实测档位: Pro2 2 / Pro1 0')
    expect(text).not.toContain('免费档')
  })
})

describe('old remote mirror', () => {
  const diff = (remoteAccounts: number, remoteBots: number) => ({
    local_accounts: 2,
    remote_accounts: remoteAccounts,
    remote_bots: remoteBots,
    local_only: [],
    remote_only: [],
    name_diff: [],
    group_diff: [],
    same: 2,
    ok: true,
    remote_groups: [],
    local_groups: []
  })

  it('calls an answer without counters an old mirror', () => {
    expect(mirrorIsOld(null)).toBe(true)
  })

  it('accepts an answer that carries counters', () => {
    const counts = {
      groupsCreated: 1,
      groupsRenamed: 0,
      botsMatched: 2,
      botsUpdated: 2,
      botsCreated: 0,
      botsUnmatched: 0
    }
    expect(mirrorIsOld(counts)).toBe(false)
  })

  it('counts the accounts that never became bots', () => {
    expect(unmaterializedBots(diff(95, 91))).toBe(4)
  })

  it('reports no shortfall when every account has a bot', () => {
    expect(unmaterializedBots(diff(2, 2))).toBe(0)
  })

  it('never reports a negative shortfall', () => {
    expect(unmaterializedBots(diff(2, 5))).toBe(0)
  })
})

describe('plan request carries add', () => {
  it('puts add in the plan query when the gateway reads it', () => {
    expect(fleetPlanQuery({ add: 4 })).toBe('add=4')
  })

  it('keeps the spelled out target for an instance without add', () => {
    const query = fleetPlanQuery({ target_pro2: 21, inviter_count: 5 })
    expect(query).toContain('target_pro2=21')
    expect(query).toContain('inviter_count=5')
    expect(query).not.toContain('add=')
  })

  it('passes the selected tier in the plan query', () => {
    expect(fleetPlanQuery({ add: 2, tier: 'pro1' })).toBe('add=2&tier=pro1')
    expect(fleetPlanQuery({ add: 2, tier: 'pro2' })).toBe('add=2&tier=pro2')
    expect(fleetPlanQuery({ add: 2 })).toBe('add=2')
  })
})

describe('tier selection', () => {
  it('offers Pro2 first and Pro1 second with the default on Pro2', () => {
    expect(FLEET_TIER_OPTIONS.map((option) => option.label)).toEqual(['Pro2 16M', 'Pro1 8M'])
    expect(FLEET_TIER_OPTIONS[0]?.value).toBe('pro2')
  })

  it('builds a pro1 run payload with add and tier only', () => {
    const request = buildRunRequest({ add: 2, delay: 25, plan: null, planAddAware: true, dryRun: false, tier: 'pro1' })
    expect(request).toEqual({ add: 2, tier: 'pro1', delay: 25, dry_run: false })
    expect('target_pro2' in request).toBe(false)
    expect('inviter_count' in request).toBe(false)
  })

  it('keeps the pro2 payload unchanged when no tier is passed', () => {
    const request = buildRunRequest({ add: 3, delay: 40, plan: null, planAddAware: true, dryRun: true })
    expect(request).toEqual({ add: 3, delay: 40, dry_run: true })
  })
})

describe('pro1 plan derivation', () => {
  const pro1Plan = () =>
    parseFleetPlan(
      { ok: true, tier: 'pro1', pro1_count: 91, pro2_count: 18, derived_target_pro1: 93, target_pro1: 93, register_count: 2, inviter_count: 0, inviter_gap: 0, new_inviers_needed: 0, fuel_count: 0, expected_pro2: 0, skip_count: 2 },
      200
    )

  it('reads the pro1 tier and its derived target', () => {
    const plan = pro1Plan()
    expect(plan.tier).toBe('pro1')
    expect(plan.derived_target_pro1).toBe(93)
    expect(plan.register_count).toBe(2)
    expect(plan.inviter_gap).toBe(0)
    expect(targetAfterAdd(plan, 2, 'pro1')).toBe(93)
  })

  it('summarizes a pro1 click as direct 8M registration with minutes', () => {
    const line = expansionSummary(pro1Plan(), 2, 'pro1', 25)
    expect(line).toBe('直接注册 2 个 8M 账号, 预计 1 分钟')
    expect(line).not.toContain('Pro2')
    expect(line).not.toContain('邀请')
  })

  it('headlines a pro1 plan without inviter or fuel rows', () => {
    const line = planHeadline(pro1Plan())
    expect(line).toContain('注册 2')
    expect(line).toContain('目标 Pro1 93')
    expect(line).not.toContain('燃料号')
    expect(line).not.toContain('邀请人缺口')
  })

  it('keeps the pro2 plan derivation and wording', () => {
    const plan = parseFleetPlan(
      {
        ok: true,
        tier: 'pro2',
        pro2_count: 16,
        derived_target_pro2: 18,
        register_count: 35,
        fuel_count: 35,
        expected_pro2: 2,
        inviter_gap: 2
      },
      200
    )
    expect(plan.tier).toBe('pro2')
    expect(targetAfterAdd(plan, 2, 'pro2')).toBe(18)
    expect(expansionSummary(plan, 2, 'pro2')).toContain('当前 Pro2 16 -> 目标 18')
    expect(expansionSummary(plan, 2, 'pro2')).toContain('本次将注册 35 个号')
    const line = planHeadline(plan)
    expect(line).toContain('燃料号 35')
    expect(line).toContain('预计 Pro2 2')
    expect(line).toContain('邀请人缺口 2')
  })
})

describe('pro1 run summary', () => {
  const status = (tier: 'pro1' | 'pro2', running: boolean, dryRun: boolean, success: number, total: number) =>
    parseFleetStatus(
      { ok: true, job_id: 'j1', running, dry_run: dryRun, tier, stages: [{ name: 'register', status: 'ok', success, failed: 0, total }] },
      200
    )

  it('names the registered pro1 count after a finished job', () => {
    expect(pro1RunSummary(status('pro1', false, false, 2, 2))).toBe('已注册 2 个 Pro1')
  })

  it('names the planned pro1 count on a dry run', () => {
    expect(pro1RunSummary(status('pro1', false, true, 0, 2))).toBe('预演: 将直接注册 2 个 Pro1 账号')
  })

  it('stays silent for a pro2 job', () => {
    expect(pro1RunSummary(status('pro2', false, false, 17, 17))).toBeNull()
  })
})
