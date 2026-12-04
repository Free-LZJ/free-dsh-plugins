import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { TaskEngine } from '../src/task/engine.ts'
import type { TaskConnector } from '../src/task/connector.ts'

const VOCABULARY = {
  normalizeCondition: (input: unknown) => {
    if (typeof input !== 'object' || input === null) return undefined
    const kind = (input as Record<string, unknown>)['kind']
    return typeof kind === 'string' ? { kind } : undefined
  },
  normalizeAction: (input: unknown) => {
    if (typeof input !== 'object' || input === null) return undefined
    const kind = (input as Record<string, unknown>)['kind']
    return typeof kind === 'string' ? { kind } : undefined
  },
}

function connector(): TaskConnector {
  return {
    id: 'fake',
    label: '假连接器',
    directions: ['in'],
    implemented: true,
    triggers: [{
      kind: 'trigger',
      id: 'fake:new',
      connector: 'fake',
      listensTo: ['fake.received'],
      async run() {
        return { status: 'continue', ok: true, detail: '收到', seed: { key: 'fake:1', title: '一件事' } }
      },
    }],
    actions: [],
    nodes: [],
    vocabulary: VOCABULARY,
    defaultRules: '',
  }
}

interface EngineInternals {
  readonly watcher?: unknown
  readonly timer?: unknown
  readonly reloadTimer?: unknown
  scheduleRulesReload(): void
}

function internals(engine: TaskEngine): EngineInternals {
  return engine as unknown as EngineInternals
}

describe('TaskEngine 生命周期', () => {
  it('initialize 还没完成时 stop，不会再安装 watcher / 定时器', async () => {
    const home = mkdtempSync(join(tmpdir(), 'dsh-task-engine-stop-race-'))
    const engine = new TaskEngine({ home })
    const starting = engine.start()
    engine.stop()
    await starting

    expect(internals(engine).watcher).toBeUndefined()
    expect(internals(engine).timer).toBeUndefined()
    expect(internals(engine).reloadTimer).toBeUndefined()
  })

  it('stop 后立刻 restart，旧 initialize 不会把新一轮的资源状态改成已停止', async () => {
    const home = mkdtempSync(join(tmpdir(), 'dsh-task-engine-restart-race-'))
    const engine = new TaskEngine({ home })
    const first = engine.start()
    engine.stop()
    const second = engine.start()
    await Promise.all([first, second])

    expect(internals(engine).timer).toBeDefined()
    engine.stop()
    expect(internals(engine).timer).toBeUndefined()
  })

  it('stop 会清掉规则监听的防抖 timer', async () => {
    const home = mkdtempSync(join(tmpdir(), 'dsh-task-engine-reload-timer-'))
    const engine = new TaskEngine({ home })
    engine.register(connector())
    await engine.start()

    internals(engine).scheduleRulesReload()
    expect(internals(engine).reloadTimer).toBeDefined()
    engine.stop()
    expect(internals(engine).reloadTimer).toBeUndefined()
  })
})

describe('TaskEngine 旧规则迁移', () => {
  const OLD_RULES = `version: 1
connector: fake
rules:
  - id: first
    name: 第一条
    when:
      - kind: always
    then:
      - kind: mark
  - id: second
    name: 第二条
    when: []
    then:
      - kind: mark
`

  it('启动时备份原文件、写入 v2 flow、留下幂等标记，第二次启动不重复备份', async () => {
    const home = mkdtempSync(join(tmpdir(), 'dsh-task-engine-rules-migrate-'))
    writeFileSync(join(home, 'rules.yml'), OLD_RULES, 'utf8')
    const engine = new TaskEngine({
      home,
      now: () => new Date('2026-12-02T00:00:00.000Z'),
    })
    engine.register(connector())
    await engine.start()

    const migrated = readFileSync(join(home, 'rules.yml'), 'utf8')
    expect(migrated).toContain('version: 2')
    expect(migrated).toContain('flows:')
    expect(migrated).not.toContain('version: 1')

    const backups = readdirSync(home).filter(name => name.startsWith('rules.yml.bak-before-v2-'))
    expect(backups).toHaveLength(1)
    expect(readFileSync(join(home, backups[0]!), 'utf8')).toBe(OLD_RULES)

    const markerPath = join(home, 'rules-migrated.json')
    expect(existsSync(markerPath)).toBe(true)
    expect(JSON.parse(readFileSync(markerPath, 'utf8'))).toMatchObject({
      version: 1,
      rules: 2,
      flows: 1,
      backup: join(home, backups[0]!),
    })

    const flow = engine.flowView().flows[0]
    expect(flow?.id).toBe('rules')
    expect(flow?.nodes.find(node => node.id === 'route')?.out?.map(edge => edge.to))
      .toEqual(['first__0', 'second__0', 'rest'])
    expect(engine.rules()).toMatchObject({ rules: [], flowMode: true })

    engine.stop()
    await engine.start()
    expect(readdirSync(home).filter(name => name.startsWith('rules.yml.bak-before-v2-'))).toHaveLength(1)
    engine.stop()
  })

  it('旧文件读不出来时保持原文件、不写标记，也不生成备份', async () => {
    const home = mkdtempSync(join(tmpdir(), 'dsh-task-engine-rules-invalid-'))
    const broken = 'version: 1\nrules: ['
    writeFileSync(join(home, 'rules.yml'), broken, 'utf8')
    const engine = new TaskEngine({ home })
    engine.register(connector())
    await engine.start()

    expect(readFileSync(join(home, 'rules.yml'), 'utf8')).toBe(broken)
    expect(existsSync(join(home, 'rules-migrated.json'))).toBe(false)
    expect(readdirSync(home).some(name => name.startsWith('rules.yml.bak-before-v2-'))).toBe(false)
    expect(engine.rules().error).toBeDefined()
    engine.stop()
  })
})
