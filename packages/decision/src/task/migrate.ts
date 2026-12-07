/**
 * 旧任务记录 → 双轴模型的一次性迁移。
 *
 * 旧模型把「这一轮走到哪」和「人处理了没」压在同一个 `status` + `acknowledged` 里，
 * 于是历史数据里最常见的两条病都在盘上：一条早就闭环的任务因为没人点过「看到了」
 * 而被画成待办；一条真在等人的任务因为从没被渲染过而看起来像新的。这次迁移做的事
 * 就是把那一列压扁的枚举**拆回两条轴**，每一步都按旧字段的原始语义还原，不猜。
 *
 * 三条硬规矩（见 `rules/design-quality.md`「历史数据必须升级」）：
 *
 * 1. **独立函数**：本模块不依赖 store，可以从磁盘记录直接跑，也能单独测；
 * 2. **幂等判据是逐条形状**（有没有 `phase`），不是「数据非空」——非空判据在 2026-11-10
 *    让 43 条老记录没进 SQLite，这类判断不能靠"看起来有数据"；
 * 3. **读路径只认新结构**：迁移之后 `store` 不再有 `if (旧字段)` 分支，旧形状只活在
 *    本模块里。
 *
 * 无法从旧记录推断的值不编造：等待原因落「历史挂起，原因未记录」，跳过原因落
 * 「历史记录未写跳过原因」，失败性质判不准落 `internal`（见 {@link FailureKind}）。
 *
 * @module @free-lzj/dsh-decision/task/migrate
 */

import { DEFAULT_RUN } from './record.ts'
import type { WaitProgress, WaitStop } from './record.ts'
import type {
  Failure,
  FailureKind,
  Handling,
  Outcome,
  RunPhase,
  Task,
  TaskNodeRecord,
  Wait,
} from './record.ts'
import type { FlowProgress } from '../flow/types.ts'
import type { TaskEvent } from './event.ts'

/**
 * 迁移到的结构版本。写入审计标记，供排障判断"盘上这份数据是哪一版"。
 *
 * v3 起包含**身份改名**（见 {@link LEGACY_NAMESPACE}）：包从 `dsh-console` 改叫
 * `dsh-workbench`，盘上旧记录里的 `triggerId` / `key` / `eventKey` / 事件 `source` /
 * `dedupeKey` 都还是旧前缀。不跟着改，执行体按 `triggerId` 找不到对应的事件流，
 * 每条历史事件都会落成"没有接…的事件流"的跳过。
 */
export const TASK_MIGRATION_VERSION = 3

/** 一次记录迁移的结果。 */
export interface MigratedTask {
  readonly task: Task
  /** 这条记录原本是旧形状、被转换过（`false` 表示本来就是新形状）。 */
  readonly converted: boolean
}

/** 一批记录迁移的结果。 */
export interface TaskMigrationBatch {
  readonly tasks: readonly Task[]
  /** 被转换的条数；`0` 表示盘上已经是新形状（幂等）。 */
  readonly converted: number
  /** 认不出来、因而丢掉的条数。正常数据应为 `0`；非零要在日志里喊出来。 */
  readonly dropped: number
}

/**
 * 改名前的包名，也是旧的事件命名空间。
 *
 * 六处身份串都以它为前缀：`triggerId`（`console:tool`）、`key` 与 `eventKey`
 * （`console:tool:…`）、事件的 `type`（`console.tool.invoked`）、`source`（`console`）
 * 与 `dedupeKey`（`console:tool:…`）。必须一起改：只改一半会让新旧数据互相认不出，
 * 同一个触发点被当成两个——特别是 `event.type`，执行体按它挑触发器
 * （`runner.ts` 的 `triggers.candidates(event.type)`），改了包名不改它，重试与重放就找不到流。
 */
const LEGACY_NAMESPACE = 'console'

/** 改名后的包名，也就是现在的事件命名空间。 */
const CURRENT_NAMESPACE = 'workbench'

/** 旧模型的状态枚举；只在迁移里出现，新代码不许引用。 */
const LEGACY_STATUSES: ReadonlySet<string> = new Set([
  'running',
  'suspended',
  'done',
  'partial',
  'skipped',
  'failed',
  'undone',
])

/** 节点记录上可能出现的失败性质；`fatal` 是旧值，映射见 {@link kindOfLegacyFailure}。 */
const FAILURE_KINDS: ReadonlySet<string> = new Set(['config', 'transient', 'input', 'internal', 'fatal'])

/** 旧等待的默认超时：24 小时（与 `runner` 的 `WAIT_CEILING_MS` 同值；迁移不该 import 它）。 */
const LEGACY_CEILING_MS = 24 * 60 * 60_000

/** 判不出东西时的固定时刻，好过让解析抛错把整条记录丢掉。 */
const EPOCH = '1970-01-01T00:00:00.000Z'

/**
 * 迁移一条记录。
 * @param raw - 磁盘上的原始记录（旧形状或新形状都可以）。
 * @returns 迁移结果；`undefined` 表示这条记录认不出来，只能丢。
 */
export function migrateTaskRecord(raw: unknown): MigratedTask | undefined {
  const source = loose(raw)
  if (source === undefined) return undefined
  // 判据是**形状**：有任一轴字段就按新结构解析，否则按旧结构转换。
  const current = source['phase'] !== undefined || source['handling'] !== undefined
  const task = current ? parseCurrent(source) : migrateLegacy(source)
  if (task === undefined) return undefined
  // 形状对但身份串还带着旧命名空间的（改名之前就按新结构落盘的那些），也要改写并
  // 写回一次——判据同样是逐条字段，不是"这份数据看起来老"。
  return { task, converted: !current || hasLegacyNamespace(source) }
}

/**
 * 迁移一批记录。
 * @param raw - 磁盘上的原始记录数组。
 * @returns 迁移后的任务、被转换条数与丢弃条数。
 */
export function migrateTaskRecords(raw: readonly unknown[]): TaskMigrationBatch {
  const tasks: Task[] = []
  let converted = 0
  let dropped = 0
  for (const item of raw) {
    const migrated = migrateTaskRecord(item)
    if (migrated === undefined) {
      dropped += 1
      continue
    }
    if (migrated.converted) converted += 1
    tasks.push(migrated.task)
  }
  return { tasks, converted, dropped }
}

/* ─────────────────────────────── 身份改名 ─────────────────────────────── */

/**
 * 一个身份串是否还带着改名前的命名空间。
 * @param value - 身份串。
 * @returns 是旧命名空间时为 `true`。
 */
function legacyNamespace(value: string | undefined): boolean {
  return (
    value === LEGACY_NAMESPACE ||
    value?.startsWith(`${LEGACY_NAMESPACE}:`) === true ||
    // 事件类型是 `<命名空间>.<事件名>`（`console.tool.invoked`），冒号形式只出现在
    // triggerId / key 上，两种分隔符都得认。
    value?.startsWith(`${LEGACY_NAMESPACE}.`) === true
  )
}

/**
 * 把身份串里的旧命名空间换成新的，其余部分（节点名、会话 id…）原样保留。
 * @param value - 身份串；`undefined` 原样返回。
 * @returns 新命名空间的身份串。
 */
function renameNamespace(value: string | undefined): string | undefined {
  if (value === undefined || !legacyNamespace(value)) return value
  return `${CURRENT_NAMESPACE}${value.slice(LEGACY_NAMESPACE.length)}`
}

/**
 * 一条记录里还有没有旧命名空间的身份串。
 *
 * 判据是**逐条字段**而不是"这份数据看起来老"：v2 形状的记录也可能带着
 * `console:tool`（它们是在改名之前按新结构落盘的），只认形状会漏掉它们。
 * @param raw - 磁盘记录。
 * @returns 需要改写时为 `true`。
 */
function hasLegacyNamespace(raw: Loose): boolean {
  if (legacyNamespace(text(raw['triggerId'])) || legacyNamespace(text(raw['key'])) || legacyNamespace(text(raw['eventKey']))) {
    return true
  }
  const event = loose(raw['event'])
  return (
    event !== undefined &&
    (legacyNamespace(text(event['type'])) ||
      legacyNamespace(text(event['source'])) ||
      legacyNamespace(text(event['dedupeKey'])))
  )
}

/* ─────────────────────────────── 新结构 ─────────────────────────────── */

/**
 * 按新结构重建一条任务。
 * @param raw - 记录。
 * @returns 任务；轴字段缺失或不合法则为 `undefined`。
 */
function parseCurrent(raw: Loose): Task | undefined {
  const common = commonOf(raw)
  if (common === undefined) return undefined
  const phase = phaseOf(raw['phase'], common.id)
  const handling = handlingOf(raw['handling'])
  if (phase === undefined || handling === undefined) return undefined
  const migratedFrom = migratedFromOf(raw['migratedFrom'])
  return {
    ...common,
    phase,
    handling,
    ...(migratedFrom === undefined ? {} : { migratedFrom }),
  }
}

/**
 * 解析轴一。
 * @param raw - 相位字段。
 * @param taskId - 任务 id；只在等待缺 token 时用于拼兜底令牌。
 * @returns 相位；认不出来为 `undefined`。
 */
function phaseOf(raw: unknown, taskId: string): RunPhase | undefined {
  const source = loose(raw)
  if (source === undefined) return undefined
  switch (source['phase']) {
    case 'queued':
      return { phase: 'queued' }
    case 'running': {
      const startedAt = text(source['startedAt'])
      if (startedAt === undefined) return undefined
      const node = text(source['node'])
      return node === undefined ? { phase: 'running', startedAt } : { phase: 'running', startedAt, node }
    }
    case 'waiting': {
      const since = text(source['since'])
      const wait = waitOf(source['wait'], `migrated:${taskId}`)
      if (since === undefined || wait === undefined) return undefined
      return { phase: 'waiting', since, wait }
    }
    case 'settled': {
      const at = text(source['at'])
      const outcome = outcomeOf(source['outcome'])
      if (at === undefined || outcome === undefined) return undefined
      return { phase: 'settled', at, outcome }
    }
    default:
      return undefined
  }
}

/** 解析轴二。 */
function handlingOf(raw: unknown): Handling | undefined {
  const source = loose(raw)
  if (source === undefined) return undefined
  switch (source['kind']) {
    case 'unseen':
      return { kind: 'unseen' }
    case 'seen': {
      const at = text(source['at'])
      return at === undefined ? undefined : { kind: 'seen', at }
    }
    case 'snoozed': {
      const at = text(source['at'])
      const until = text(source['until'])
      return at === undefined || until === undefined ? undefined : { kind: 'snoozed', at, until }
    }
    case 'closed': {
      const at = text(source['at'])
      if (at === undefined) return undefined
      const reason = text(source['reason'])
      return { kind: 'closed', at, by: 'human', ...(reason === undefined ? {} : { reason }) }
    }
    default:
      return undefined
  }
}

/** 解析等待。 */
function waitOf(raw: unknown, fallbackToken: string): Wait | undefined {
  const source = loose(raw)
  if (source === undefined) return undefined
  const detail = text(source['detail']) ?? ''
  const token = text(source['token']) ?? fallbackToken
  const deadline = text(source['deadline'])
  const progress = waitProgressOf(source['progress'])
  const stopped = waitStopOf(source['stopped'])
  // 进度与停止对四种等待都适用：读路径不重建它们，写下去的字段就会在存储层被吃掉
  // （SQLite 仓储走这个严格解析，不是 JSON 原样读）。
  const head = {
    token,
    detail,
    ...(deadline === undefined ? {} : { deadline }),
    ...(progress === undefined ? {} : { progress }),
    ...(stopped === undefined ? {} : { stopped }),
  }
  switch (source['on']) {
    case 'session': {
      const sessionId = text(source['sessionId'])
      return sessionId === undefined ? undefined : { ...head, on: 'session', sessionId }
    }
    case 'human': {
      const question = text(source['question']) ?? detail
      return { ...head, on: 'human', nodeId: text(source['nodeId']) ?? '', question }
    }
    case 'time': {
      const dueAt = text(source['dueAt'])
      return dueAt === undefined ? undefined : { ...head, on: 'time', dueAt }
    }
    case 'external':
      return { ...head, on: 'external' }
    default:
      return undefined
  }
}

/** 解析等待方上报的进度。 */
function waitProgressOf(raw: unknown): WaitProgress | undefined {
  const source = loose(raw)
  if (source === undefined) return undefined
  const status = text(source['status'])
  if (status === undefined) return undefined
  const detail = text(source['detail'])
  const at = text(source['at'])
  return {
    status,
    ...(detail === undefined ? {} : { detail }),
    ...(at === undefined ? {} : { at }),
  }
}

/** 解析等待方「已经停下」的事实。 */
function waitStopOf(raw: unknown): WaitStop | undefined {
  const source = loose(raw)
  if (source === undefined) return undefined
  const reason = text(source['reason'])
  if (reason === undefined) return undefined
  const detail = text(source['detail'])
  const at = text(source['at'])
  return {
    reason,
    ...(detail === undefined ? {} : { detail }),
    ...(at === undefined ? {} : { at }),
  }
}

/** 解析结局。 */
function outcomeOf(raw: unknown): Outcome | undefined {
  const source = loose(raw)
  if (source === undefined) return undefined
  switch (source['kind']) {
    case 'succeeded':
      return { kind: 'succeeded' }
    case 'skipped':
      return { kind: 'skipped', reason: text(source['reason']) ?? '未记录跳过原因' }
    case 'abandoned': {
      const by = source['by'] === 'timeout' ? 'timeout' : 'human'
      const undoableUntil = text(source['undoableUntil'])
      return {
        kind: 'abandoned',
        by,
        reason: text(source['reason']) ?? '',
        ...(undoableUntil === undefined ? {} : { undoableUntil }),
      }
    }
    case 'failed': {
      const failure = failureOf(source['failure'])
      return failure === undefined ? undefined : { kind: 'failed', failure }
    }
    default:
      return undefined
  }
}

/** 解析失败证据。 */
function failureOf(raw: unknown): Failure | undefined {
  const source = loose(raw)
  if (source === undefined) return undefined
  const kind = nodeFailureOf(source['kind'])
  if (kind === undefined) return undefined
  return {
    kind,
    node: text(source['node']) ?? 'unknown',
    message: text(source['message']) ?? '',
  }
}

/** 解析迁移留痕。 */
function migratedFromOf(raw: unknown): Task['migratedFrom'] {
  const source = loose(raw)
  if (source === undefined) return undefined
  const status = text(source['status'])
  if (status === undefined) return undefined
  const acknowledged = flag(source['acknowledged'])
  return { status, ...(acknowledged === undefined ? {} : { acknowledged }) }
}

/**
 * 严格解析一条**已经是新结构**的记录。
 *
 * 与 {@link migrateTaskRecord} 的区别：这里不认旧结构、也不做任何补全。存储实现读自己
 * 写下的文档时用它——读路径上不该留「这条是不是旧形状」的分支，旧形状全部在 `load`
 * 那一次升级里处理掉。
 * @param raw - 记录。
 * @returns 任务；形状不合法为 undefined。
 */
export function parseTaskRecord(raw: unknown): Task | undefined {
  const source = loose(raw)
  return source === undefined ? undefined : parseCurrent(source)
}

/* ─────────────────────────────── 旧结构 ─────────────────────────────── */

/**
 * 把一条旧记录转换过来。
 *
 * 还原顺序就是旧模型写入的顺序：`status` 说这一轮停在哪，`progress.pending` 说在等
 * 什么，`acknowledged` 说人看过没。两者不互相推导——这正是迁移要拆开的东西。
 * @param raw - 旧记录。
 * @returns 任务；缺 `id` 或旧 `status` 认不出来时为 `undefined`。
 */
function migrateLegacy(raw: Loose): Task | undefined {
  const common = commonOf(raw)
  if (common === undefined) return undefined
  const status = text(raw['status'])
  if (status === undefined || !LEGACY_STATUSES.has(status)) return undefined
  const phase = legacyPhase(status, raw, common)
  if (phase === undefined) return undefined
  const handling = legacyHandling(raw, common, phase)
  const acknowledged = flag(raw['acknowledged'])
  // 旧任务有的写了 task.runId，有的只把 runId 留在节点上：这里补一次，之后读路径不再猜。
  const activeRunId = common.activeRunId ?? text(raw['runId']) ?? latestRunOf(common.nodes)
  return {
    ...common,
    ...(activeRunId === undefined ? {} : { activeRunId }),
    phase,
    handling,
    migratedFrom: { status, ...(acknowledged === undefined ? {} : { acknowledged }) },
  }
}

/**
 * 旧 `status`（+ `progress.pending`）→ 新相位。
 * @param status - 旧状态。
 * @param raw - 旧记录。
 * @param common - 两端共有的字段。
 * @returns 相位；认不出来为 `undefined`。
 */
function legacyPhase(status: string, raw: Loose, common: CommonFields): RunPhase | undefined {
  const pending = pendingOf(raw['progress'])
  switch (status) {
    case 'running': {
      // 旧执行器先写 running 再写 suspended；盘上若已是 running 却带着 pending，
      // 说明它停在等待里，只是还没翻成 suspended（或崩溃在两次写之间）。
      if (pending !== undefined) {
        return {
          phase: 'waiting',
          since: text(progressOf(raw)?.['suspendedAt']) ?? common.updatedAt,
          wait: waitFromPending(pending, common),
        }
      }
      const node = text(progressOf(raw)?.['running'])
      return { phase: 'running', startedAt: runStartOf(common), ...(node === undefined ? {} : { node }) }
    }
    case 'suspended': {
      const wait =
        pending === undefined
          ? legacyExternalWait(common)
          : waitFromPending(pending, common)
      return {
        phase: 'waiting',
        since: text(progressOf(raw)?.['suspendedAt']) ?? common.updatedAt,
        wait,
      }
    }
    case 'done':
      return { phase: 'settled', at: common.updatedAt, outcome: { kind: 'succeeded' } }
    case 'skipped':
      return {
        phase: 'settled',
        at: common.updatedAt,
        outcome: { kind: 'skipped', reason: lastDetailOf(common) ?? '历史记录未写跳过原因' },
      }
    case 'undone':
      return {
        phase: 'settled',
        at: common.updatedAt,
        outcome: { kind: 'abandoned', by: 'human', reason: '人取消（历史记录）' },
      }
    case 'partial':
    case 'failed':
      return {
        phase: 'settled',
        at: common.updatedAt,
        outcome: { kind: 'failed', failure: legacyFailureOf(common) },
      }
    default:
      return undefined
  }
}

/**
 * 旧 `acknowledged` → 新的处理态度。
 *
 * `acknowledged === false` 有两种历史含义，只能按那一轮的结局分开：
 * 成功的那一轮，旧看板已经把它渲染在「顺利做完」区，人确实见过 → `seen`；
 * 其余（在跑、在等、失败）从来没进过"看完"的语义 → `unseen`。
 * 落 `unseen` 才是安全的：它只会让一张卡继续出现在待看列，不会伪造"人已处理"。
 * @param raw - 旧记录。
 * @param common - 两端共有的字段。
 * @param phase - 已经迁移出来的相位。
 * @returns 处理态度。
 */
function legacyHandling(raw: Loose, common: CommonFields, phase: RunPhase): Handling {
  const acknowledged = flag(raw['acknowledged'])
  if (acknowledged === true) return { kind: 'closed', at: common.updatedAt, by: 'human' }
  if (acknowledged === false && phase.phase === 'settled' && phase.outcome.kind === 'succeeded') {
    return { kind: 'seen', at: common.updatedAt }
  }
  return { kind: 'unseen' }
}

/**
 * 旧等待 → 新等待。
 *
 * `token` 的前缀是旧实现里唯一的"谁在等"线索：`session:` 开头的必定是在等会话，
 * 其余按外部信号处理。`timer` 的 `dueAt` 是唤醒时刻，不是截止时间——所以它不进
 * `deadline`，而是新模型里的 `time.dueAt`。
 * @param pending - 旧的挂起描述。
 * @param common - 两端共有的字段。
 * @returns 新等待。
 */
function waitFromPending(pending: Loose, common: CommonFields): Wait {
  const detail = text(pending['detail']) ?? '历史挂起，原因未记录'
  const token = text(pending['token']) ?? `legacy:${common.id}`
  const dueAt = text(pending['dueAt'])
  const nodeId = text(pending['nodeId']) ?? ''
  switch (pending['on']) {
    case 'human':
      return {
        on: 'human',
        token,
        detail,
        nodeId,
        question: detail,
        ...(dueAt === undefined ? {} : { deadline: dueAt }),
      }
    case 'timer':
      return {
        on: 'time',
        token,
        detail,
        dueAt: dueAt ?? shiftIso(common.updatedAt, LEGACY_CEILING_MS),
      }
    default:
      if (token.startsWith('session:')) {
        return {
          on: 'session',
          token,
          detail,
          sessionId: token.slice('session:'.length),
          ...(dueAt === undefined ? {} : { deadline: dueAt }),
        }
      }
      return { on: 'external', token, detail, ...(dueAt === undefined ? {} : { deadline: dueAt }) }
  }
}

/**
 * 旧记录里"挂起"但没有 `pending` 的兜底等待。
 * @param common - 两端共有的字段。
 * @returns 外部等待；细节明说原因未记录。
 */
function legacyExternalWait(common: CommonFields): Wait {
  return {
    on: 'external',
    token: `legacy:${common.id}:suspended`,
    detail: '历史挂起，原因未记录',
  }
}

/**
 * 旧记录 → 失败证据。
 * @param common - 两端共有的字段。
 * @returns 失败证据；节点里没有任何 ok:false 时落 `internal` 并说明未记录。
 */
function legacyFailureOf(common: CommonFields): Failure {
  for (let index = common.nodes.length - 1; index >= 0; index -= 1) {
    const node = common.nodes[index]
    if (node === undefined || node.ok) continue
    const kind = kindOfLegacyFailure(node.failure, node.detail)
    return { kind, node: node.nodeId ?? node.kind, message: node.detail }
  }
  return { kind: 'internal', node: 'unknown', message: '历史记录为失败，具体原因未记录' }
}

/**
 * 失败性质的老值映射 + 文案兜底。
 *
 * 旧数据里 `fatal` 与缺失都很常见，文案是仅存的线索。**判不准落 `internal`**：
 * 把执行器自己的意外说成"去改配置"会让人白改一圈配置。
 * @param recorded - 记录上的性质（可能是旧值）。
 * @param detail - 失败原话。
 * @returns 新性质。
 */
function kindOfLegacyFailure(recorded: FailureKind | undefined, detail: string): FailureKind {
  if (recorded === 'config' || recorded === 'transient' || recorded === 'input' || recorded === 'internal') {
    return recorded
  }
  if (recorded === 'fatal') return 'internal'
  if (/没有配置|没有挂载|缺少值|没有适配器|未配置|未挂载|兜底/.test(detail)) return 'config'
  if (/等超时|timed out|timeout/.test(detail)) return 'transient'
  if (/认不出来/.test(detail)) return 'input'
  return 'internal'
}

/* ─────────────────────────────── 共用字段 ─────────────────────────────── */

/** 两条轴之外、新旧结构共有的那部分。 */
interface CommonFields {
  readonly id: string
  readonly connector: string
  readonly triggerId: string
  readonly key: string
  readonly eventKey?: string
  readonly title: string
  readonly at: string
  readonly updatedAt: string
  readonly nodes: readonly TaskNodeRecord[]
  readonly undoableUntil?: string
  readonly event: TaskEvent
  readonly vars: Readonly<Record<string, string>>
  readonly progress?: FlowProgress
  readonly activeRunId?: string
}

/**
 * 读两条轴共有的字段。
 * @param raw - 记录。
 * @returns 共有字段；缺 `id` 时为 `undefined`（没有身份的记录无法落盘）。
 */
function commonOf(raw: Loose): CommonFields | undefined {
  const id = text(raw['id'])
  if (id === undefined) return undefined
  const connector = text(raw['connector']) ?? 'unknown'
  const at = text(raw['at']) ?? text(raw['updatedAt']) ?? EPOCH
  const progress = progressOf(raw)
  const nodes = nodesOf(raw['nodes'], at)
  const eventKey = renameNamespace(text(raw['eventKey']))
  const undoableUntil = text(raw['undoableUntil'])
  // 只读新字段。旧 runId 与「从节点里猜一个」都属于旧结构的知识，只该在
  // migrateLegacy 里做一次——新结构记录没有 activeRunId 就是「没有在跑的轮次」，
  // 不能在每次读取时凭空补一个回来。
  const activeRunId = text(raw['activeRunId'])
  return {
    id,
    connector,
    triggerId: renameNamespace(text(raw['triggerId'])) ?? 'unknown',
    key: renameNamespace(text(raw['key'])) ?? id,
    title: text(raw['title']) ?? id,
    at,
    updatedAt: text(raw['updatedAt']) ?? at,
    nodes,
    event: eventOf(raw['event'], connector),
    vars: varsOf(raw['vars']),
    ...(eventKey === undefined ? {} : { eventKey }),
    ...(undoableUntil === undefined ? {} : { undoableUntil }),
    ...(progress === undefined ? {} : { progress }),
    ...(activeRunId === undefined ? {} : { activeRunId }),
  }
}

/** 读流程进度（`flow` 层自己的解析已足够严；这里只挡非对象）。 */
function progressOf(raw: Loose): FlowProgress | undefined {
  const source = loose(raw['progress'])
  return source === undefined ? undefined : (source as unknown as FlowProgress)
}

/** 读旧挂起描述。 */
function pendingOf(raw: unknown): Loose | undefined {
  const progress = loose(raw)
  return loose(progress?.['pending'])
}

/** 一轮开始的时刻：最早的节点；没有节点就用任务的创建时刻。 */
function runStartOf(common: CommonFields): string {
  return common.nodes[0]?.at ?? common.at
}

/** 最后一个节点的那行字；旧 `skipped` 记录的唯一原因来源。 */
function lastDetailOf(common: CommonFields): string | undefined {
  const last = common.nodes[common.nodes.length - 1]
  return last === undefined ? undefined : last.detail
}

/** 节点记录里最新的 `runId`；旧任务没写 `task.runId` 时用它补上 `activeRunId`。 */
function latestRunOf(nodes: readonly TaskNodeRecord[]): string | undefined {
  for (let index = nodes.length - 1; index >= 0; index -= 1) {
    const runId = nodes[index]?.runId
    if (runId !== undefined) return runId
  }
  return nodes.length > 0 ? DEFAULT_RUN : undefined
}

/** 读节点数组。宽松：缺字段用兜底值，宁可留一条不完美的记录也不丢整条任务。 */
function nodesOf(raw: unknown, fallbackAt: string): readonly TaskNodeRecord[] {
  if (!Array.isArray(raw)) return []
  const nodes: TaskNodeRecord[] = []
  for (let index = 0; index < raw.length; index += 1) {
    const source = loose(raw[index])
    if (source === undefined) continue
    const nodeId = text(source['nodeId'])
    const flowId = text(source['flowId'])
    const failure = nodeFailureOf(source['failure'])
    const actionIndex = number(source['actionIndex'])
    const sessionId = text(source['sessionId'])
    const runId = text(source['runId'])
    const data = loose(source['data'])
    nodes.push({
      id: text(source['id']) ?? `node-${index}`,
      kind: text(source['kind']) ?? 'unknown',
      at: text(source['at']) ?? fallbackAt,
      ok: source['ok'] !== false,
      detail: text(source['detail']) ?? '',
      ...(nodeId === undefined ? {} : { nodeId }),
      ...(flowId === undefined ? {} : { flowId }),
      ...(failure === undefined ? {} : { failure }),
      ...(actionIndex === undefined ? {} : { actionIndex }),
      ...(sessionId === undefined ? {} : { sessionId }),
      ...(runId === undefined ? {} : { runId }),
      ...(data === undefined ? {} : { data }),
    })
  }
  return nodes
}

/** 节点上的失败性质：只认新四值 + 旧 `fatal`（→ `internal`）。 */
function nodeFailureOf(raw: unknown): FailureKind | undefined {
  const value = text(raw)
  if (value === undefined || !FAILURE_KINDS.has(value)) return undefined
  return value === 'fatal' ? 'internal' : (value as FailureKind)
}

/** 读事件；缺事件时给一个明确的占位，而不是让整条记录丢掉。 */
function eventOf(raw: unknown, connector: string): TaskEvent {
  const source = loose(raw)
  const type = text(source?.['type'])
  if (source !== undefined && type !== undefined) {
    const dedupeKey = renameNamespace(text(source['dedupeKey']))
    return {
      type: renameNamespace(type) ?? type,
      source: renameNamespace(text(source['source'])) ?? connector,
      payload: source['payload'] ?? null,
      ...(dedupeKey === undefined ? {} : { dedupeKey }),
    }
  }
  return { type: 'legacy', source: connector, payload: null }
}

/** 读变量表：只留字符串值（模板只认字符串）。 */
function varsOf(raw: unknown): Readonly<Record<string, string>> {
  const source = loose(raw)
  if (source === undefined) return {}
  const vars: Record<string, string> = {}
  for (const [key, value] of Object.entries(source)) {
    if (typeof value === 'string') vars[key] = value
  }
  return vars
}

/**
 * ISO 时间加一段毫秒。
 * @param iso - 起点（ISO 字符串）。
 * @param delta - 毫秒。
 * @returns 新的 ISO 字符串；起点解析不了时原样返回。
 */
function shiftIso(iso: string, delta: number): string {
  const parsed = Date.parse(iso)
  return Number.isFinite(parsed) ? new Date(parsed + delta).toISOString() : iso
}

/* ─────────────────────────────── 取值工具 ─────────────────────────────── */

/** 一个普通对象。 */
type Loose = Readonly<Record<string, unknown>>

/** 对象取值；数组与 `null` 不算。 */
function loose(raw: unknown): Loose | undefined {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Loose) : undefined
}

/** 非空字符串取值。 */
function text(raw: unknown): string | undefined {
  return typeof raw === 'string' && raw !== '' ? raw : undefined
}

/** 布尔取值。 */
function flag(raw: unknown): boolean | undefined {
  return typeof raw === 'boolean' ? raw : undefined
}

/** 数字取值。 */
function number(raw: unknown): number | undefined {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : undefined
}
