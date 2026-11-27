/**
 * 端到端：真引擎真的跑失败一次，通知真的落地。
 *
 * 上面那份 `task-failures.spec.ts` 钉的是判定口径，引擎是假的；这里把真
 * `TaskEngine` 与真 `WorkbenchHost` 接起来，走一遍「触发 → 动作失败 → 整轮 failed →
 * watcher 喊 → 通知中心留一条 error」——装配接错位置（比如在 `start()` 之前取基线、
 * 或者把 notify 接成了不落盘的路径）在这里会红。
 *
 * 用临时目录当两边 home：不碰真实 `~/.dsh`，也不依赖网络。
 *
 * @module @free-lzj/dsh-workbench/tests/task-failures.engine
 */

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { TaskEngine, type TaskConnector } from '@free-lzj/dsh-decision'
import { HANDED_TO_PAGE, registerBuiltinChannels } from '../src/builtin-channels.ts'
import { WorkbenchHost } from '../src/workbench-host.ts'
import { watchTaskFailures } from '../src/task-failures.ts'

/** 一台只带「一个必失败动作」的假连接器。 */
function connector(): TaskConnector {
  return {
    id: 'fake',
    label: '假连接器',
    directions: ['in'],
    implemented: true,
    triggers: [{
      kind: 'trigger',
      id: 'fake:a',
      connector: 'fake',
      listensTo: ['fake.a'],
      async run() {
        return { status: 'continue', ok: true, detail: '收到', seed: { key: 'fake:a:one', title: '一件事' } }
      },
    }],
    actions: [],
    nodes: [{
      type: 'boom',
      label: '会失败的动作',
      group: 'action',
      async run() {
        return { ok: false, failure: 'transient', detail: '会话没建起来' }
      },
    }],
    judge: {
      conditions: { get: () => undefined } as never,
      plan: () => ({ context: () => ({}), readBody: async () => '' }),
    } as never,
    vocabulary: {
      normalizeCondition: () => undefined,
      normalizeAction: () => undefined,
    } as never,
    defaultRules: '',
    decisionConfig: () => ({
      enabled: true,
      dryRun: false,
      undoWindowSeconds: 0,
      runHistoryLimit: 500,
      runRetentionDays: 30,
    }),
  }
}

/** 起一套「真引擎 + 真宿主 + 接了 watcher」的装配。 */
async function bench(): Promise<{ engine: TaskEngine; host: WorkbenchHost; stop: () => void }> {
  const rulesHome = mkdtempSync(join(tmpdir(), 'dsh-workbench-fail-rules-'))
  mkdirSync(join(rulesHome, 'events'), { recursive: true })
  writeFileSync(join(rulesHome, 'events', 'a.yml'), [
    'id: a',
    'trigger: fake:a',
    'connector: fake',
    'nodes:',
    '  - id: b',
    '    type: boom',
    '',
  ].join('\n'), 'utf8')

  const engine = new TaskEngine({ home: rulesHome })
  engine.register(connector())
  await engine.start()

  const host = new WorkbenchHost(new Context(), {
    homeDir: mkdtempSync(join(tmpdir(), 'dsh-workbench-fail-notices-')),
    channels: () => ['inapp'],
    layout: () => 'grid',
  })
  registerBuiltinChannels(host.channels, { gate: host.presence, pages: HANDED_TO_PAGE })
  host.presence.open()

  const stop = watchTaskFailures({
    view: () => engine.view(),
    subscribe: listener => engine.subscribe(listener),
    notify: async notice => await host.notify(notice),
  })
  return { engine, host, stop }
}

describe('真引擎里失败一次', () => {
  it('通知中心留下一条 error，说的是断在哪一步', async () => {
    const { engine, host, stop } = await bench()
    try {
      await engine.emit({ type: 'fake.a', source: 'fake', payload: {} } as never)
      await engine.flush()
      // 先确认引擎这边真的失败了：不是 watcher 自己编出来的通知。
      const phase = engine.view().tasks[0]?.phase
      expect(phase?.phase === 'settled' ? phase.outcome.kind : phase?.phase).toBe('failed')

      await vi.waitFor(() => { expect(host.state().notices.length).toBeGreaterThan(0) })
      const notice = host.state().notices[0]
      expect(notice?.tone).toBe('error')
      expect(notice?.title).toBe('任务失败：一件事')
      expect(notice?.body).toContain('会话没建起来')
    } finally {
      stop()
      engine.stop()
    }
  })

  it('启动时就失败的历史任务不会被当成新账补发', async () => {
    const { engine, host, stop } = await bench()
    try {
      // 先跑出一条失败，然后重开 watcher 模拟「重启」：基线该把它吃掉。
      await engine.emit({ type: 'fake.a', source: 'fake', payload: {} } as never)
      await engine.flush()
      stop()
      const again = watchTaskFailures({
        view: () => engine.view(),
        subscribe: listener => engine.subscribe(listener),
        notify: async notice => await host.notify(notice),
      })
      const before = host.state().notices.length
      // 让引擎再变一次（收起这条任务）：旧账仍然不该喊。
      await engine.close(engine.view().tasks[0]?.id as string)
      await engine.flush()
      await new Promise<void>(resolve => { setTimeout(resolve, 20) })
      expect(host.state().notices.length).toBe(before)
      again()
    } finally {
      engine.stop()
    }
  })
})
