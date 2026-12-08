/**
 * 任务仓：`tasks.json` 的读写。
 *
 * 只做存储，不做判断。四个刻意的取舍：
 *
 * 1. **按字段重建**而不是把磁盘对象整个展开：旧版本写下的键不会跟着混进下一次落盘，
 *    记录的形状只有这一个来源——但重建只做一次，读路径上不保留"旧结构长什么样"的
 *    分支（旧形状全部收在 {@link ./migrate.ts} 里）。
 * 2. **认不出的记录丢掉**而不是让整份文件作废：一条坏记录不该让用户的历史全没。
 * 3. **写是串行的**（`serialWriter`）：一次 `emit` 可能同时追加几格，乱序写会把后
 *    面的覆盖成前面的。
 * 4. **结构变化就地升级**：`load` 发现旧形状时先备份原文、再把整份文件换成新结构，
 *    返回的报告让上层能写审计标记。幂等判据是**逐条形状**，不是"文件里有没有东西"。
 *
 * @module @free-lzj/dsh-decision/task/store
 */

import { readFile, writeFile, access } from 'node:fs/promises'
import { serialWriter } from '../store.ts'
import { isRecord } from '../config.ts'
import { migrateTaskRecords, TASK_MIGRATION_VERSION } from './migrate.ts'
import { createSqliteTaskStore } from './sqlite-store.ts'
import { writeMigrationBackup } from './task-migrations.ts'
import type { NodePatch, Task, TaskNodeRecord, TaskPatch } from './record.ts'

/** `tasks.json` 的形状；`version` 就是结构版本。 */
interface TasksFile {
  readonly version: typeof TASK_MIGRATION_VERSION
  readonly tasks: readonly Task[]
}

/**
 * 一次装载的结果。
 *
 * 上层要它来回答三个问题：盘上原来是什么结构（`converted`）、有没有留备份
 * （`backup`）、有没有认不出来被丢的（`dropped`）。`converted > 0` 只有在**第一次**
 * 读旧数据时出现——之后每次都是 `0`，这就是幂等的证据。
 */
export interface TaskLoadReport {
  /** 现在仓里有几条。 */
  readonly total: number
  /** 这次被从旧结构转换的条数。 */
  readonly converted: number
  /** 认不出来、被丢掉的条数；正常数据应为 `0`。 */
  readonly dropped: number
  /** 迁移前原文的备份路径（只在 `converted > 0` 且第一次迁移时给出）。 */
  readonly backup?: string
}

/** 仓的接口。 */
export interface TaskStore {
  /** 从磁盘读；坏文件回落成空历史。旧结构会被就地升级并报告。 */
  load(): Promise<TaskLoadReport>
  /** 最新活动在前。 */
  list(): readonly Task[]
  get(id: string): Task | undefined
  /** 按任务身份找（同一件事的后续事件归到它）。 */
  byKey(key: string): Task | undefined
  /** 按事件身份找（`dedupeKey` 命中时用）。 */
  byEventKey(eventKey: string): Task | undefined
  /** 建一个任务并落盘。 */
  create(task: Task): Promise<Task>
  /** 追加一格；返回更新后的任务。 */
  appendNode(taskId: string, node: TaskNodeRecord): Promise<Task | undefined>
  /** 就地改一格（会话状态回写、延迟动作回填结果）。 */
  patchNode(taskId: string, nodeId: string, patch: NodePatch): Promise<Task | undefined>
  /** 就地改任务的相位或处理态度。 */
  patch(taskId: string, patch: TaskPatch): Promise<Task | undefined>
  /** 一次性导入迁移出来的任务（已存在同 id 的跳过）。 */
  importTasks(tasks: readonly Task[]): Promise<number>
  /** Back up raw persisted records, then transform current tasks without replacing their ids. */
  migrate(migrateTask: (task: Task) => Task, backupPath: string): Promise<number>
  /** 按保留策略裁剪并落盘。 */
  trim(options: { readonly limit: number; readonly days: number }, now: Date): Promise<void>
  /** 现在的任务数。 */
  count(): number
}

/**
 * 打开任务仓。
 * @param path - `tasks.json` 的绝对路径；测试指到临时目录。
 * @returns 仓。
 */
export function createTaskStore(path: string): TaskStore {
  const write = serialWriter()
  let tasks: Task[] = []

  /** 落盘一次。 */
  async function persist(): Promise<void> {
    const file: TasksFile = { version: TASK_MIGRATION_VERSION, tasks }
    await write(path, `${JSON.stringify(file, null, 2)}\n`)
  }

  /** 就地换一条任务；找不到返回 undefined。 */
  function replace(taskId: string, change: (current: Task) => Task): Task | undefined {
    const index = tasks.findIndex(task => task.id === taskId)
    const current = tasks[index]
    if (current === undefined) return undefined
    const updated = change(current)
    tasks = [...tasks.slice(0, index), updated, ...tasks.slice(index + 1)]
    return updated
  }

  return {
    async load() {
      const raw = await readText(path)
      if (raw === undefined) {
        tasks = []
        return { total: 0, converted: 0, dropped: 0 }
      }
      const list = recordsOf(raw)
      const { tasks: migrated, converted, dropped } = migrateTaskRecords(list)
      tasks = [...migrated]
      // 只有真的转换过才重写：坏记录（dropped）不该因为一次读就被永久删掉。
      if (converted === 0) return { total: tasks.length, converted, dropped }
      const backup = await backupOnce(path, raw)
      await persist()
      return { total: tasks.length, converted, dropped, ...(backup === undefined ? {} : { backup }) }
    },
    list: () => [...tasks],
    get: id => tasks.find(task => task.id === id),
    byKey: key => tasks.find(task => task.key === key),
    byEventKey: eventKey => tasks.find(task => task.eventKey === eventKey),
    async create(task) {
      tasks = [task, ...tasks]
      await persist()
      return task
    },
    async appendNode(taskId, node) {
      const updated = replace(taskId, current => ({
        ...current,
        nodes: [...current.nodes, node],
        updatedAt: node.at,
      }))
      if (updated !== undefined) await persist()
      return updated
    },
    async patchNode(taskId, nodeId, patch) {
      const updated = replace(taskId, current => ({
        ...current,
        nodes: current.nodes.map(node => node.id === nodeId
          ? {
              ...node,
              ...(patch.detail === undefined ? {} : { detail: patch.detail }),
              ...(patch.ok === undefined ? {} : { ok: patch.ok }),
              ...(patch.failure === undefined ? {} : { failure: patch.failure }),
              ...(patch.data === undefined ? {} : { data: { ...node.data, ...patch.data } }),
            }
          : node),
        updatedAt: new Date().toISOString(),
      }))
      if (updated !== undefined) await persist()
      return updated
    },
    async patch(taskId, patch) {
      const updated = replace(taskId, current => ({
        ...current,
        ...(patch.phase === undefined ? {} : { phase: patch.phase }),
        ...(patch.handling === undefined ? {} : { handling: patch.handling }),
        ...(patch.undoableUntil === undefined ? {} : { undoableUntil: patch.undoableUntil }),
        ...(patch.progress === undefined ? {} : { progress: patch.progress }),
        ...(patch.vars === undefined ? {} : { vars: patch.vars }),
        ...(patch.activeRunId === undefined ? {} : { activeRunId: patch.activeRunId }),
        updatedAt: patch.updatedAt ?? new Date().toISOString(),
      }))
      if (updated !== undefined) await persist()
      return updated
    },
    async importTasks(imported) {
      const known = new Set(tasks.map(task => task.id))
      const fresh = imported.filter(task => !known.has(task.id))
      if (fresh.length === 0) return 0
      tasks = [...tasks, ...fresh].sort((left, right) => right.at.localeCompare(left.at))
      await persist()
      return fresh.length
    },
    async migrate(migrateTask, backupPath) {
      let raw: string
      try {
        raw = await readFile(path, 'utf8')
      } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        raw = JSON.stringify({ version: TASK_MIGRATION_VERSION, tasks })
      }
      await writeMigrationBackup(backupPath, raw)
      const next = tasks.map(migrateTask)
      const changed = next.filter((task, index) => task !== tasks[index]).length
      tasks = next
      // Persist even a retried migration whose earlier write failed after updating memory.
      await persist()
      return changed
    },
    async trim({ limit, days }, now) {
      // days: 0 是「不按天数裁」，不是「全部过期」——后者会把历史一次清空。
      const floor = days > 0 ? now.getTime() - days * 24 * 60 * 60 * 1000 : Number.NEGATIVE_INFINITY
      // 顺序不能依赖数组现有次序：文件若是「旧在前」，`slice` 裁掉的就是**最新**的
      // （2026-11-11 真机踩到：44 条被裁成 2 条）。一律按 `updatedAt` 由新到旧再截。
      const active = tasks.filter(task => task.phase.phase !== 'settled')
      const ordered = tasks
        .filter(task => task.phase.phase === 'settled' && Date.parse(task.updatedAt) >= floor)
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
      // limit: 0 同样是「不限条数」，不是「全删」。
      const kept = [...active, ...(limit > 0 ? ordered.slice(0, limit) : ordered)]
      if (kept.length === tasks.length) return
      tasks = kept
      await persist()
    },
    count: () => tasks.length,
  }
}

/**
 * 读文件正文。
 * @param path - 文件路径。
 * @returns 正文；文件不存在或读不了为 `undefined`。
 */
async function readText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8')
  } catch {
    return undefined
  }
}

/**
 * 从文件正文里取记录数组。
 *
 * 两种历史形状都接受：`{ version, tasks }` 与裸数组。解析失败给空数组——一条坏
 * 文件不该让用户看到崩溃，但也不能悄悄覆盖它（{@link backupOnce} 只在转换时写备份，
 * 这里不写，所以原文还在盘上）。
 * @param text - 文件正文。
 * @returns 原始记录数组。
 */
function recordsOf(text: string): readonly unknown[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return []
  }
  if (Array.isArray(parsed)) return parsed
  if (isRecord(parsed) && Array.isArray(parsed['tasks'])) return parsed['tasks']
  return []
}

/**
 * 备份迁移前的原文，只做一次。
 *
 * 名字固定为 `<file>.pre-v2.json`：它记录的是"升级前那一刻盘上是什么"，之后再迁移
 * 也不该覆盖它——否则回滚点会被后来的数据污染。
 * @param source - 原文件。
 * @param text - 原文。
 * @returns 备份路径；已存在或写失败为 `undefined`。
 */
async function backupOnce(source: string, text: string): Promise<string | undefined> {
  const target = `${source}.pre-v2.json`
  try {
    await access(target)
    return undefined
  } catch {
    // 不存在才写。
  }
  try {
    await writeFile(target, text, 'utf8')
    return target
  } catch {
    return undefined
  }
}

/**
 * 一个永远指向「当前实现」的门面。
 *
 * 存储实现在启动时才确定（有 SQLite 就用，没有回落 JSON），而 runner 在构造时
 * 已经拿到了引用。门面让「换实现」变成换一个内部指针，持有者不必知道。
 * @param current - 取当前实现。
 * @returns 同一个对象、转发到当前实现。
 */
export function forwardingStore(current: () => TaskStore): TaskStore {
  return {
    load: () => current().load(),
    list: () => current().list(),
    get: id => current().get(id),
    byKey: key => current().byKey(key),
    byEventKey: key => current().byEventKey(key),
    create: task => current().create(task),
    appendNode: (taskId, node) => current().appendNode(taskId, node),
    patchNode: (taskId, nodeId, patch) => current().patchNode(taskId, nodeId, patch),
    patch: (taskId, patch) => current().patch(taskId, patch),
    importTasks: tasks => current().importTasks(tasks),
    migrate: (migrateTask, backupPath) => current().migrate(migrateTask, backupPath),
    trim: (options, now) => current().trim(options, now),
    count: () => current().count(),
  }
}

/** 存储实现的名字，给日志与页面用。 */
export type TaskStoreKind = 'sqlite' | 'json'

/**
 * 打开任务仓：能上 SQLite 就上，拿不到就回落 JSON。
 *
 * 只动态探测运行时驱动；本地实现静态引入，保证随单文件 npm 产物一起发布。
 * `node:sqlite` 在不同 Node/Electron 运行时不一定有，拿不到时回落——
 * 一个跑不起来的数据层比慢一点的数据层好得多。
 * @param input - 目录、兼容用文件路径、日志出口。
 * @returns 仓储实例与它实际用的实现。
 */
export async function openTaskStore(input: {
  readonly dir: string
  readonly file: string
  readonly log: (line: string) => void
}): Promise<{ readonly store: TaskStore; readonly kind: TaskStoreKind }> {
  try {
    // 先探驱动再建实现：驱动缺失时连模块都不必求值。
    await import('node:sqlite')
    return { store: await createSqliteTaskStore(input.dir, input.log), kind: 'sqlite' }
  } catch {
    // 运行时没有 node:sqlite（版本差、Electron 裁剪）——回落，绝不抛。
  }
  input.log('任务仓: SQLite 不可用，回落 JSON 文件（tasks.json）')
  return { store: createTaskStore(input.file), kind: 'json' }
}
