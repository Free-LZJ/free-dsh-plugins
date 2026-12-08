/**
 * The session behind one leftover: who recorded it, and how to hand it back.
 *
 * An item records the session whose agent noticed the problem, because that is
 * where the context still lives ("the temp directory is still there — but which
 * one, and why?"). The panel wants two things out of it: what that session is
 * called and whether it is running, and the ability to deliver a follow-up
 * message into it.
 *
 * Both are read from host services this package deliberately does not import
 * (`agents`, `sessions`, `sessionTitle`, `sessionController`): a composition may
 * mount none of them, and the backlog still has to work — the panel then shows
 * the item without a title and lets the dispatch answer with a readable error.
 *
 * The delivery itself follows the rule the host enforces on every message it
 * logs: a user message needs an `id` and a `source.kind`, or the session records
 * something it can never read back (`lacks an identified message` /
 * `has invalid source`) while the delivery itself appears to succeed.
 *
 * @module @free-lzj/dsh-backlog/sessions
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { BacklogInputError, type BacklogSessionInfo, type BacklogSessionWorkspace } from './protocol.ts'

/** The parts of a live agent this module uses. */
interface AgentLike {
  /** The agent's own id; in this runtime it is the session id. */
  readonly id?: string
  /** Whether the agent is driving a turn right now. */
  isActive?(): boolean
  /** The persisted session behind the agent. */
  readonly session?: { readonly id?: string }
  /** Deliver one message after the current turn. */
  followup?(message: unknown): unknown
}

/** The agents service, as far as this module reads it. */
interface AgentsLike {
  list?(): readonly AgentLike[]
}

/** What resolving a session produced. */
type ResolvedAgent = { readonly agent: AgentLike } | { readonly error: unknown }

/** The session controller, as far as this module uses it. */
interface SessionControllerLike {
  resolveAgent?(sessionId: string): Promise<ResolvedAgent>
  /** Open a new session on a directory, or inside a Workspace; the runtime answers with its id. */
  create?(request: { readonly cwd?: string; readonly workspaceId?: string }): Promise<{ readonly sessionId?: string }>
  /** Give a session a name; older hosts may not expose it. */
  rename?(request: { readonly sessionId: string; readonly title: string }): Promise<unknown>
}

/** A persisted session record, as far as reading its title goes. */
interface SessionRecordLike {
  snapshotEvents?(): readonly { readonly type?: string; readonly data?: unknown }[]
}

/** One row of the session store index, as far as telling it apart goes. */
interface SessionSummaryLike {
  readonly id?: string
  readonly sessionId?: string
  readonly title?: string
}

/** The session store, as far as finding one record goes. */
interface SessionsLike {
  get?(sessionId: string): unknown
  list?(): unknown
}

/** The title projection service, when the deployment composes one. */
interface TitleServiceLike {
  get(session: unknown): { readonly title?: string } | undefined
}

/** One workspace, as far as mapping sessions to it goes. */
interface WorkspaceLike {
  readonly id?: string
  readonly title?: string
  readonly path?: string
  /** The sessions the workspace holds; the registry keeps this projected live. */
  readonly sessionIds?: readonly string[]
}

/** The workspace registry, as far as reading its list and resolving a directory goes. */
interface WorkspaceRegistryLike {
  list?(): readonly WorkspaceLike[]
  /** The Workspace owning one canonical directory, without creating or mutating one. */
  resolveByPath?(path: string): Promise<WorkspaceLike | undefined>
}

/** The longest first-message summary used when no title has been generated. */
const SUMMARY_MAX = 60

/**
 * Describe the sessions named by the open items.
 *
 * Read live on every request instead of being stored: a title changes, a session
 * gets renamed, and "running" is true only right now — caching any of it would
 * be a lie the moment the user reloads.
 * @param ctx - the Host context.
 * @param sessionIds - the ids recorded on the items the panel is showing.
 * @returns one entry per distinct id, in the order given.
 */
export async function sessionInfos(ctx: Context, sessionIds: readonly string[]): Promise<readonly BacklogSessionInfo[]> {
  const wanted: string[] = []
  for (const sessionId of sessionIds) {
    if (sessionId !== '' && !wanted.includes(sessionId)) wanted.push(sessionId)
  }
  if (wanted.length === 0) return []
  const agents = ctx.get('agents') as AgentsLike | undefined
  const sessions = ctx.get('sessions') as SessionsLike | undefined
  const titles = ctx.get('sessionTitle') as TitleServiceLike | undefined
  const running = runningSessionsOf(agents)
  const workspaces = workspacesOf(ctx, wanted)
  return Promise.all(wanted.map(async (sessionId) => {
    const title = await titleOfSession(sessions, titles, sessionId)
    const workspace = workspaces.get(sessionId)
    return {
      sessionId,
      ...(title === '' ? {} : { title }),
      running: running.has(sessionId),
      ...(workspace === undefined ? {} : { workspace }),
    }
  }))
}

/**
 * The workspace each of the named sessions belongs to.
 *
 * Workspaces own their sessions rather than the other way round, so the map is
 * built by walking the registry's live list once — the same titles the sidebar
 * shows, no persistence read and no per-session lookup. A composition without a
 * workspace registry simply answers nothing here, and the panel shows the item
 * without a workspace.
 * @param ctx - the Host context.
 * @param sessionIds - the sessions the answer will describe.
 * @returns one workspace per session that has one.
 */
function workspacesOf(ctx: Context, sessionIds: readonly string[]): ReadonlyMap<string, BacklogSessionWorkspace> {
  const registry = ctx.get('workspaceRegistry') as WorkspaceRegistryLike | undefined
  const owner = new Map<string, BacklogSessionWorkspace>()
  for (const workspace of registry?.list?.() ?? []) {
    const id = workspace.id
    const path = workspace.path
    if (typeof id !== 'string' || typeof path !== 'string') continue
    const entry: BacklogSessionWorkspace = {
      id,
      title: typeof workspace.title === 'string' ? workspace.title : '',
      path,
    }
    for (const member of workspace.sessionIds ?? []) {
      if (typeof member === 'string') owner.set(member, entry)
    }
  }
  const answer = new Map<string, BacklogSessionWorkspace>()
  for (const sessionId of sessionIds) {
    for (const variant of idVariants(sessionId)) {
      const workspace = owner.get(variant)
      if (workspace !== undefined) {
        answer.set(sessionId, workspace)
        break
      }
    }
  }
  return answer
}

/**
 * Deliver one message into an existing session.
 *
 * Prefers an agent already in memory (the common case: the panel is open in the
 * same process as the session), and falls back to resolving the session — which
 * also revives a cold one, exactly as opening it in the GUI would.
 * @param ctx - the Host context.
 * @param sessionId - where to deliver.
 * @param text - what to say.
 */
export async function dispatchToSession(ctx: Context, sessionId: string, text: string): Promise<void> {
  const message = userMessage(text)
  const agents = ctx.get('agents') as AgentsLike | undefined
  const live = liveAgentOf(agents, sessionId)
  if (live?.followup !== undefined) {
    live.followup(message)
    return
  }
  const controller = ctx.get('sessionController') as SessionControllerLike | undefined
  if (controller?.resolveAgent === undefined) {
    throw new BacklogInputError('这个部署没有会话服务（sessionController），无法投递到会话')
  }
  let resolved: ResolvedAgent
  try {
    resolved = await controller.resolveAgent(sessionId)
  } catch (error: unknown) {
    throw new BacklogInputError(`会话 ${shortId(sessionId)} 打不开：${explain(error)}`)
  }
  if ('error' in resolved) throw new BacklogInputError(`会话 ${shortId(sessionId)} 投不进去：${explain(resolved.error)}`)
  if (resolved.agent.followup === undefined) {
    throw new BacklogInputError(`会话 ${shortId(sessionId)} 不接受追加消息`)
  }
  resolved.agent.followup(message)
}

/**
 * Open a fresh session on a directory and hand it the item.
 *
 * This is the other half of dispatching: an item whose session is gone, or one
 * that deserves its own conversation, gets a session named after it and the
 * item as its first message. A deployment without a session controller refuses
 * with a sentence a person can act on, exactly like {@link dispatchToSession}.
 *
 * A directory that is already a Workspace is named as one, because the Host
 * attaches the new session to that Workspace only in the `workspaceId` form:
 * opened on a bare `cwd`, the session is written under the directory's session
 * grouping and the sidebar never shows it under that Workspace.
 * @param ctx - the Host context.
 * @param cwd - the absolute directory to open the session in.
 * @param title - the name to give the session.
 * @param text - what to deliver as its first message.
 * @returns the new session's id.
 */
export async function startInNewSession(ctx: Context, cwd: string, title: string, text: string): Promise<string> {
  const controller = ctx.get('sessionController') as SessionControllerLike | undefined
  if (controller?.create === undefined) {
    throw new BacklogInputError('这个部署没有会话服务（sessionController），无法新建会话')
  }
  const workspaceId = await workspaceIdAt(ctx, cwd)
  let created: { readonly sessionId?: string }
  try {
    created = await controller.create(workspaceId === undefined ? { cwd } : { workspaceId })
  } catch (error: unknown) {
    throw new BacklogInputError(`在 ${cwd} 新建会话失败：${explain(error)}`)
  }
  const sessionId = created.sessionId
  if (sessionId === undefined || sessionId === '') {
    throw new BacklogInputError(`在 ${cwd} 新建会话失败：宿主没有返回会话 id`)
  }
  // The title is a convenience: a host that will not rename still gets the item.
  if (controller.rename !== undefined) {
    try {
      await controller.rename({ sessionId, title })
    } catch {
      // Keep going: the message matters more than the name.
    }
  }
  await dispatchToSession(ctx, sessionId, text)
  return sessionId
}

/**
 * The Workspace owning one directory, when the registry can tell.
 *
 * An absent registry, an absent method, and a path that no longer resolves all
 * answer the same way: the caller opens the session on the bare directory, which
 * is what this panel did before Workspaces were consulted at all.
 * @param ctx - the Host context.
 * @param cwd - the absolute directory requested.
 * @returns the workspace id, or undefined.
 */
async function workspaceIdAt(ctx: Context, cwd: string): Promise<string | undefined> {
  const registry = ctx.get('workspaceRegistry') as WorkspaceRegistryLike | undefined
  if (registry?.resolveByPath === undefined) return undefined
  try {
    const workspace = await registry.resolveByPath(cwd)
    return typeof workspace?.id === 'string' && workspace.id !== '' ? workspace.id : undefined
  } catch {
    return undefined
  }
}

/**
 * Build a user message the host can log and read back.
 *
 * `kind` is deliberately not `user`: a delivery from this panel should not be
 * mistaken for something the person typed, and the title projection only folds
 * `user` messages into a session summary.
 * @param text - the message text.
 * @returns the message object handed to `followup`.
 */
function userMessage(text: string): Readonly<Record<string, unknown>> {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'plugin:dsh-backlog', form: 'dispatch' },
  }
}

/**
 * Which sessions have a turn running right now.
 * @param agents - the agents service, when composed.
 * @returns the session ids.
 */
function runningSessionsOf(agents: AgentsLike | undefined): ReadonlySet<string> {
  const running = new Set<string>()
  if (agents?.list === undefined) return running
  for (const agent of agents.list()) {
    if (agent.isActive?.() !== true) continue
    const sessionId = agent.session?.id ?? agent.id
    if (typeof sessionId === 'string') running.add(sessionId)
  }
  return running
}

/**
 * Find an agent already in memory.
 * @param agents - the agents service, when composed.
 * @param sessionId - the session to find.
 * @returns the agent, or undefined.
 */
function liveAgentOf(agents: AgentsLike | undefined, sessionId: string): AgentLike | undefined {
  if (agents?.list === undefined) return undefined
  for (const agent of agents.list()) {
    if ((agent.session?.id ?? agent.id) === sessionId) return agent
  }
  return undefined
}

/** The prefix the runtime puts in front of a session's UUID. */
const SESSION_PREFIX = 'session-'

/**
 * The title shown for a session.
 *
 * Both sources are best-effort: `get` answers for sessions this process has
 * loaded, `list` for the ones it has entered. An empty answer therefore means
 * "not loaded here", never "deleted" — the panel prints the short id rather than
 * claiming the session is gone.
 * @param sessions - the session store, when composed.
 * @param titles - the title projection service, when composed.
 * @param sessionId - the session to title.
 * @returns the title, or `''`.
 */
async function titleOfSession(
  sessions: SessionsLike | undefined,
  titles: TitleServiceLike | undefined,
  sessionId: string,
): Promise<string> {
  const record = await recordOf(sessions, sessionId)
  if (record !== undefined) {
    const title = titleOf(record, titles)
    if (title !== '') return title
  }
  return (await listedTitleOf(sessions, sessionId)) ?? ''
}

/**
 * Find one persisted session record.
 *
 * The store may answer synchronously or with a promise, and an id may be keyed
 * with or without its `session-` prefix — both are tried rather than guessed.
 * @param sessions - the session store, when composed.
 * @param sessionId - the session to find.
 * @returns the record, or undefined.
 */
async function recordOf(sessions: SessionsLike | undefined, sessionId: string): Promise<SessionRecordLike | undefined> {
  if (sessions?.get === undefined) return undefined
  for (const variant of idVariants(sessionId)) {
    try {
      const value = await settled(sessions.get(variant))
      if (value !== undefined && value !== null && typeof value === 'object') return value as SessionRecordLike
    } catch {
      // Try the next spelling.
    }
  }
  return undefined
}

/**
 * The title the index carries for a session.
 * @param sessions - the session store, when composed.
 * @param sessionId - the session to find.
 * @returns its title (`''` when the index has no title for it), or undefined.
 */
async function listedTitleOf(sessions: SessionsLike | undefined, sessionId: string): Promise<string | undefined> {
  if (sessions?.list === undefined) return undefined
  let listed: unknown
  try {
    listed = await settled(sessions.list())
  } catch {
    return undefined
  }
  if (!Array.isArray(listed)) return undefined
  const variants = idVariants(sessionId)
  for (const entry of listed) {
    if (typeof entry === 'string') {
      if (variants.includes(entry)) return ''
      continue
    }
    if (entry === null || typeof entry !== 'object') continue
    const summary = entry as SessionSummaryLike
    const id = typeof summary.id === 'string' ? summary.id : summary.sessionId
    if (id === undefined || !variants.includes(id)) continue
    return typeof summary.title === 'string' ? summary.title.trim() : ''
  }
  return undefined
}

/**
 * The spellings an id may be keyed under.
 * @param sessionId - the id as recorded.
 * @returns the id first, then its bare form and its prefixed form.
 */
function idVariants(sessionId: string): readonly string[] {
  const bare = sessionId.startsWith(SESSION_PREFIX) ? sessionId.slice(SESSION_PREFIX.length) : sessionId
  return bare === sessionId ? [sessionId] : [sessionId, bare, `${SESSION_PREFIX}${bare}`]
}

/**
 * Await a value that may or may not be a promise.
 * @param value - the value.
 * @returns the settled value.
 */
async function settled(value: unknown): Promise<unknown> {
  return await value
}

/**
 * The title to show for a session: the projection first, then its first human
 * message as a summary. Both are best-effort; an empty answer is legitimate.
 * @param record - the persisted session, when the store found it.
 * @param titles - the title service, when composed.
 * @returns the title, or `''`.
 */
function titleOf(record: SessionRecordLike | undefined, titles: TitleServiceLike | undefined): string {
  if (record === undefined) return ''
  let projected = ''
  try {
    projected = titles?.get(record)?.title?.trim() ?? ''
  } catch {
    projected = ''
  }
  if (projected !== '') return projected
  for (const event of record.snapshotEvents?.() ?? []) {
    if (event.type !== 'user/message') continue
    const text = userText(event.data)
    if (text !== '') return summarize(text)
  }
  return ''
}

/**
 * Read the text of one `user/message` payload.
 * @param data - the event's data, untyped at this boundary.
 * @returns the concatenated text blocks, or `''`.
 */
function userText(data: unknown): string {
  if (typeof data !== 'object' || data === null) return ''
  const source = (data as { readonly source?: { readonly kind?: string } }).source
  if (source?.kind !== 'user') return ''
  const content = (data as { readonly content?: readonly { readonly type?: string; readonly text?: string }[] }).content
  if (!Array.isArray(content)) return ''
  return content
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text as string)
    .join('\n')
}

/**
 * Keep one printable line, short enough for a card.
 * @param text - the message text.
 * @returns the summary.
 */
function summarize(text: string): string {
  const line = text.split(/\r?\n/).map((part) => part.trim()).find((part) => part !== '') ?? ''
  return line.length > SUMMARY_MAX ? `${line.slice(0, SUMMARY_MAX)}…` : line
}

/**
 * The short form of a session id, for a message a person reads.
 * @param sessionId - the full id.
 * @returns the first eight characters.
 */
function shortId(sessionId: string): string {
  const bare = sessionId.startsWith(SESSION_PREFIX) ? sessionId.slice(SESSION_PREFIX.length) : sessionId
  return bare.slice(0, 8)
}

/**
 * A sentence for a thrown value.
 * @param error - whatever was thrown.
 * @returns its message.
 */
function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * A failure a person can act on.
 *
 * The runtime's own words are kept when they already explain themselves. The one
 * worth translating is a session another DSH process holds: "already owned by an
 * active write handle" reads like a defect rather than a fact about that session.
 * @param error - whatever was thrown.
 * @returns one sentence.
 */
function explain(error: unknown): string {
  const message = describe(error)
  if (/already owned by an active write handle/i.test(message)) {
    return '这个会话正被另一个 DSH 进程占用，先在那边关掉它，或者直接在那里打开这条会话'
  }
  return message
}
