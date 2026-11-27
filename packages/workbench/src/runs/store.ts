/**
 * 执行体台账的落盘：`$DSH_HOME/dsh-workbench/runs.json`。
 *
 * 独立于偏好与通知记录，因为它的写入频率完全不同：每起一个会话、每做一次
 * 分类调用都要追加一行，而偏好只在用户点选时变。合在一份文档里等于让每次
 * 调用都重写通知队列。
 *
 * 读失败回到空台账，写走同一条临时名 + rename 路径（见 `store.ts` 的
 * `writeJson`），所以崩溃不会留下半个文件。
 *
 * @module @free-lzj/dsh-workbench/runs/store
 */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { STATE_DIR, writeJson } from '../store.ts'
import { RUNS_LIMIT, type RunRecord, type RunsFile, type RunKind, type RunState } from './types.ts'

/** 台账文件名。 */
export const RUNS_FILE = 'runs.json'

/** 三种执行体与五种状态，用来拒绝手改出来的取值。 */
const KINDS: readonly RunKind[] = ['session', 'llm', 'agent']
const STATES: readonly RunState[] = ['running', 'waiting', 'done', 'failed', 'stopped']

/** 一份空台账。 @returns 没有行的台账。 */
export function emptyRuns(): RunsFile {
  return { version: 1, runs: [] }
}

/**
 * 读台账。
 * @param home - 宿主的 home 目录（`$DSH_HOME`）。
 * @returns 落盘的行；文件缺失或坏掉时为空台账。
 */
export async function readRuns(home: string): Promise<RunsFile> {
  let text: string
  try {
    text = await readFile(join(home, STATE_DIR, RUNS_FILE), 'utf8')
  } catch {
    return emptyRuns()
  }
  try {
    return migrateRuns(JSON.parse(text) as unknown)
  } catch {
    return emptyRuns()
  }
}

/**
 * 整份替换台账。
 * @param home - 宿主的 home 目录。
 * @param file - 要落盘的台账。
 */
export async function writeRuns(home: string, file: RunsFile): Promise<void> {
  await writeJson(home, RUNS_FILE, file)
}

/**
 * 把任一历史形状迁移成当前形状。
 *
 * 认三种：最早的裸数组、只有 `runs` 的对象、以及带 `version` 的当前形状。
 * 迁移必须幂等——同一份数据迁两次结果相同——所以这里只做「挑出能画的行 + 补版本」，
 * 不做重排或去重。
 * @param value - 解析后的任意 JSON。
 * @returns 当前形状的台账。
 */
export function migrateRuns(value: unknown): RunsFile {
  if (Array.isArray(value)) return { version: 1, runs: rows(value) }
  if (typeof value !== 'object' || value === null) return emptyRuns()
  const document = value as Record<string, unknown>
  return { version: 1, runs: rows(document['runs']) }
}

/**
 * 保留能画的行，并补上旧版本缺的字段。
 * @param value - 候选数组。
 * @returns 可渲染的行。
 */
function rows(value: unknown): readonly RunRecord[] {
  if (!Array.isArray(value)) return []
  const kept: RunRecord[] = []
  for (const item of value) {
    if (typeof item !== 'object' || item === null) continue
    const record = item as Record<string, unknown>
    const kind = record['kind']
    const state = record['state']
    if (typeof record['id'] !== 'string' || record['id'] === '') continue
    if (typeof kind !== 'string' || !KINDS.includes(kind as RunKind)) continue
    if (typeof state !== 'string' || !STATES.includes(state as RunState)) continue
    const at = typeof record['at'] === 'string' ? record['at'] : new Date(0).toISOString()
    kept.push({
      id: record['id'],
      kind: kind as RunKind,
      title: typeof record['title'] === 'string' ? record['title'] : '',
      state: state as RunState,
      at,
      updatedAt: typeof record['updatedAt'] === 'string' ? record['updatedAt'] : at,
      ...(typeof record['sessionId'] === 'string' ? { sessionId: record['sessionId'] } : {}),
      ...(typeof record['workspace'] === 'string' ? { workspace: record['workspace'] } : {}),
      ...(typeof record['cwd'] === 'string' ? { cwd: record['cwd'] } : {}),
      ...(typeof record['model'] === 'string' ? { model: record['model'] } : {}),
      ...(typeof record['detail'] === 'string' ? { detail: record['detail'] } : {}),
      ...(typeof record['failure'] === 'string' ? { failure: record['failure'] } : {}),
      ...(record['hidden'] === true ? { hidden: true } : {}),
      origin: origin(record['origin']),
    })
  }
  return kept
}

/**
 * 保留归属里认识的字段。
 * @param value - 候选对象。
 * @returns 可用的归属；缺失时给一个空 source。
 */
function origin(value: unknown): RunRecord['origin'] {
  if (typeof value !== 'object' || value === null) return { source: 'unknown' }
  const record = value as Record<string, unknown>
  const source = typeof record['source'] === 'string' && record['source'] !== '' ? record['source'] : 'unknown'
  return {
    source,
    ...(typeof record['taskId'] === 'string' ? { taskId: record['taskId'] } : {}),
    ...(typeof record['flowId'] === 'string' ? { flowId: record['flowId'] } : {}),
    ...(typeof record['nodeId'] === 'string' ? { nodeId: record['nodeId'] } : {}),
    ...(typeof record['ruleId'] === 'string' ? { ruleId: record['ruleId'] } : {}),
  }
}

/**
 * 按开始时间淘汰最旧的行。
 * @param runs - 现有行。
 * @param limit - 最多保留多少行。
 * @returns 新的行数组，最新在前。
 */
export function trimRuns(runs: readonly RunRecord[], limit: number = RUNS_LIMIT): readonly RunRecord[] {
  const sorted = [...runs].sort((left, right) => right.at.localeCompare(left.at))
  return sorted.slice(0, limit)
}
