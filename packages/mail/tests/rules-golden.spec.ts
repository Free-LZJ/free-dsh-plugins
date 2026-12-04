/**
 * 规则黄金路径：把**生产的四张规则文件**（脱敏后放在 tests/fixtures/rules/）真的跑一遍。
 *
 * 这里的边界刻意与生产一致：引擎、解析器、流程执行器、连接器全都是真的，假的只有
 * 外部世界——IMAP、模型、会话与通知。所以要证明的是「规则文件本身能按预期分派」，
 * 而不是某个函数被调用了。
 *
 * 台子（引擎怎么起、桩怎么造）在 `rules-harness.ts`：漂移检测用同一个台子跑生产目录，
 * 两边必须可比。
 *
 * fixture 说明：控制流、条件、节点参数逐条保留；两个真实转发表址换成 example.com，
 * 长提示词缩成占位行（测试不读提示词内容）。
 *
 * 维护约定：规则文件（生产 `~/.dsh/dsh-workbench/rules/` 与这里的 fixture）改一条分支，
 * 就要在末尾「门禁」的 RUNS 里补一条能走到那条出边的邮件——门禁会逐条核对每张图的
 * 每条出边，没走到的边会连同节点 id 一起列出来。改 fixture 时只脱敏取值（地址、提示词），
 * 不动节点 id、出边与条件种类，否则门禁与场景表会一起失真。
 *
 * @module @free-lzj/dsh-mail/tests/rules-golden
 */

import { describe, expect, it } from 'vitest'
import type { Flow } from '@free-lzj/dsh-decision'

import { acts, boot, identityOfUid, mailEvent, SENDER } from './rules-harness.ts'

describe('生产规则文件能被解析', () => {
  it('四张图全都加载成功', async () => {
    const { engine } = await boot()
    expect(engine.eventFlowOf('mail:new')).toBeDefined()
    expect(engine.workflowList().map(flow => flow.id).sort()).toEqual(['github', 'ticket', 'mail'])
    engine.stop()
  })
})

describe('按来源分层：订阅与营销不进模型', () => {
  it('订阅刊物：已读 + 归档到订阅文件夹', async () => {
    const { engine, mailLog } = await boot()
    await engine.emit(mailEvent(identityOfUid(11), { from: { address: SENDER.subscribe } }))
    await engine.flush()
    expect(mailLog).toEqual(['markRead', 'ensure:其他文件夹/订阅', 'move→其他文件夹/订阅'])
    engine.stop()
  })

  it('营销邮件：precedence 与 list-unsubscribe 都在才认，已读 + 移到推广', async () => {
    const { engine, mailLog } = await boot()
    await engine.emit(mailEvent(identityOfUid(12), {
      from: { address: SENDER.promo },
      headers: { precedence: 'bulk', 'list-unsubscribe': '<mailto:u@example.com>' },
    }))
    await engine.flush()
    expect(mailLog).toEqual(['markRead', 'ensure:推广', 'move→推广'])
    engine.stop()
  })
})

describe('GitHub 通知：要动手的建会话，其余只推通知', () => {
  it('CI 挂了（实验）：markRead → 会话（worker）→ notify → 归档', async () => {
    const { engine, mailLog, actionLog } = await boot()
    await engine.emit(mailEvent(identityOfUid(21), {
      from: { address: SENDER.github },
      subject: 'Run failed: CI - main (3b5d6d8)',
      headers: {
        'list-id': 'Free-LZJ/dsh-sidenote <dsh-sidenote.Free-LZJ.github.com>',
        'x-github-reason': 'ci_activity',
      },
    }))
    await engine.flush()
    expect(mailLog).toEqual(['markRead', 'ensure:其他文件夹/GitHub', 'move→其他文件夹/GitHub'])
    expect(actionLog.map(item => item.kind)).toEqual(['session', 'notify'])
    expect(actionLog[0]?.title).toBe('GitHub：Run failed: CI - main (3b5d6d8)')
    engine.stop()
  })

  it('有人评论：只推状态通知，也归档', async () => {
    const { engine, mailLog, actionLog } = await boot()
    await engine.emit(mailEvent(identityOfUid(22), {
      from: { address: SENDER.github },
      subject: '[dsh-sidenote] 有人评论了',
      headers: {
        'list-id': 'Free-LZJ/dsh-sidenote <dsh-sidenote.Free-LZJ.github.com>',
        'x-github-reason': 'comment',
      },
    }))
    await engine.flush()
    expect(mailLog).toEqual(['markRead', 'ensure:其他文件夹/GitHub', 'move→其他文件夹/GitHub'])
    expect(actionLog.map(item => item.kind)).toEqual(['notify'])
    expect(actionLog[0]?.title).toBe('GitHub 状态：[dsh-sidenote] 有人评论了')
    engine.stop()
  })
})

describe('Jira 转发：正文有单号才当工单', () => {
  it('发件人是 jira、正文带单号：读正文 → 抽单号 → 标已读 → 派单会话 → notify', async () => {
    const { engine, mailLog, actionLog } = await boot({ bodies: { 31: '请处理 PROJ-123456，谢谢。' } })
    await engine.emit(mailEvent(identityOfUid(31), {
      from: { address: SENDER.jira },
      subject: 'PROJ-123456 登录失败',
    }))
    await engine.flush()
    // 主题里没有括号形态的单号，正文里那个才是这封信在说的事。
    expect(acts(mailLog)).toEqual(['markRead'])
    expect(actionLog.map(item => item.kind)).toEqual(['session', 'notify'])
    expect(actionLog[0]?.title).toBe('Jira 派单：PROJ-123456')
    engine.stop()
  })

  it('同一张单同一轮又来一封：不再派单，只留一行跳过通知', async () => {
    const body = '请处理 PROJ-123456。'
    const { engine, actionLog } = await boot({ bodies: { 33: body, 34: body } })
    await engine.emit(mailEvent(identityOfUid(33), { from: { address: SENDER.jira }, subject: 'PROJ-123456 登录失败' }))
    await engine.flush()
    await engine.emit(mailEvent(identityOfUid(34), { from: { address: SENDER.jira }, subject: 'PROJ-123456 登录失败' }))
    await engine.flush()
    expect(actionLog.map(item => item.kind)).toEqual(['session', 'notify', 'notify'])
    expect(actionLog[2]?.title).toBe('Jira PROJ-123456：同一轮已派过单，跳过')
    engine.stop()
  })

  it('同一张单被退回（轮次变大）又来一封：这是新一轮，重新派单', async () => {
    const { engine, actionLog } = await boot({
      bodies: { 35: '请处理 PROJ-123456。', 36: 'PROJ-123456 登录失败\n状态\n已解决,待测 In progress\n退回次数:\n4 5\n解决结果\n完成' },
    })
    await engine.emit(mailEvent(identityOfUid(35), { from: { address: SENDER.jira }, subject: 'Jira-System (PROJ-123456) 登录失败' }))
    await engine.flush()
    await engine.emit(mailEvent(identityOfUid(36), { from: { address: SENDER.jira }, subject: 'Jira-System (PROJ-123456) 登录失败' }))
    await engine.flush()
    expect(actionLog.map(item => item.kind)).toEqual(['session', 'notify', 'session', 'notify'])
    engine.stop()
  })

  it('发件人是 jira 但正文没有单号：落到兜底，按模型分类处理', async () => {
    const { engine, mailLog, actionLog } = await boot({ answer: 'other', bodies: { 32: '系统自动通知，无单号。' } })
    await engine.emit(mailEvent(identityOfUid(32), {
      from: { address: SENDER.jira },
      subject: '自动通知',
    }))
    await engine.flush()
    expect(actionLog.map(item => item.kind)).toEqual(['notify'])
    expect(mailLog).toContain('fetch:32')
    engine.stop()
  })
})

describe('其余邮件：问一次模型，五类各有去处', () => {
  it('security：已读 + 红色通知', async () => {
    const { engine, mailLog, actionLog } = await boot({ answer: 'security', bodies: { 41: '异地登录提醒' } })
    await engine.emit(mailEvent(identityOfUid(41), { subject: '登录提醒' }))
    await engine.flush()
    expect(mailLog[0]).toBe('fetch:41')
    expect(acts(mailLog)).toEqual(['markRead'])
    expect(actionLog.map(item => item.kind)).toEqual(['notify'])
    expect(actionLog[0]?.title).toBe('需要看一眼：登录提醒')
    engine.stop()
  })

  it('dev：只推开发通知', async () => {
    const { engine, mailLog, actionLog } = await boot({ answer: 'dev', bodies: { 42: '构建成功' } })
    await engine.emit(mailEvent(identityOfUid(42), { subject: '构建通知' }))
    await engine.flush()
    expect(acts(mailLog)).toEqual([])
    expect(actionLog[0]?.title).toBe('开发系统通知：构建通知')
    engine.stop()
  })

  it('todo：推待办通知', async () => {
    const { engine, actionLog } = await boot({ answer: 'todo', bodies: { 43: '请提交周报' } })
    await engine.emit(mailEvent(identityOfUid(43), { subject: '周报' }))
    await engine.flush()
    expect(actionLog[0]?.title).toBe('需要你处理：周报')
    engine.stop()
  })

  it('newsletter：已读 + 移到推广', async () => {
    const { engine, mailLog } = await boot({ answer: 'newsletter', bodies: { 44: '本周精选' } })
    await engine.emit(mailEvent(identityOfUid(44), { subject: '本周精选' }))
    await engine.flush()
    expect(acts(mailLog)).toEqual(['markRead', 'ensure:推广', 'move→推广'])
    engine.stop()
  })

  it('other：推一条带发件人的通知', async () => {
    const { engine, actionLog } = await boot({ answer: 'other', bodies: { 45: '随便什么' } })
    await engine.emit(mailEvent(identityOfUid(45), { from: { address: SENDER.person }, subject: '闲聊' }))
    await engine.flush()
    expect(actionLog[0]?.title).toBe('其他邮件 · ' + SENDER.person + '：闲聊')
    engine.stop()
  })
})

describe('什么都没命中时的兜底', () => {
  it('模型答不出来：label 落到 uncertain，仍推一条通知', async () => {
    const { engine, actionLog } = await boot({ answer: '我不确定', bodies: { 51: '正文' } })
    await engine.emit(mailEvent(identityOfUid(51), { subject: '四不像' }))
    await engine.flush()
    expect(actionLog.map(item => item.kind)).toEqual(['notify'])
    expect(actionLog[0]?.title).toBe('其他邮件 · ' + SENDER.person + '：四不像')
    engine.stop()
  })
})

describe('子工作流里的等待：挂起一次，醒来不重做', () => {
  it('派单会话挂起 → 唤醒 → 会话只建一次、通知照发、任务收场', async () => {
    const { engine, actionLog } = await boot({ bodies: { 61: '请处理 PROJ-123456。' }, waitForSession: true })
    await engine.emit(mailEvent(identityOfUid(61), { from: { address: SENDER.jira }, subject: 'PROJ-123456 挂了' }))
    await engine.flush()

    const started = engine.view().tasks
    expect(started).toHaveLength(1)
    expect(started[0]?.phase.phase).toBe('waiting')
    const pending = started[0]?.progress?.pending
    expect(pending?.token).toBe('session:stub-1')
    expect(pending?.dueAt).toBeDefined()
    expect(actionLog.map(item => item.kind)).toEqual(['session'])

    const woken = await engine.resume({ taskId: started[0]?.id ?? '' })
    expect(woken.ok).toBe(true)
    await engine.flush()

    expect(actionLog.map(item => item.kind)).toEqual(['session', 'session-resume', 'notify'])
    expect(engine.view().tasks[0]?.phase.phase).toBe('settled')
    engine.stop()
  })
})

describe('门禁：规则文件里的每条出边都得被走到', () => {
  /**
   * 覆盖所有分支的最小邮件集合。
   *
   * 门禁自己跑这一遍，不靠上面那些用例——用 `-t` 过滤掉别的用例时它仍然要能工作。
   * 规则文件新增一条分支而这里没跟上，就会列在报错里。
   */
  const RUNS: readonly {
    readonly uid: number
    readonly from: string
    readonly subject: string
    readonly headers?: Readonly<Record<string, string>>
    readonly body?: string
    readonly answer?: string
    /**
     * 同一封再来一次的 uid。
     *
     * 判重的那条「同一轮」出边只有在**同一台引擎**里收第二封时才走得到，所以它挂在
     * 这一条上，而不是单独加一条用例——门禁自己跑 RUNS，不依赖别的用例。
     */
    readonly again?: number
  }[] = [
    { uid: 71, from: SENDER.subscribe, subject: '订阅周刊' },
    { uid: 72, from: SENDER.promo, subject: '促销', headers: { precedence: 'bulk', 'list-unsubscribe': '<mailto:x@example.com>' } },
    { uid: 73, from: SENDER.github, subject: 'CI 挂了', headers: { 'list-id': 'Free-LZJ/dsh-sidenote <dsh-sidenote.Free-LZJ.github.com>', 'x-github-reason': 'ci_activity' } },
    { uid: 74, from: SENDER.github, subject: '有人评论', headers: { 'list-id': 'Free-LZJ/dsh-sidenote <dsh-sidenote.Free-LZJ.github.com>', 'x-github-reason': 'comment' } },
    { uid: 75, from: SENDER.jira, subject: 'PROJ-1 挂了', body: '请处理 PROJ-123456。', again: 91 },
    { uid: 76, from: SENDER.person, subject: '无单号', body: '系统自动通知', answer: 'other' },
    { uid: 77, from: SENDER.person, subject: '登录提醒', body: '异地登录', answer: 'security' },
    { uid: 78, from: SENDER.person, subject: '构建通知', body: '构建成功', answer: 'dev' },
    { uid: 79, from: SENDER.person, subject: '周报', body: '请提交周报', answer: 'todo' },
    { uid: 80, from: SENDER.person, subject: '本周精选', body: '精选', answer: 'newsletter' },
  ]

  it('没有走不到的边', async () => {
    const crossed = new Set<string>()
    let flows: readonly Flow[] = []
    for (const run of RUNS) {
      const { engine } = await boot({
        ...(run.answer === undefined ? {} : { answer: run.answer }),
        ...(run.body === undefined
          ? {}
          : { bodies: run.again === undefined ? { [run.uid]: run.body } : { [run.uid]: run.body, [run.again]: run.body } }),
      })
      const built = mailEvent(identityOfUid(run.uid), {
        from: { address: run.from },
        subject: run.subject,
        ...(run.headers === undefined ? {} : { headers: run.headers }),
      })

      await engine.emit(built)
      await engine.flush()
      if (run.again !== undefined) {
        await engine.emit(mailEvent(identityOfUid(run.again), {
          from: { address: run.from },
          subject: run.subject,
          ...(run.headers === undefined ? {} : { headers: run.headers }),
        }))
        await engine.flush()
      }

      flows = [engine.eventFlowOf('mail:new'), ...engine.workflowList()].filter((flow): flow is Flow => flow !== undefined)
      // 一次执行会跨图（事件流调子工作流）：按图分组取相邻的两格，才是这条边。
      for (const task of engine.view().tasks) {
        const groups = new Map<string, string[]>()
        for (const node of task.nodes) {
          if (node.nodeId === undefined || node.flowId === undefined) continue
          const list = groups.get(node.flowId) ?? []
          list.push(node.nodeId)
          groups.set(node.flowId, list)
        }
        for (const [flowId, ids] of groups) {
          for (let index = 1; index < ids.length; index += 1) {
            crossed.add(flowId + '|' + String(ids[index - 1]) + '→' + String(ids[index]))
          }
        }
      }
      engine.stop()
    }

    expect(flows).toHaveLength(4)
    const missing: string[] = []
    const seen: string[] = []
    for (const flow of flows) {
      for (const node of flow.nodes) {
        if (node.enabled === false) continue
        for (const edge of node.out ?? []) {
          const key = flow.id + '|' + node.id + '→' + edge.to
          seen.push(key)
          if (!crossed.has(key)) missing.push(key)
        }
      }
    }
    expect(
      missing,
      '这些出边没有一条黄金路径走到：给 RUNS 补一条能走过去的邮件。门禁是防线，不是可以放松的断言。',
    ).toEqual([])
  })
})
