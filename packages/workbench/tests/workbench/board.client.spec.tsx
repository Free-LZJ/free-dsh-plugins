// @vitest-environment jsdom
/**
 * 看板：一个任务一条链，一条链坐一列。
 *
 * 这一层钉住的是**分座位与分组判断**，不是像素：座位只由两根轴推出来——引擎写的
 * `phase`（排队 / 执行 / 等待 / 收场）和人写的 `handling`（没看过 / 看过 / 推迟 /
 * 收起）。还在跑的永远在「在途」，不看人有没有收起过它；配置或缺少信息这类只有人
 * 能解开的失败回到「要我处理」。
 *
 * @module @dsh-workbench/tests/workbench/board
 */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { zh, type Translate } from '../../src/client/locales.ts'
import {
  BoardPage, BoardView, buildTasks, dimensionLabel, groupArchived, kindLabel, remedyOf, zoneOf,
  type BoardFace, type BoardSource,
} from '../../src/client/workbench/board.tsx'
import type { FailureKind, Handling, RunPhase, Task, TaskNodeRecord, TaskProgress } from '../../src/protocol.ts'

/** The Chinese dictionary as a translate seat. */
const t: Translate = ((key: string, params?: Record<string, string | number>) => {
  const template = (zh as unknown as Record<string, string>)[key] ?? key
  return params === undefined
    ? template
    : template.replace(/\{(\w+)\}/gu, (_match, name: string) => String(params[name] ?? ''))
}) as Translate

/** 一个动作节点，按旧测试的写法给。 */
interface ActionLike {
  readonly kind: string
  readonly ok: boolean
  readonly detail: string
  readonly sessionId?: string
  readonly failure?: FailureKind
}

const AT = '2026-11-06T10:00:00.000Z'

/** 旧名字到新相位的映射：用例仍在说「这条跑没跑成」，这里翻译成一轮的处境。 */
function phaseOf(status: 'running' | 'done' | 'partial' | 'failed' | 'suspended' | 'undone' | 'skipped', failure: FailureKind): RunPhase {
  switch (status) {
    case 'running': return { phase: 'running', startedAt: AT }
    case 'suspended':
      return {
        phase: 'waiting',
        since: AT,
        wait: { on: 'session', token: 'session:s-1', sessionId: 's-1', detail: '等会话 s-1 干完' },
      }
    case 'done': return { phase: 'settled', at: AT, outcome: { kind: 'succeeded' } }
    case 'skipped': return { phase: 'settled', at: AT, outcome: { kind: 'skipped', reason: '不用管' } }
    case 'undone': return { phase: 'settled', at: AT, outcome: { kind: 'abandoned', by: 'human', reason: '人取消（历史记录）' } }
    default:
      return {
        phase: 'settled',
        at: AT,
        outcome: { kind: 'failed', failure: { kind: failure, node: 'notify', message: '没发出去' } },
      }
  }
}

/** 一个任务；`actions` 会被转成链上的动作节点。 */
function task(input: {
  readonly id: string
  readonly title?: string
  readonly key?: string
  readonly connector?: string
  readonly at?: string
  readonly updatedAt?: string
  readonly status?: 'running' | 'done' | 'partial' | 'failed' | 'suspended' | 'undone' | 'skipped'
  readonly failure?: FailureKind
  readonly closed?: boolean
  readonly seen?: boolean
  readonly snoozedUntil?: string
  readonly nodes?: readonly TaskNodeRecord[]
  readonly actions?: readonly ActionLike[]
  readonly progress?: TaskProgress
  readonly phase?: RunPhase
  readonly handling?: Handling
  readonly activeRunId?: string
}): Task {
  const nodes: TaskNodeRecord[] = input.nodes === undefined
    ? [
        { id: `${input.id}:trigger`, kind: 'trigger', at: input.at ?? AT, ok: true, detail: '收到' },
        {
          id: `${input.id}:rule`,
          kind: 'rule',
          at: input.at ?? AT,
          ok: true,
          detail: 'Jira bug',
          data: { ruleId: 'jira-bug', ruleName: 'Jira bug', label: 'bug' },
        },
        ...(input.actions ?? []).map((action, index) => ({
          id: `${input.id}:${String(index)}`,
          kind: action.kind,
          at: input.at ?? AT,
          ok: action.ok,
          detail: action.detail,
          actionIndex: index,
          ...(action.sessionId === undefined ? {} : { sessionId: action.sessionId }),
          ...(action.failure === undefined ? {} : { failure: action.failure }),
        })),
      ]
    : [...input.nodes]
  const failure = input.failure ?? input.actions?.find(action => action.failure !== undefined)?.failure ?? 'internal'
  const handling: Handling = input.handling
    ?? (input.closed === true
      ? { kind: 'closed', at: AT, by: 'human' }
      : input.snoozedUntil !== undefined
        ? { kind: 'snoozed', at: AT, until: input.snoozedUntil }
        : input.seen === true
          ? { kind: 'seen', at: AT }
          : { kind: 'unseen' })
  return {
    id: input.id,
    connector: input.connector ?? 'mail',
    triggerId: 'mail:new',
    key: input.key ?? 'mail:acc-1:INBOX:42',
    title: input.title ?? 'PROJ-1 崩了',
    at: input.at ?? AT,
    updatedAt: input.updatedAt ?? AT,
    phase: input.phase ?? phaseOf(input.status ?? 'done', failure),
    handling,
    nodes,
    event: { type: 'mail.received', source: 'mail', payload: {} },
    vars: {},
    ...(input.progress === undefined ? {} : { progress: input.progress }),
    ...(input.activeRunId === undefined ? {} : { activeRunId: input.activeRunId }),
  }
}

/** 一份什么也不变的快照：用例不关心订阅时用它。 */
function still(tasks: readonly Task[] = []): BoardFace['source'] {
  return { getSnapshot: () => tasks, subscribe: () => () => {} }
}

/** A face whose only job is to answer what the view asks while rendering. */
function face(overrides: Partial<BoardFace> = {}): BoardFace {
  return {
    source: still(),
    markSeen: async () => ({ ok: true }),
    snooze: async () => ({ ok: true }),
    close: async () => ({ ok: true }),
    reopen: async () => ({ ok: true }),
    cancel: async () => ({ ok: true }),
    retry: async () => ({ ok: true }),
    openRules: () => {},
    flow: async () => ({ flows: [], bands: {}, nodeTypes: [] }),
    openTaskLabel: () => undefined,
    jumpTo: () => ({ ok: false }),
    ...overrides,
  }
}

afterEach(() => { cleanup() })

describe('一个任务一条链', () => {
  it('链就是任务自己的节点，按发生顺序', () => {
    const one = task({ id: 't1', actions: [{ kind: 'markRead', ok: true, detail: '已标记为已读' }] })
    const tasks = buildTasks([one], Date.now(), t)
    expect(tasks).toHaveLength(1)
    // 触发 + 规则 + 动作。
    expect(tasks[0]?.steps.map(step => step.kind)).toEqual(['trigger', 'rule', 'markRead'])
    expect(tasks[0]?.tasks).toHaveLength(1)
  })

  it('两个任务就是两张卡，Host 负责把同一件事合并成一条', () => {
    const one = task({ id: 't1' })
    const two = task({ id: 't2', title: '另一封', key: 'mail:acc-1:INBOX:43' })
    expect(buildTasks([one, two], Date.now(), t)).toHaveLength(2)
  })
})

describe('任务坐哪一列', () => {
  it('配置类失败回到「要我处理」：只有人能改', () => {
    const failed = task({ id: 't1', status: 'failed', failure: 'config' })
    expect(zoneOf(failed, Date.now())).toBe('act')
    expect(buildTasks([failed], Date.now(), t)[0]?.failed).toBe(true)
  })

  it('缺信息的失败也回到「要我处理」', () => {
    expect(zoneOf(task({ id: 't1', status: 'failed', failure: 'input' }), Date.now())).toBe('act')
  })

  it('碰巧没成的失败先放进「待一看」，看过就算收场', () => {
    expect(zoneOf(task({ id: 't1', status: 'failed', failure: 'transient' }), Date.now())).toBe('fresh')
    expect(zoneOf(task({ id: 't1', status: 'failed', failure: 'transient', seen: true }), Date.now())).toBe('done')
  })

  it('还在跑的就在「在途」，人收起过它也照样出现', () => {
    // 老病根：收起一次之后重试跑起来的东西再也不出现。在途优先于处理状态。
    const running = task({ id: 't1', status: 'running', closed: true })
    expect(zoneOf(running, Date.now())).toBe('live')
  })

  it('排队中的也算在途', () => {
    const queued = task({ id: 't1', phase: { phase: 'queued' } })
    expect(zoneOf(queued, Date.now())).toBe('live')
  })

  it('等人在答的落「要我处理」，等别的东西的落「在途」', () => {
    const forHuman = task({
      id: 'human',
      phase: { phase: 'waiting', since: AT, wait: { on: 'human', token: 'human:n1', nodeId: 'n1', question: '这封要不要回？', detail: '这封要不要回？' } },
    })
    expect(zoneOf(forHuman, Date.now())).toBe('act')
    expect(zoneOf(task({ id: 'live', status: 'suspended' }), Date.now())).toBe('live')
  })

  it('没看过的收场进「待一看」，看过的进「已收」', () => {
    expect(zoneOf(task({ id: 't1', status: 'done' }), Date.now())).toBe('fresh')
    expect(zoneOf(task({ id: 't1', status: 'done', seen: true }), Date.now())).toBe('done')
  })

  it('收起过的进「已收」，点「放回来」才回列', () => {
    expect(zoneOf(task({ id: 't1', status: 'done', closed: true }), Date.now())).toBe('done')
  })

  it('推迟没到点不占任何一列，到点自动回「待一看」', () => {
    const now = Date.parse(AT)
    const later = task({ id: 't1', status: 'done', snoozedUntil: new Date(now + 60_000).toISOString() })
    expect(zoneOf(later, now)).toBe('done')
    expect(zoneOf(later, now + 120_000)).toBe('fresh')
  })

  it('推迟到点的配置失败回到「要我处理」，不必等人再想起来', () => {
    const now = Date.parse(AT)
    const failed = task({ id: 't1', status: 'failed', failure: 'config', snoozedUntil: new Date(now + 60_000).toISOString() })
    expect(zoneOf(failed, now)).toBe('done')
    expect(zoneOf(failed, now + 120_000)).toBe('act')
  })
})

describe('已收按维度分组', () => {
  /** 四种结局各一条。 */
  function four(): readonly Task[] {
    return [
      task({ id: 'failed', status: 'failed', failure: 'transient', seen: true }),
      task({ id: 'abandoned', status: 'undone' }),
      task({ id: 'skipped', status: 'skipped' }),
      task({ id: 'done', status: 'done' }),
    ]
  }

  it('按结局：失败、被放弃、判定跳过、顺利做完，空组不出现', () => {
    const chains = buildTasks(four(), Date.now(), t)
    expect(groupArchived(chains, 'outcome', t).map(group => group.label))
      .toEqual(['失败过', '被放弃', '判定跳过', '顺利做完'])
  })

  it('只有一种结局时只给一组', () => {
    const chains = buildTasks([task({ id: 'only' })], Date.now(), t)
    expect(groupArchived(chains, 'outcome', t)).toHaveLength(1)
  })

  it('既失败又收起的，算「失败过」——人记住的是它失败过', () => {
    const both = task({ id: 'both', status: 'failed', failure: 'config', closed: true })
    expect(groupArchived(buildTasks([both], Date.now(), t), 'outcome', t)[0]?.label).toBe('失败过')
  })

  it('按规则：用规则节点说的规则名', () => {
    const chains = buildTasks([task({ id: 'a' })], Date.now(), t)
    expect(groupArchived(chains, 'rule', t)[0]?.label).toBe('Jira bug')
  })

  it('没有分支节点的任务归到「没有分支」', () => {
    const noRule = task({ id: 'b', nodes: [{ id: 'n', kind: 'trigger', at: AT, ok: true, detail: '收到' }] })
    expect(groupArchived(buildTasks([noRule], Date.now(), t), 'rule', t)[0]?.label).toBe('没有分支')
  })

  it('按来源：一个来源一组', () => {
    const chains = buildTasks([task({ id: 'a' }), task({ id: 'b', connector: 'jira' })], Date.now(), t)
    expect(groupArchived(chains, 'source', t)).toHaveLength(2)
  })

  it('按日期：由新到旧，今天叫「今天」', () => {
    const now = Date.now()
    const chains = buildTasks([task({ id: 'a', at: new Date(now).toISOString() })], now, t)
    expect(groupArchived(chains, 'day', t, now)[0]?.label).toBe('今天')
  })

  it('每个维度都有中文名', () => {
    for (const dimension of ['outcome', 'source', 'rule', 'day'] as const) {
      expect(dimensionLabel(dimension, t)).not.toBe(dimension)
    }
  })
})

describe('动作名的说法', () => {
  it('认识的种类说人话，不认识的照原样', () => {
    expect(kindLabel('markRead', t)).toBe('标记已读')
    expect(kindLabel('session', t)).toBe('开会话')
    expect(kindLabel('whatever', t)).toBe('whatever')
  })
})

describe('失败之后人还能做什么', () => {
  it('配置和缺信息给「去改事件流」，其余给「重试」，没失败时什么都不给', () => {
    expect(remedyOf('config')).toBe('fix-config')
    expect(remedyOf('input')).toBe('fix-config')
    expect(remedyOf('transient')).toBe('retry')
    expect(remedyOf('internal')).toBe('retry')
    expect(remedyOf(undefined)).toBe('none')
  })

  it('失败的性质由引擎写在相位里，页面照抄并带到卡上', () => {
    const failed = task({
      id: 't1',
      status: 'failed',
      failure: 'transient',
      actions: [
        { kind: 'markRead', ok: false, detail: '连接断了' },
        { kind: 'notify', ok: false, detail: '没发出去' },
      ],
    })
    const chains = buildTasks([failed], Date.now(), t)
    expect(chains[0]?.failure).toBe('transient')
    expect(chains[0]?.remedy).toBe('retry')
  })
})

describe('看板画出来', () => {
  it.each(['config', 'input'] as const)('keeps a retry action after a %s failure', async failure => {
    const retried: string[] = []
    const one = task({ id: 'retry-fixed', status: 'failed', failure })
    const board = face({ source: still([one]), retry: async id => { retried.push(id); return { ok: true } } })
    render(<BoardView face={board} t={t} data={{ tasks: buildTasks([one], Date.now(), t), loaded: true }} />)
    fireEvent.click((await screen.findAllByRole('button', { name: t('remedyRetry') }))[0]!)
    await waitFor(() => { expect(retried).toEqual(['retry-fixed']) })
  })

  it('一张卡点开是详情弹窗，链路在里面', async () => {
    const now = Date.now()
    const at = new Date(now).toISOString()
    const one = task({
      id: 't1',
      at,
      updatedAt: at,
      actions: [{ kind: 'markRead', ok: true, detail: '已标记为已读' }],
    })
    const board = face({ source: still([one]) })
    render(<BoardView face={board} t={t} data={{ tasks: buildTasks([one], now, t), loaded: true }} />)
    fireEvent.click(screen.getByLabelText('PROJ-1 崩了'))
    await waitFor(() => { expect(screen.getByText('已标记为已读')).toBeTruthy() })
  })

  /**
   * 修 bug 的回归：点一下「收起」，看板必须当场换座。
   *
   * 旧实现是「写成功的回调里立刻重读一次 + 看板自己每五秒轮询一次」。那次重读跑在
   * Host 写回之前，读到的还是旧快照；真正变样要等下一轮轮询，于是点下去要愣 0–5 秒
   * （就是用户说的「点了要等好几秒」）。这里用一份可推送的快照钉住新契约：写成功后
   * Host 发布新快照，订阅一响就重画——一个定时器都不必推进。
   */
  it('收起之后当场换座，不等下一次轮询', async () => {
    const closed: string[] = []
    const parked: Handling = { kind: 'closed', at: AT, by: 'human' }
    const one = task({ id: 't1', status: 'failed', failure: 'transient' })
    let snapshot: readonly Task[] = [one]
    const listeners = new Set<() => void>()
    const source: BoardSource = {
      getSnapshot: () => snapshot,
      subscribe: (notify) => {
        listeners.add(notify)
        return () => { listeners.delete(notify) }
      },
    }
    const board = face({
      source,
      close: async (taskId: string) => {
        closed.push(taskId)
        // Host 的回执：写成功之后发布新快照，这正是 link.refresh 做的事。
        snapshot = snapshot.map(item => (item.id === taskId ? { ...item, handling: parked } : item))
        for (const notify of [...listeners]) notify()
        return { ok: true }
      },
    })
    render(<BoardPage face={board} t={t} />)
    expect(screen.getByLabelText('PROJ-1 崩了')).toBeTruthy()
    // 卡片上和详情里各有一个「收起」，点哪个都是同一个动作。
    fireEvent.click((await screen.findAllByText('收起'))[0] as HTMLElement)
    await waitFor(() => { expect(closed).toEqual(['t1']) })
    // 收起的卡进了「已收」（默认折叠），所以「要我处理」里那张卡必须已经不见了。
    // 旧实现要等五秒轮询，waitFor 默认只等一秒，会红在这里。
    await waitFor(() => { expect(screen.queryByLabelText('PROJ-1 崩了')).toBeNull() })
  })

  it('卡片上有会话时就地给一个「打开会话」，点了交给 face.openSession', async () => {
    const now = Date.now()
    const at = new Date(now).toISOString()
    const opened: string[] = []
    const one = task({
      id: 't1',
      at,
      updatedAt: at,
      actions: [{ kind: 'session', ok: true, detail: '开了会话', sessionId: 'session-abc' }],
    })
    const board = face({
      source: still([one]),
      canOpenSession: () => true,
      openSession: (id: string) => { opened.push(id); return { ok: true } },
    })
    render(<BoardView face={board} t={t} data={{ tasks: buildTasks([one], now, t), loaded: true }} />)
    fireEvent.click(await screen.findByRole('button', { name: '打开会话' }))
    expect(opened).toEqual(['session-abc'])
  })

  it('部署跳不了会话时卡片上不给这个按钮', () => {
    const now = Date.now()
    const at = new Date(now).toISOString()
    const one = task({
      id: 't1',
      at,
      updatedAt: at,
      actions: [{ kind: 'session', ok: true, detail: '开了会话', sessionId: 'session-abc' }],
    })
    const board = face({ source: still([one]), canOpenSession: () => false })
    render(<BoardView face={board} t={t} data={{ tasks: buildTasks([one], now, t), loaded: true }} />)
    expect(screen.queryByRole('button', { name: '打开会话' })).toBeNull()
  })

  it('任务详情里的来源按钮用连接器给的文案，点它把连接器 key 交回去', async () => {
    const now = Date.now()
    const at = new Date(now).toISOString()
    const jumped: { connector: string; key: string }[] = []
    const one = task({ id: 't1', at, updatedAt: at, key: 'mail:v3:message-id:acc-1:abc%40host' })
    const board = face({
      source: still([one]),
      openTaskLabel: () => '打开邮件',
      jumpTo: (target) => { jumped.push(target); return { ok: true } },
    })
    render(<BoardView face={board} t={t} data={{ tasks: buildTasks([one], now, t), loaded: true }} />)
    fireEvent.click(screen.getByLabelText('PROJ-1 崩了'))
    fireEvent.click(await screen.findByRole('button', { name: '打开邮件' }))
    expect(jumped).toEqual([{ connector: 'mail', key: 'mail:v3:message-id:acc-1:abc%40host' }])
  })

  it('没有连接器给文案时详情里不长来源按钮', async () => {
    const now = Date.now()
    const at = new Date(now).toISOString()
    const one = task({ id: 't1', at, updatedAt: at })
    render(<BoardView face={face()} t={t} data={{ tasks: buildTasks([one], now, t), loaded: true }} />)
    fireEvent.click(screen.getByLabelText('PROJ-1 崩了'))
    await waitFor(() => { expect(screen.getByRole('dialog')).toBeTruthy() })
    expect(screen.queryByRole('button', { name: '打开邮件' })).toBeNull()
  })

  it('跑到哪一格就点亮哪一格，下一步也标出来', async () => {
    const now = Date.now()
    const at = new Date(now).toISOString()
    // 正在跑的那一格还没有记录（执行器只在跑完时落一条），所以它只能来自进度。
    const one = task({
      id: 't1',
      at,
      updatedAt: at,
      status: 'running',
      progress: { done: [], satisfied: [], ready: ['call-jira'], running: ['route'], suspends: 0 },
    })
    render(<BoardView face={face()} t={t} data={{ tasks: buildTasks([one], now, t), loaded: true }} />)
    // 「在途」列的说明文字也叫「在途」，所以按 class 找链路里的标记。
    await waitFor(() => { expect(document.querySelectorAll('.dshc-chain-mark').length).toBe(2) })
    const marks = Array.from(document.querySelectorAll('.dshc-chain-mark'), el => el.textContent)
    expect(marks).toEqual(['正在跑', '下一步'])
    expect(screen.getByText('route')).toBeTruthy()
    expect(screen.getByText('call-jira')).toBeTruthy()
  })

  it('点开一步能看到这一步跑了多久、产出了什么', async () => {
    const now = Date.now()
    const at = new Date(now).toISOString()
    const later = new Date(now + 2000).toISOString()
    const one = task({
      id: 't1',
      at,
      updatedAt: at,
      nodes: [
        { id: 'n1', kind: 'http', at, ok: true, detail: '调了接口', data: { status: 200 } },
        { id: 'n2', kind: 'end', at: later, ok: true, detail: '结束' },
      ],
    })
    render(<BoardView face={face()} t={t} data={{ tasks: buildTasks([one], now, t), loaded: true }} />)
    fireEvent.click(screen.getByLabelText('PROJ-1 崩了'))
    await waitFor(() => { expect(screen.getByText('耗时 2.0s')).toBeTruthy() })
    expect(document.querySelector('.dshc-chain-data')?.textContent).toContain('"status": 200')
  })

  it('没有任务时只说一句话，不画三个空框', () => {
    render(<BoardView face={face()} t={t} data={{ tasks: [], loaded: true }} />)
    expect(screen.queryAllByRole('button')).toHaveLength(0)
  })

  it('快照还没到手时说在等，而不是空看板', () => {
    render(<BoardView face={face()} t={t} data={{ tasks: [], loaded: false }} />)
    expect(screen.getByText(t('boardLoading'))).toBeTruthy()
    expect(screen.queryByText(t('boardEmpty'))).toBeNull()
  })
})

describe('复制任务 ID', () => {
  /** 装一个只记录写入的剪贴板。 */
  function stubClipboard(): string[] {
    const written: string[] = []
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text: string) => { written.push(text) } },
    })
    return written
  }

  it('点一下就复制这张卡的任务 id，并回一句已复制', async () => {
    const written = stubClipboard()
    const now = Date.now()
    const at = new Date(now).toISOString()
    const one = task({ id: 'tsk-42', at, updatedAt: at })
    render(<BoardView face={face()} t={t} data={{ tasks: buildTasks([one], now, t), loaded: true }} />)
    fireEvent.click(screen.getByRole('button', { name: t('copyTaskId') }))
    await waitFor(() => { expect(written).toEqual(['tsk-42']) })
    expect(await screen.findByText(t('copyTaskIdDone'))).toBeTruthy()
  })
})
