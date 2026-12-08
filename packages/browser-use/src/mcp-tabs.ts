/**
 * BrowserSkill's own MCP server, driven from the Host.
 *
 * Why not call the `bsk` CLI: a short-lived `bsk` cannot own a daemon inside a
 * desktop application. It tries to start one, the process inherits Electron's
 * outer Job Object, and `bsk` gives up ("still belongs to a Job Object after
 * breakaway"). A long-lived `bsk mcp` does work — it keeps the daemon as its own
 * child — which is also why the tools this plugin exposes to the model function
 * while a one-shot `bsk tab list` does not.
 *
 * So the mention menu speaks the same protocol the tools do: one `bsk mcp`
 * child, newline-delimited JSON-RPC, tools called by name.
 *
 * @module @free-lzj/dsh-browser-use/mcp-tabs
 */

import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { bskEnv } from './bsk-command.ts'
import type { BrowserTab } from './protocol.ts'

/** How long one JSON-RPC round trip may take. */
const CALL_TIMEOUT_MS = 30_000

/**
 * Listing the menu cannot afford the full call budget: the person is typing,
 * and a dead daemon has to show as "this menu section is unavailable" quickly
 * instead of freezing the menu for half a minute.
 */
const LIST_TIMEOUT_MS = 8_000

/** How long the server may take to answer `initialize`. */
const START_TIMEOUT_MS = 15_000

/** The MCP revision this client speaks; the server answers with its own. */
const PROTOCOL_VERSION = '2024-11-05'

/**
 * Prefix of the session the menu opens per browser.
 *
 * One session drives exactly one browser instance, so a person with Chrome and
 * Edge both online gets one session each; the browser name is appended to keep
 * `bsk session list` readable. With a single browser the agent's own tools
 * resolve to the same session (both halves share one caller scope).
 */
const MENTION_SESSION_NAME = 'dsh-mention'

/** One candidate executable, tried in order. */
function candidates(): readonly string[] {
  const override = process.env['DSH_BSK_PATH']
  if (override !== undefined && override !== '') return [override]
  // A desktop app does not inherit a terminal's PATH; BrowserSkill installs into
  // `~/.local/bin`, so that is the one extra place worth probing.
  return ['bsk', join(homedir(), '.local', 'bin', 'bsk.exe'), join(homedir(), '.local', 'bin', 'bsk')]
}

/**
 * Read one raw tab row into the shape the menu uses, or nothing.
 * @param value - one element of the server's `tabs` array.
 * @returns the tab, or undefined when the row cannot be described.
 */
function readTab(value: unknown): BrowserTab | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const row = value as Record<string, unknown>
  const tabId = row.tab_id
  if (typeof tabId !== 'number' || !Number.isFinite(tabId)) return undefined
  const title = typeof row.title === 'string' ? row.title.trim() : ''
  const url = typeof row.url === 'string' ? row.url.trim() : ''
  if (title === '' && url === '') return undefined
  return { tabId, title: title === '' ? url : title, url, active: row.active === true }
}

/** One browser instance the daemon knows, as `bsk_session browsers` reports it. */
export interface BrowserInstance {
  /** Daemon-assigned id; what `bsk_session start browser=` takes. */
  readonly instanceId: string
  /** Browser family, lowercase: `chrome`, `edge`, `chromium`, … */
  readonly name: string
  /** When that instance connected; ordering by it is "the order they were opened". */
  readonly connectedAtMs: number
}

/** One browser's tabs: which instance, the session driving it, and what it shows. */
export interface BrowserTabs {
  readonly browser: BrowserInstance
  /** Session bound to that instance; travels in the mention ref. */
  readonly session: string
  readonly tabs: readonly BrowserTab[]
}

/**
 * Read the `bsk_session browsers` answer into instances, oldest connection first.
 *
 * Sorting is the menu's group order, so "the order they were opened" is decided
 * here rather than by whatever order the daemon happens to serialize. Rows that
 * cannot name an instance are dropped: an id is what a session needs.
 * @param answer - the parsed tool payload.
 * @returns every browser with a usable instance id.
 */
export function parseBrowsers(answer: Record<string, unknown>): BrowserInstance[] {
  const rows = Array.isArray(answer['browsers']) ? answer['browsers'] : []
  const instances: BrowserInstance[] = []
  for (const row of rows) {
    if (typeof row !== 'object' || row === null) continue
    const record = row as Record<string, unknown>
    const instanceId = record['instance_id']
    if (typeof instanceId !== 'string' || instanceId === '') continue
    const name = typeof record['browser_name'] === 'string' ? record['browser_name'].toLowerCase() : 'browser'
    const connectedAtMs = typeof record['connected_at_ms'] === 'number' ? record['connected_at_ms'] : 0
    instances.push({ instanceId, name, connectedAtMs })
  }
  return instances.sort((a, b) => a.connectedAtMs - b.connectedAtMs)
}

/**
 * The session a `bsk_ledger status` answer names, or nothing.
 *
 * Used to adopt the session the tools half already started instead of opening a
 * second one: both halves run in the same caller scope (see `bskScopeName`), so
 * the ledger's implicit-session answer is exactly "the session my Host owns".
 * @param answer - the parsed tool answer.
 * @returns the session id, when the answer carries one.
 */
export function sessionFromLedger(answer: Record<string, unknown>): string | undefined {
  const id = answer['session_id']
  return typeof id === 'string' && id !== '' ? id : undefined
}

/**
 * Sentences the daemon and the CLI use when a session is gone.
 *
 * Only these may be retried: a stale id is the one failure this channel can fix
 * by forgetting what it cached. Anything else (a dead tab, a refused borrow) is
 * the caller's problem and retrying it would just double the damage.
 */
const STALE_SESSION = /has ended|no active session|session_stopped|session previously bound/i

/**
 * @param message - one failure sentence from `#tool`.
 * @returns whether the cached session was the problem.
 */
export function isStaleSessionFailure(message: string): boolean {
  return STALE_SESSION.test(message)
}

/** One in-flight request. */
interface Pending {
  readonly resolve: (message: unknown) => void
  readonly reject: (error: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
}

/**
 * A minimal MCP stdio client, scoped to the two calls the menu needs.
 *
 * Deliberately not `@deepseek-ai/dsh-mcp-client`: that one exists to publish a
 * server's tools to an Agent, and the menu needs a private request/response
 * channel instead. Two children is the price of the two jobs being independent —
 * they still share one caller scope (`BSK_SCOPE`, see `bskScopeName`) and this
 * channel adopts the session the tools half opened rather than starting a second
 * one, so a Host has one BrowserSkill session, not one per child.
 */
export class BskMcpChannel {
  #child: ChildProcess | undefined
  #buffer = ''
  #seq = 1
  readonly #pending = new Map<number, Pending>()
  /** One session per browser instance: a session drives exactly one browser. */
  readonly #sessions = new Map<string, string>()
  /** Session starts in flight, keyed the same way, so two openings share one start. */
  readonly #startings = new Map<string, Promise<string>>()
  #disposed = false
  /** 拉起子进程的方式；测试替换它，生产永远是真的 `spawn`。 */
  readonly #spawnProcess: typeof spawn

  /**
   * @param spawnProcess - 创建子进程的函数，默认 `node:child_process` 的 `spawn`。
   */
  constructor(spawnProcess: typeof spawn = spawn) {
    this.#spawnProcess = spawnProcess
  }

  /**
   * Tabs of every connected browser, in the order those browsers were opened.
   *
   * One session is bound to one browser instance, so "all my tabs" needs one
   * session per browser; asking with no browser at all is refused outright as
   * soon as two are online (multiple_browsers_online). A browser that cannot be
   * listed is left out rather than costing the menu the other one, and only when
   * every browser fails does a reason travel back to the person.
   * @param signal - caller cancellation; a cancelled call stops waiting, not the server.
   * @returns each reachable browser with its tabs; empty when none is connected.
   */
  async listTabsPerBrowser(signal: AbortSignal): Promise<readonly BrowserTabs[]> {
    const browsers = parseBrowsers(await this.#tool('bsk_session', { action: 'browsers' }, signal, LIST_TIMEOUT_MS))
    if (browsers.length === 0) {
      // 一个在浏览器连上 daemon 之前就起来的 `bsk mcp`，会一直给出「没有浏览器」的视角，
      // 自己却从不退出：`@` 菜单于是每次都报「浏览器不可用」，和扩展真没装长得一模一样。
      // 陈旧会话的自愈思路在这里同样成立——丢掉这个子进程，下一次 `@` 重建一个。
      this.#discardChild()
      throw new Error('browser-use: bsk is running, but no browser is connected to the daemon')
    }
    // Reusing the session the tools half already opened only makes sense while
    // one browser is online: nothing in the ledger says which browser a session
    // drives, so with two online the wrong adoption would list the wrong window.
    const adoptable = browsers.length === 1
    const answers: BrowserTabs[] = []
    let failure: Error | undefined
    for (const browser of browsers) {
      if (signal.aborted) return answers
      try {
        answers.push(await this.#tabsOf(browser, adoptable, signal))
      } catch (error: unknown) {
        // One unreachable browser is one missing section, not a failed menu.
        if (failure === undefined) failure = error instanceof Error ? error : new Error(String(error))
      }
    }
    if (answers.length === 0 && failure !== undefined) throw failure
    return answers
  }

  /**
   * One browser's tabs, retried once when the cached session had ended.
   * @param browser - the instance to ask.
   * @param adoptable - whether the scope's existing session may be reused.
   * @param signal - caller cancellation.
   * @returns the browser, the session driving it, and its tabs.
   */
  async #tabsOf(browser: BrowserInstance, adoptable: boolean, signal: AbortSignal): Promise<BrowserTabs> {
    const session = await this.#sessionFor(browser, adoptable, signal)
    try {
      return { browser, session, tabs: await this.#listUserTabs(session, signal) }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error)
      // The agent may have stopped the session between two menu openings, or the
      // browser went away. Take the sentence at its word and resolve once more.
      if (!isStaleSessionFailure(message)) throw error
      this.#sessions.delete(browser.instanceId)
      const fresh = await this.#sessionFor(browser, adoptable, signal)
      return { browser, session: fresh, tabs: await this.#listUserTabs(fresh, signal) }
    }
  }

  /**
   * List the person's tabs through one session.
   * @param session - the session to list with.
   * @param signal - caller cancellation.
   * @returns the tabs, active one first.
   */
  async #listUserTabs(session: string, signal: AbortSignal): Promise<readonly BrowserTab[]> {
    const answer = await this.#tool('bsk_tabs', { action: 'list', scope: 'user', session }, signal, LIST_TIMEOUT_MS)
    const tabs = Array.isArray(answer.tabs) ? answer.tabs : []
    const parsed: BrowserTab[] = []
    for (const row of tabs) {
      const tab = readTab(row)
      if (tab !== undefined) parsed.push(tab)
    }
    // The tab the person is looking at is the one they most likely mean.
    return [...parsed.filter(tab => tab.active), ...parsed.filter(tab => !tab.active)]
  }

  /** Stop the child this channel owns. */
  dispose(): void {
    this.#disposed = true
    for (const [id, pending] of this.#pending) {
      clearTimeout(pending.timer)
      pending.reject(new Error('browser-use: channel disposed'))
      this.#pending.delete(id)
    }
    this.#forgetSessions()
    this.#child?.kill()
    this.#child = undefined
  }

  /**
   * The session driving one browser, started on first use.
   * @param browser - the instance to drive.
   * @param adoptable - whether the shared scope's existing session may be reused.
   * @param signal - caller cancellation while waiting for the start.
   * @returns the session id.
   */
  async #sessionFor(browser: BrowserInstance, adoptable: boolean, signal: AbortSignal): Promise<string> {
    const cached = this.#sessions.get(browser.instanceId)
    if (cached !== undefined) return cached
    const running = this.#startings.get(browser.instanceId)
    if (running !== undefined) return running
    const starting = this.#resolveSession(browser, adoptable, signal)
      .then(session => {
        this.#sessions.set(browser.instanceId, session)
        return session
      })
    this.#startings.set(browser.instanceId, starting)
    // A failed resolve must not be cached, or the next menu opening never retries.
    void starting
      .finally(() => {
        if (this.#startings.get(browser.instanceId) === starting) this.#startings.delete(browser.instanceId)
      })
      .catch(() => undefined)
    return starting
  }

  /**
   * The session this channel should drive for one browser.
   * @param browser - the instance to drive.
   * @param adoptable - whether the scope's existing session may be reused.
   * @param signal - caller cancellation.
   * @returns the session id.
   */
  async #resolveSession(browser: BrowserInstance, adoptable: boolean, signal: AbortSignal): Promise<string> {
    if (adoptable) {
      const adopted = await this.#adoptSession(signal)
      if (adopted !== undefined) return adopted
    }
    const answer = await this.#tool(
      'bsk_session',
      // One browser per session, and a name that says which: two sessions
      // showing up as the same word in `bsk session list` reads like a leak.
      { action: 'start', browser: browser.instanceId, name: MENTION_SESSION_NAME + ':' + browser.name },
      signal,
    )
    const session = answer['session_id']
    if (typeof session !== 'string' || session === '') {
      throw new Error('browser-use: bsk_session start answered without a session_id')
    }
    return session
  }

  /**
   * The session the shared caller scope is already bound to, when there is one.
   *
   * `bsk_ledger status` is the read-only way to ask: with no session in the
   * request, the daemon resolves the caller scope's active session and answers
   * with its id. Every failure counts as "none" — a daemon that is down, a scope
   * never bound, a session that already ended: the `start` this falls back to is
   * where a real problem should surface, in its own words.
   * @param signal - caller cancellation.
   * @returns the session id, when the scope already has one.
   */
  async #adoptSession(signal: AbortSignal): Promise<string | undefined> {
    try {
      return sessionFromLedger(await this.#tool('bsk_ledger', { action: 'status' }, signal, LIST_TIMEOUT_MS))
    } catch {
      return undefined
    }
  }

  /**
   * 丢掉子进程，让下一次调用重新拉起一个。
   *
   * 只在「这个子进程的视角已经不可能变好」时调用：它退出本来就会清缓存、了结在途
   * 请求，所以复用同一条清理路径，而不是另写一份。
   */
  #discardChild(): void {
    const child = this.#child
    if (child === undefined) return
    this.#child = undefined
    this.#forgetSessions()
    this.#rejectAll('browser-use: bsk mcp discarded')
    child.kill()
  }

  /** Drop every cached session id so the next call resolves them again. */
  #forgetSessions(): void {
    this.#sessions.clear()
    this.#startings.clear()
  }

  /**
   * Call one MCP tool and parse its JSON answer.
   * @param name - tool name on the server.
   * @param args - tool arguments.
   * @param signal - caller cancellation.
   * @returns the parsed answer body.
   */
  async #tool(
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
    timeoutMs: number = CALL_TIMEOUT_MS,
  ): Promise<Record<string, unknown>> {
    const message = await this.#request('tools/call', { name, arguments: args }, signal, timeoutMs) as {
      result?: { content?: readonly { text?: unknown }[]; isError?: unknown }
      error?: unknown
    }
    if (message.error !== undefined) throw new Error(`browser-use: ${name} failed: ${JSON.stringify(message.error)}`)
    const text = message.result?.content?.map(part => typeof part.text === 'string' ? part.text : '').join('') ?? ''
    if (text === '') throw new Error(`browser-use: ${name} answered nothing`)
    let body: unknown
    try {
      body = JSON.parse(text)
    } catch {
      throw new Error(`browser-use: ${name} answered non-JSON: ${text.slice(0, 200)}`)
    }
    if (typeof body !== 'object' || body === null) throw new Error(`browser-use: ${name} answered ${typeof body}`)
    const record = body as Record<string, unknown>
    // The server reports CLI-level failures inside the payload, with exit codes,
    // so a `bsk` problem surfaces as this plugin's own sentence.
    if (record['code'] !== null && record['code'] !== undefined) {
      throw new Error(`browser-use: ${name}: ${String(record['message'] ?? record['hint'] ?? record['code'])}`)
    }
    return record
  }

  /**
   * One JSON-RPC round trip, starting the child when needed.
   * @param method - JSON-RPC method.
   * @param params - method parameters.
   * @param signal - caller cancellation.
   * @returns the whole response message.
   */
  async #request(
    method: string,
    params: unknown,
    signal: AbortSignal,
    timeoutMs: number = CALL_TIMEOUT_MS,
  ): Promise<unknown> {
    if (this.#disposed) throw new Error('browser-use: channel disposed')
    await this.#ensureChild(signal)
    const child = this.#child
    if (child === undefined || child.stdin === null) throw new Error('browser-use: bsk mcp is not running')
    const id = this.#seq
    this.#seq += 1
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id)
        reject(new Error(`browser-use: ${method} timed out after ${timeoutMs}ms`))
      }, timeoutMs)
      const onAbort = (): void => {
        clearTimeout(timer)
        this.#pending.delete(id)
        reject(new Error('browser-use: request cancelled'))
      }
      signal.addEventListener('abort', onAbort, { once: true })
      this.#pending.set(id, {
        resolve: message => {
          signal.removeEventListener('abort', onAbort)
          resolve(message)
        },
        reject: error => {
          signal.removeEventListener('abort', onAbort)
          reject(error)
        },
        timer,
      })
      child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
  }

  /**
   * Start the server and complete the handshake, once.
   * @param signal - caller cancellation while starting.
   */
  async #ensureChild(signal: AbortSignal): Promise<void> {
    if (this.#child !== undefined) return
    const child = await this.#spawn(signal)
    this.#child = child
    child.stdout?.on('data', (chunk: Buffer) => { this.#feed(chunk.toString('utf8')) })
    // A server that exits takes every in-flight request with it; the next `@`
    // starts a fresh one rather than waiting on a dead pipe.
    child.on('exit', () => {
      if (this.#child === child) this.#child = undefined
      // The sessions lived in that process. Keeping the ids would make every
      // later call fail with "session unknown" instead of starting new ones.
      this.#forgetSessions()
      this.#rejectAll('browser-use: bsk mcp exited')
    })
    await this.#request('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'dsh-browser-use', version: '0' },
    }, signal)
  }

  /**
   * Spawn the first candidate executable that exists.
   * @param signal - caller cancellation while spawning.
   * @returns the live child.
   */
  async #spawn(signal: AbortSignal): Promise<ChildProcess> {
    let missing: Error | undefined
    for (const command of candidates()) {
      // `env` is passed so the whole `bsk mcp` → daemon tree inherits the
      // auto-update setting; a daemon spawned by anything else would keep its own.
      const child = this.#spawnProcess(command, ['mcp'], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        env: bskEnv(),
      })
      const spawned = await new Promise<boolean>(resolve => {
        const onError = (error: NodeJS.ErrnoException): void => {
          child.removeListener('spawn', onSpawn)
          missing = error
          resolve(false)
        }
        const onSpawn = (): void => {
          child.removeListener('error', onError)
          resolve(true)
        }
        child.once('error', onError)
        child.once('spawn', onSpawn)
        signal.addEventListener('abort', () => resolve(false), { once: true })
        setTimeout(() => resolve(child.pid !== undefined), START_TIMEOUT_MS)
      })
      if (spawned && child.pid !== undefined) return child
      child.kill()
    }
    throw missing ?? new Error('browser-use: could not start `bsk mcp`; is BrowserSkill installed?')
  }

  /**
   * Parse one stdout chunk into responses.
   * @param chunk - the text that arrived.
   */
  #feed(chunk: string): void {
    this.#buffer += chunk
    for (;;) {
      const at = this.#buffer.indexOf('\n')
      if (at < 0) return
      const line = this.#buffer.slice(0, at).trim()
      this.#buffer = this.#buffer.slice(at + 1)
      if (line === '') continue
      let message: { id?: unknown }
      try {
        message = JSON.parse(line) as { id?: unknown }
      } catch {
        // Servers may log freely on stdout; a non-JSON line is not a response.
        continue
      }
      const id = message.id
      if (typeof id !== 'number') continue
      const pending = this.#pending.get(id)
      if (pending === undefined) continue
      clearTimeout(pending.timer)
      this.#pending.delete(id)
      pending.resolve(message)
    }
  }

  /**
   * Fail every in-flight request.
   * @param message - the failure sentence.
   */
  #rejectAll(message: string): void {
    for (const [id, pending] of this.#pending) {
      clearTimeout(pending.timer)
      pending.reject(new Error(message))
      this.#pending.delete(id)
    }
  }
}
