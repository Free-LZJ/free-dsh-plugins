/**
 * 宿主能力的两个适配器：`subprocess` 与 `tools` 的契约和动作层要的不是一个形状。
 *
 * 线上真实失败过的两种：
 * - script 动作把 `{command,args,cwd}` 直接丢给宿主，宿主先校验 `stdlib/graceMs`，
 *   于是每一条 script 都报 `subprocess graceMs must be a positive finite number`；
 * - mcp 动作等宿主的 `tools.call`，而宿主只有 `execute`，于是每一条 mcp 都报
 *   「未挂载工具服务」。
 *
 * 这里钉住适配后的形状，宿主用假货，不碰真子进程、不碰真工具。
 *
 * @module @free-lzj/dsh-workbench/tests/ports
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createDshSessionPort, llmPortOf, subprocessPortOf, toolsPortOf } from '../src/abilities/ports.ts'
import { RunLedger } from '../src/runs/ledger.ts'

const roots: string[] = []

/** 一次性的 home；台账落盘用。 */
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-workbench-ports-'))
  roots.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** 一次 spawn 收到的启动描述（测试里要回看）。 */
interface SeenSpawn {
  argv: readonly string[]
  cwd: string
  stdio: { stdin: string; stdout: { maxBytes: number }; stderr: { maxBytes: number } }
  graceMs: number
}

/** 一台只负责记录与回话的假宿主 subprocess。 */
function fakeSubprocess(options: {
  exitCode?: number | null
  stdout?: string
  stderr?: string
} = {}): { service: unknown; seen: SeenSpawn[] } {
  const seen: SeenSpawn[] = []
  const service = {
    spawn(spec: SeenSpawn) {
      seen.push(spec)
      return {
        collected: {
          stdout: { readFrom: () => ({ text: options.stdout ?? '' }) },
          stderr: { readFrom: () => ({ text: options.stderr ?? '' }) },
        },
        done: Promise.resolve({ exitCode: options.exitCode === undefined ? 0 : options.exitCode }),
      }
    },
  }
  return { service, seen }
}

/** 一台只记一次批量调用的假宿主 tools。 */
function fakeTools(result: unknown): { service: unknown; calls: unknown[] } {
  const calls: unknown[] = []
  const service = {
    execute: async (input: unknown) => {
      calls.push(input)
      return { results: [{ callId: 'x', result }] }
    },
  }
  return { service, calls }
}

describe('subprocessPortOf', () => {
  it('服务没挂或形状不对时给 undefined，由动作层说「未挂载」', () => {
    expect(subprocessPortOf(undefined)).toBeUndefined()
    expect(subprocessPortOf({ run: () => undefined })).toBeUndefined()
  })

  it('把 command+args 拼成 argv，并补上宿主必需的 stdio 与 graceMs', async () => {
    const { service, seen } = fakeSubprocess({ exitCode: 0, stdout: 'hello\n', stderr: '' })
    const port = subprocessPortOf(service)
    expect(port).toBeDefined()

    const result = await port!.spawn({ command: 'cmd', args: ['/c', 'echo hello'] })

    expect(seen).toHaveLength(1)
    expect(seen[0]!.argv).toEqual(['cmd', '/c', 'echo hello'])
    expect(seen[0]!.cwd).toBe(homedir())
    expect(seen[0]!.stdio.stdin).toBe('ignore')
    expect(seen[0]!.stdio.stdout.maxBytes).toBeGreaterThan(0)
    expect(seen[0]!.stdio.stderr.maxBytes).toBeGreaterThan(0)
    expect(Number.isFinite(seen[0]!.graceMs)).toBe(true)
    expect(seen[0]!.graceMs).toBeGreaterThan(0)
    expect(result).toEqual({ code: 0, stdout: 'hello\n', stderr: '' })
  })

  it('写了工作目录就照用；非零退出码原样回传（动作层据此判失败）', async () => {
    const { service, seen } = fakeSubprocess({ exitCode: 3, stdout: '', stderr: 'boom' })
    const port = subprocessPortOf(service)!
    const result = await port.spawn({ command: 'cmd', args: ['/c', 'exit 3'], cwd: 'D:/tmp' })
    expect(seen[0]!.cwd).toBe('D:/tmp')
    expect(result.code).toBe(3)
    expect(result.stderr).toBe('boom')
  })

  it('宿主句柄是 Promise 也照样能用', async () => {
    const service = {
      spawn: async () => ({
        collected: { stdout: { readFrom: () => ({ text: 'ok' }) } },
        done: Promise.resolve({ exitCode: 0 }),
      }),
    }
    const port = subprocessPortOf(service)!
    await expect(port.spawn({ command: 'cmd', args: [] })).resolves.toMatchObject({ code: 0, stdout: 'ok' })
  })
})

describe('会话消息的来源', () => {
  /** 一台只认会话服务、把投递消息记下来的假宿主。 */
  function fakeSessionHost(messages: unknown[]): Map<string, unknown> {
    return new Map([['sessionController', {
      async resolveAgent(sessionId: string) {
        return { agent: { session: { id: sessionId }, followup: (message: unknown) => { messages.push(message) } } }
      },
    }]])
  }

  it('投递时补上 kind：缺了它宿主判消息非法，整条会话读不出来（转述就是这么炸的）', async () => {
    const messages: unknown[] = []
    const port = createDshSessionPort(fakeSessionHost(messages), () => undefined)
    await port.followup('session-1', '你好', { plugin: 'workbench', task: 'task-1', followup: true })
    expect(messages).toHaveLength(1)
    expect((messages[0] as { source?: unknown }).source).toEqual({
      kind: 'user', plugin: 'workbench', task: 'task-1', followup: true,
    })
  })

  it('投递消息带非空 id：缺了它宿主判成「读不回来的消息」（转述就是这么炸的）', async () => {
    const messages: unknown[] = []
    const port = createDshSessionPort(fakeSessionHost(messages), () => undefined)
    await port.followup('session-1', '你好', { followup: true })
    const message = messages[0] as { id?: unknown; role?: unknown; content?: unknown }
    expect(typeof message.id).toBe('string')
    expect(message.id).not.toBe('')
    expect(message.role).toBe('user')
  })

  it('调用方显式写了 kind 就照它说的办', async () => {
    const messages: unknown[] = []
    const port = createDshSessionPort(fakeSessionHost(messages), () => undefined)
    await port.followup('session-1', '转述', { kind: 'agent-message', plugin: 'workbench' })
    expect((messages[0] as { source?: unknown }).source).toEqual({ kind: 'agent-message', plugin: 'workbench' })
  })

  it('什么出处都不写也不会漏 kind', async () => {
    const messages: unknown[] = []
    const port = createDshSessionPort(fakeSessionHost(messages), () => undefined)
    await port.followup('session-1', '你好', {})
    expect((messages[0] as { source?: unknown }).source).toEqual({ kind: 'user' })
  })
})

describe('toolsPortOf', () => {
  it('服务没挂或没有 execute 时给 undefined', () => {
    expect(toolsPortOf(undefined)).toBeUndefined()
    expect(toolsPortOf({ call: () => undefined })).toBeUndefined()
  })

  it('把 name/input 凑成一条 tool-call，arguments 是 JSON 字符串', async () => {
    const { service, calls } = fakeTools({ isError: false, value: { ok: true } })
    const port = toolsPortOf(service)!
    const output = await port.call!('mcp__x__y', { a: 1 })

    expect(output).toEqual({ ok: true })
    const batch = calls[0] as { calls: { type: string; id: string; name: string; arguments: string }[]; signal: AbortSignal }
    expect(batch.calls).toHaveLength(1)
    expect(batch.calls[0]!.type).toBe('tool-call')
    expect(batch.calls[0]!.name).toBe('mcp__x__y')
    expect(batch.calls[0]!.arguments).toBe('{"a":1}')
    expect(batch.calls[0]!.id).not.toBe('')
    expect(batch.signal).toBeInstanceOf(AbortSignal)
  })

  it('没写入参时送一个空对象，不是 undefined', async () => {
    const { service, calls } = fakeTools({ isError: false, value: 'done' })
    const port = toolsPortOf(service)!
    await port.call!('t', {})
    const batch = calls[0] as { calls: { arguments: string }[] }
    expect(batch.calls[0]!.arguments).toBe('{}')
  })

  it('工具自己报错就抛出去，让动作记失败而不是假装成功', async () => {
    const { service } = fakeTools({ isError: true, error: { name: 'ToolError', reason: '没有这个工具' } })
    const port = toolsPortOf(service)!
    await expect(port.call!('nope', {})).rejects.toThrow('没有这个工具')
  })

  it('失败结果只带 content 时，把那句话当原因', async () => {
    const { service } = fakeTools({
      isError: true,
      content: [{ type: 'text', text: 'Unknown tool: mcp__nope__x' }],
    })
    const port = toolsPortOf(service)!
    await expect(port.call!('mcp__nope__x', {})).rejects.toThrow('Unknown tool: mcp__nope__x')
  })

  it('批量里没结果也抛错', async () => {
    const service = { execute: async () => ({ results: [] }) }
    const port = toolsPortOf(service)!
    await expect(port.call!('t', {})).rejects.toThrow('没有返回结果')
  })
})

describe('llmPortOf', () => {
  /** 一台只说一句话的假宿主模型服务。 */
  function fakeLlm(behaviour: 'ok' | 'stream-throw' | 'prepare-throw', answer = 'done'): unknown {
    return {
      async prepareCall() {
        if (behaviour === 'prepare-throw') throw new Error('no adapter registered for provider "undefined"')
        return {
          config: { model: 'm' },
          async *stream() {
            if (behaviour === 'stream-throw') throw new Error('boom')
            yield { type: 'text-delta', text: answer }
          },
        }
      },
    }
  }

  const meta = {
    source: 'connector',
    purpose: 'mail-classify',
    title: '邮件分类',
    taskId: 'task-1',
    flowId: 'flow-1',
    nodeId: 'node-1',
  }

  it('服务没挂或没有 prepareCall 时给 undefined，由动作层说「未挂载」', () => {
    expect(llmPortOf(undefined)).toBeUndefined()
    expect(llmPortOf({ run: () => undefined })).toBeUndefined()
  })

  it('给了归属就记账：标题、模型、用途与 taskId/nodeId 都落行，读完算 done', async () => {
    const ledger = new RunLedger({ home: scratch(), debounceMs: 0 })
    const port = llmPortOf(fakeLlm('ok', 'todo'), ledger)!
    const controller = new AbortController()
    const call = await port.prepareCall({ provider: 'p', model: 'm' }, controller.signal, current => current, meta)

    const chunks: unknown[] = []
    for await (const chunk of call.stream({})) chunks.push(chunk)

    expect(chunks).toEqual([{ type: 'text-delta', text: 'todo' }])
    const rows = ledger.list()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      kind: 'llm',
      title: '邮件分类',
      model: 'm',
      detail: 'mail-classify',
      state: 'done',
      origin: { source: 'connector', taskId: 'task-1', flowId: 'flow-1', nodeId: 'node-1' },
    })
    expect(rows[0]?.detail).toBe('mail-classify')
  })

  it('流里抛错：行落 failed 并把异常继续抛给调用方', async () => {
    const ledger = new RunLedger({ home: scratch(), debounceMs: 0 })
    const port = llmPortOf(fakeLlm('stream-throw'), ledger)!
    const call = await port.prepareCall({ provider: 'p', model: 'm' }, new AbortController().signal, current => current, meta)

    await expect(async () => {
      for await (const _chunk of call.stream({})) {
        // 消费到抛错为止
      }
    }).rejects.toThrow('boom')

    const row = ledger.list()[0]
    expect(row?.state).toBe('failed')
    expect(row?.failure).toContain('boom')
  })

  it('连准备都没过：也要留一行 failed，不能只活在日志里', async () => {
    const ledger = new RunLedger({ home: scratch(), debounceMs: 0 })
    const port = llmPortOf(fakeLlm('prepare-throw'), ledger)!
    await expect(
      port.prepareCall({ provider: 'p', model: 'm' }, new AbortController().signal, current => current, meta),
    ).rejects.toThrow('no adapter registered')

    const row = ledger.list()[0]
    expect(row?.state).toBe('failed')
    expect(row?.failure).toContain('no adapter registered')
  })

  it('没给归属就原样透传、不记账——工作台自己的 llm 动作不能记两遍', async () => {
    const ledger = new RunLedger({ home: scratch(), debounceMs: 0 })
    const port = llmPortOf(fakeLlm('ok'), ledger)!
    const call = await port.prepareCall({ provider: 'p', model: 'm' }, new AbortController().signal, current => current)
    for await (const _chunk of call.stream({})) {
      // 读完
    }
    expect(ledger.list()).toHaveLength(0)
  })
})
