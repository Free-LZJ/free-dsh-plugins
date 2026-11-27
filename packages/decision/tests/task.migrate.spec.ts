/**
 * 数据升级：把旧结构的任务记录（真实历史的脱敏副本，93 条）升到 v2 双轴模型。
 *
 * 这份夹具来自 `~/.dsh/dsh-workbench/rules/tasks.db` 里 2026-11 的真实记录：标题、
 * 发件人、地址、正文片段、手机号都换成了占位文本，结构与状态分布（done 70 / partial 8 /
 * failed 15，其中 acknowledged 分别为 true 23、false 1、未记录 69）原样保留——迁移要面对的
 * 正是这些组合。
 *
 * 三条断言对应三件真会出事的事：少一条历史、升级后字段没值、第二次启动又"迁移"一遍。
 *
 * @module @free-lzj/dsh-decision/tests/task.migrate
 */

import { mkdtempSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile, access } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { migrateTaskRecord, migrateTaskRecords, TASK_MIGRATION_VERSION } from '../src/task/migrate.ts'
import { createTaskStore } from '../src/task/store.ts'
import { createSqliteTaskStore } from '../src/task/sqlite-store.ts'
import type { Task } from '../src/task/record.ts'

interface Fixture {
  readonly version: number
  readonly tasks: readonly unknown[]
}

/** 真实历史的脱敏副本。 */
const FIXTURE = JSON.parse(
  await readFile(new URL('./fixtures/tasks-legacy-93.json', import.meta.url), 'utf8'),
) as Fixture

const paths: string[] = []

/** 一个临时目录，测试结束删掉。 */
async function scratch(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'dsh-decision-migrate-'))
  paths.push(path)
  return path
}

afterEach(async () => {
  await Promise.all(paths.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

describe('真实历史迁移', () => {
  it('一条都不丢，且全部被认成旧结构', () => {
    const { tasks, converted, dropped } = migrateTaskRecords(FIXTURE.tasks)
    expect(dropped).toBe(0)
    expect(tasks).toHaveLength(FIXTURE.tasks.length)
    expect(converted).toBe(FIXTURE.tasks.length)
  })

  it('每条都落成合法的新形状，没有未定义的轴', () => {
    const { tasks } = migrateTaskRecords(FIXTURE.tasks)
    for (const task of tasks) {
      expect(['queued', 'running', 'waiting', 'settled']).toContain(task.phase.phase)
      expect(['unseen', 'seen', 'snoozed', 'closed']).toContain(task.handling.kind)
      if (task.phase.phase === 'waiting') {
        expect(['session', 'human', 'time', 'external']).toContain(task.phase.wait.on)
        // 等待必须有令牌，否则唤醒时对不上号。
        expect(task.phase.wait.token.length).toBeGreaterThan(0)
      }
      if (task.phase.phase === 'settled') {
        expect(['succeeded', 'skipped', 'abandoned', 'failed']).toContain(task.phase.outcome.kind)
      }
      // 迁移留痕是审计用的：旧状态必须留下来，供人回答「这条原来是 done 吗」。
      expect(task.migratedFrom?.status).toBeTypeOf('string')
    }
  })

  it('旧状态与已读标记按真实分布分开落位', () => {
    const { tasks } = migrateTaskRecords(FIXTURE.tasks)
    const count = (pick: (task: Task) => boolean): number => tasks.filter(pick).length
    // done 70 条；partial + failed 共 23 条。
    expect(count(task => task.phase.phase === 'settled' && task.phase.outcome.kind === 'succeeded')).toBe(70)
    expect(count(task => task.phase.phase === 'settled' && task.phase.outcome.kind === 'failed')).toBe(23)
    // acknowledged=true 的人已经看过了：closed 才是「真的收起来」。
    expect(count(task => task.handling.kind === 'closed')).toBe(23)
    // acknowledged=false 且成功的那 1 条：旧看板早就把它画在「顺利做完」区，人见过。
    expect(count(task => task.handling.kind === 'seen')).toBe(1)
    // 其余 69 条从未被处理过。
    expect(count(task => task.handling.kind === 'unseen')).toBe(69)
  })

  it('第二遍不再转换，内容也不变（幂等）', () => {
    const first = migrateTaskRecords(FIXTURE.tasks)
    const second = migrateTaskRecords(first.tasks)
    expect(second.converted).toBe(0)
    expect(second.dropped).toBe(0)
    expect(second.tasks).toEqual(first.tasks)
  })
})

describe('旧状态映射的边界', () => {
  /** 一条最小的旧记录；用 `extra` 覆盖具体字段。 */
  function legacy(extra: Readonly<Record<string, unknown>>): string {
    return JSON.stringify({
      id: 'task-legacy',
      connector: 'fake',
      triggerId: 'fake:new',
      key: 'fake:1',
      title: '历史任务',
      at: '2026-11-10T00:00:00.000Z',
      updatedAt: '2026-11-10T00:01:00.000Z',
      nodes: [{ id: 'n1', kind: 'rule', at: '2026-11-10T00:01:00.000Z', ok: true, detail: '跑完了' }],
      event: { type: 'fake.received', source: 'fake', payload: {} },
      vars: {},
      ...extra,
    })
  }

  it('suspended 没记在等什么：落显式的「原因未记录」，不假装是事件等待', () => {
    const task = migrateTaskRecord(JSON.parse(legacy({ status: 'suspended' })))?.task
    expect(task?.phase.phase).toBe('waiting')
    if (task?.phase.phase !== 'waiting') return
    expect(task.phase.wait.on).toBe('external')
    expect(task.phase.wait.detail).toContain('历史挂起，原因未记录')
  })

  it('skipped 没有说明：落显式的「未写跳过原因」', () => {
    const raw = JSON.parse(legacy({ status: 'skipped', nodes: [] })) as Record<string, unknown>
    raw['nodes'] = []
    const task = migrateTaskRecord(raw)?.task
    expect(task?.phase.phase).toBe('settled')
    expect(task?.phase.phase === 'settled' ? task.phase.outcome : undefined).toEqual({
      kind: 'skipped',
      reason: '历史记录未写跳过原因',
    })
  })

  it('undone：记成人取消，并留下可撤销窗口之外的说明', () => {
    const task = migrateTaskRecord(JSON.parse(legacy({ status: 'undone' })))?.task
    expect(task?.phase.phase === 'settled' ? task.phase.outcome : undefined).toEqual({
      kind: 'abandoned',
      by: 'human',
      reason: '人取消（历史记录）',
    })
  })

  it('failed 没有失败证据：落 internal，而不是栽给配置', () => {
    const task = migrateTaskRecord(JSON.parse(legacy({ status: 'failed' })))?.task
    expect(task?.phase.phase === 'settled' ? task.phase.outcome : undefined).toMatchObject({
      kind: 'failed',
      failure: { kind: 'internal' },
    })
  })

  it('旧失败性质 fatal 归到 internal', () => {
    const raw = JSON.parse(legacy({
      status: 'failed',
      nodes: [{ id: 'n1', kind: 'rule', at: '2026-11-10T00:01:00.000Z', ok: false, detail: '炸了', failure: 'fatal' }],
    }))
    const task = migrateTaskRecord(raw)?.task
    expect(task?.phase.phase === 'settled' ? task.phase.outcome : undefined).toMatchObject({
      kind: 'failed',
      failure: { kind: 'internal', node: 'rule' },
    })
  })

  it('failure 缺失时按旧文案判性质，判不准的一律 internal', () => {
    const cases: readonly (readonly [string, string])[] = [
      ['没有配置分类模型（triage.model）', 'config'],
      ['等超时：等会话干完', 'transient'],
      ['认不出来这是什么', 'input'],
      ['别的原因', 'internal'],
    ]
    for (const [detail, kind] of cases) {
      const raw = JSON.parse(legacy({
        status: 'failed',
        nodes: [{ id: 'n1', kind: 'rule', at: '2026-11-10T00:01:00.000Z', ok: false, detail }],
      }))
      const task = migrateTaskRecord(raw)?.task
      const outcome = task?.phase.phase === 'settled' ? task.phase.outcome : undefined
      expect(outcome, detail).toMatchObject({ kind: 'failed', failure: { kind } })
    }
  })

  it('旧 progress.pending 的四种等待都认得出', () => {
    const cases: readonly (readonly [Readonly<Record<string, unknown>>, string])[] = [
      [{ on: 'human', token: 'human:1', detail: '等你确认' }, 'human'],
      [{ on: 'timer', token: 'timer:1', dueAt: '2026-11-10T01:00:00.000Z', detail: '等一小时' }, 'time'],
      [{ on: 'event', token: 'session:s-1', detail: '等会话' }, 'session'],
      [{ on: 'event', token: 'http:abc', detail: '等回调' }, 'external'],
    ]
    for (const [pending, on] of cases) {
      const raw = JSON.parse(legacy({
        status: 'suspended',
        progress: { pending, done: [], satisfied: [], ready: [], suspends: 1 },
      }))
      const task = migrateTaskRecord(raw)?.task
      expect(task?.phase.phase === 'waiting' ? task.phase.wait.on : undefined, JSON.stringify(pending)).toBe(on)
    }
  })
})

describe('tasks.json 装载时升级', () => {
  it('升完备份原文、改写新结构，第二次装载不再转换', async () => {
    const dir = await scratch()
    const path = join(dir, 'tasks.json')
    const original = JSON.stringify({ version: 1, tasks: FIXTURE.tasks }, null, 2)
    await writeFile(path, original, 'utf8')

    const store = createTaskStore(path)
    const report = await store.load()
    expect(report.converted).toBe(FIXTURE.tasks.length)
    expect(report.dropped).toBe(0)
    expect(report.total).toBe(FIXTURE.tasks.length)
    expect(report.backup).toBe(`${path}.pre-v2.json`)

    // 备份就是升级前那一刻的原文，一条不少。
    const backup = JSON.parse(await readFile(`${path}.pre-v2.json`, 'utf8')) as { tasks: readonly unknown[] }
    expect(backup.tasks).toHaveLength(FIXTURE.tasks.length)
    expect(JSON.parse(original) as unknown).toEqual(backup)

    // 盘上现在是新结构。
    const written = JSON.parse(await readFile(path, 'utf8')) as { version: number; tasks: readonly Task[] }
    expect(written.version).toBe(TASK_MIGRATION_VERSION)
    expect(written.tasks).toHaveLength(FIXTURE.tasks.length)
    expect(written.tasks.every(task => task.phase !== undefined && task.handling !== undefined)).toBe(true)

    // 第二次启动：同一条数据不再被当成旧结构。
    const again = createTaskStore(path)
    const second = await again.load()
    expect(second.converted).toBe(0)
    expect(second.dropped).toBe(0)
    expect(second.total).toBe(FIXTURE.tasks.length)
    expect(again.list()).toEqual(store.list())
  })
})

describe('SQLite 装载时升级', () => {
  it('旧 tasks.json 灌进空库时一并升级，二次装载幂等', async () => {
    // SQLite 的句柄在进程内没有关（仓契约里也没有 close）：Windows 上删目录会 EBUSY，
    // 所以这个用例把目录交给系统临时目录，不进 `paths` 的清理列表。
    const dir = mkdtempSync(join(tmpdir(), 'dsh-decision-migrate-sqlite-'))
    await writeFile(join(dir, 'tasks.json'), JSON.stringify({ version: 1, tasks: FIXTURE.tasks }), 'utf8')
    const logs: string[] = []
    const store = await createSqliteTaskStore(dir, line => logs.push(line))
    const report = await store.load()
    expect(report.converted).toBe(FIXTURE.tasks.length)
    expect(report.dropped).toBe(0)
    expect(store.count()).toBe(FIXTURE.tasks.length)
    // 回滚点是升级前的原文。
    await expect(access(join(dir, 'tasks.pre-v2.json'))).resolves.toBeUndefined()
    expect(logs.join('\n')).toContain('导入')

    const second = await (await createSqliteTaskStore(dir, line => logs.push(line))).load()
    expect(second.converted).toBe(0)
    expect(second.total).toBe(FIXTURE.tasks.length)
  })
})

describe('包名改名（dsh-console → dsh-workbench）', () => {
  /** 一条 v2 形状、但身份串还是旧前缀的记录：改名之前就按新结构落盘的那批。 */
  const CURRENT_WITH_LEGACY = {
    id: 'task-renamed',
    connector: 'dsh',
    triggerId: 'console:tool',
    key: 'console:tool:session-1',
    eventKey: 'console:tool:session-1',
    title: '改个名',
    at: '2026-11-20T00:00:00.000Z',
    updatedAt: '2026-11-20T00:00:00.000Z',
    phase: { phase: 'settled', at: '2026-11-20T00:00:00.000Z', outcome: { kind: 'succeeded' } },
    handling: { kind: 'closed', at: '2026-11-20T00:00:00.000Z', by: 'human' },
    nodes: [],
    event: { type: 'tool.invoked', source: 'console', payload: null, dedupeKey: 'console:tool:session-1' },
    vars: {},
  }

  it('形状已是新的、身份串还是旧的：照样改写一次，改完不再重复', () => {
    const migrated = migrateTaskRecord(CURRENT_WITH_LEGACY)
    expect(migrated?.converted).toBe(true)
    expect(migrated?.task.triggerId).toBe('workbench:tool')
    expect(migrated?.task.key).toBe('workbench:tool:session-1')
    expect(migrated?.task.eventKey).toBe('workbench:tool:session-1')
    expect(migrated?.task.event.source).toBe('workbench')
    expect(migrated?.task.event.dedupeKey).toBe('workbench:tool:session-1')

    // 改完再迁一次：不能再算"转换过"，否则每次启动都备份一遍。
    const again = migrateTaskRecord(JSON.parse(JSON.stringify(migrated?.task)) as unknown)
    expect(again?.converted).toBe(false)
    expect(again?.task).toEqual(migrated?.task)
  })

  it('装载时改写并写回盘：历史任务不丢，第二次不再转换', async () => {
    const dir = await scratch()
    const path = join(dir, 'tasks.json')
    await writeFile(path, JSON.stringify({ version: 2, tasks: [CURRENT_WITH_LEGACY] }, null, 2), 'utf8')

    const store = createTaskStore(path)
    const report = await store.load()
    expect(report.converted).toBe(1)
    expect(report.total).toBe(1)
    expect(report.backup).toBe(`${path}.pre-v2.json`)

    const written = JSON.parse(await readFile(path, 'utf8')) as { version: number; tasks: readonly Task[] }
    expect(written.version).toBe(TASK_MIGRATION_VERSION)
    expect(written.tasks[0]?.triggerId).toBe('workbench:tool')
    expect(written.tasks[0]?.event.source).toBe('workbench')

    const second = await createTaskStore(path).load()
    expect(second.converted).toBe(0)
    expect(second.total).toBe(1)
  })

  it('历史夹具里靠旧连接器记下的身份串，也一起改到现在的前缀', () => {
    for (const raw of FIXTURE.tasks) {
      const task = migrateTaskRecord(raw)?.task
      if (task === undefined) continue
      expect(task.triggerId.startsWith('console:')).toBe(false)
      expect(task.key.startsWith('console:')).toBe(false)
      if (task.eventKey !== undefined) expect(task.eventKey.startsWith('console:')).toBe(false)
      expect(task.event.source).not.toBe('console')
      if (task.event.dedupeKey !== undefined) expect(task.event.dedupeKey.startsWith('console:')).toBe(false)
    }
  })

  it('事件类型里的旧命名空间也改：执行体按 event.type 挑触发器，漏改就找不到事件流', () => {
    const raw = {
      ...CURRENT_WITH_LEGACY,
      event: { type: 'console.tool.invoked', source: 'console', payload: null, dedupeKey: 'console:tool:session-1' },
      nodes: [
        {
          id: 'node-0',
          kind: 'trigger',
          at: '2026-11-20T00:00:00.000Z',
          ok: true,
          detail: '收到：改个名',
          data: { triggerId: 'console:tool', eventType: 'console.tool.invoked', source: 'console' },
        },
      ],
    }
    const migrated = migrateTaskRecord(raw)
    expect(migrated?.converted).toBe(true)
    expect(migrated?.task.event.type).toBe('workbench.tool.invoked')
    expect(migrated?.task.triggerId).toBe('workbench:tool')
    // 节点 data 是那一刻的历史快照，不跟着改写——改写它等于伪造当时发生的事。
    expect((migrated?.task.nodes[0]?.data as { eventType?: string } | undefined)?.eventType).toBe('console.tool.invoked')

    const again = migrateTaskRecord(JSON.parse(JSON.stringify(migrated?.task)) as unknown)
    expect(again?.converted).toBe(false)
  })
})

