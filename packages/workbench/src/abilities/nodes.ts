/**
 * DSH 连接器贡献的**图节点**。
 *
 * 与 `abilities/actions/` 那批动作的区别不是风格，是契约：动作只能"做一件事然后
 * 报告成没成"，它**没法往上下文里写变量**（`adapt.ts` 把 `ActionOutcome.data` 丢掉
 * 了）。而判重这件事必须先算出「这张单派到第几轮」，再让下游按结论分支——所以它得是
 * 节点：{@link FlowNode.run} 可以返回 `output`（写进 `vars`）和 `next`（只走哪条出边）。
 *
 * 判断逻辑本身在同目录的 `dedupe-book.ts`（一本登记簿 + 一条"算不算新一轮"的规则），
 * 这里只负责把它接进图：填模板、验配置、记账、分支。
 *
 * @module @free-lzj/dsh-workbench/abilities/nodes
 */

import type { FlowNode, FlowNodeSpec, NodeResult } from '@free-lzj/dsh-decision'
import { fillTemplate } from '@free-lzj/dsh-decision'
import { isNewRound, readBook, writeBook } from './dedupe-book.ts'

/** 造这批节点需要的东西。 */
export interface DshFlowNodeOptions {
  /** 宿主家目录（`$DSH_HOME`）：登记簿落在它下面的状态目录里。 */
  readonly home: string
  /** 一句日志出口。 */
  readonly log?: (line: string) => void
}

/**
 * 把 `vars` 摊成模板能吃的字符串表。
 *
 * `fillTemplate` 只认字符串，而图的 `vars` 是 `unknown`：一个数字变量（轮次）不摊开
 * 就会被渲染成 `[object Object]` 或者干脆空串，两种都很难在配置里看出问题。
 * @param vars - 图上下文里的变量。
 * @returns 只含字符串的投影。
 */
function asValues(vars: Readonly<Record<string, unknown>>): Readonly<Record<string, string>> {
  const flat: Record<string, string> = {}
  for (const [key, value] of Object.entries(vars)) {
    if (typeof value === 'string') flat[key] = value
    else if (typeof value === 'number' || typeof value === 'boolean') flat[key] = String(value)
  }
  return flat
}

/** 取一个非空字符串配置。 */
function text(config: Readonly<Record<string, unknown>> | undefined, key: string): string {
  const value = config?.[key]
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * `dedupe`：同一件事只派一次，除非它是新的一轮。
 *
 * 一次 run 里同时做两件事——**读簿判断**、**记下这一轮**。不拆成 check/mark 两个节点，
 * 是因为拆开之后「判过了但还没记」中间有一个窗口：这封邮件派单失败，下一封就会因为
 * 簿里没记而再派一次，而这正是要防的重复。记在判断的同一格里，最坏情况是少派一次，
 * 而少派一次看得见（跳过的分支会推通知），多派一次看不见。
 *
 * 轮次由上游（`mail.extract`）从正文里抽出来放 `vars`；抽不到就是空串，按「这封没说
 * 轮次」处理。这个区分由 `isNewRound` 负责，节点不做第二种解释。
 * @param options - 家目录与日志。
 * @returns 节点。
 */
function dedupeNode(options: DshFlowNodeOptions): FlowNode {
  return {
    type: 'dedupe',
    label: '按轮次判重',
    group: 'action',
    // 它写登记簿，所以有副作用：试运行不该把一棵图跑一遍就把簿子填满。
    sideEffect: true,
    config: {
      key: {
        type: 'string',
        label: '登记键',
        required: true,
        template: true,
        hint: '业务身份，例如 jira:{issueKey}；同一个键才互相判重',
      },
      round: {
        type: 'string',
        label: '轮次',
        required: false,
        template: true,
        hint: '第几轮；留空表示这封邮件没说轮次，按同一轮处理',
      },
      whenNew: {
        type: 'string',
        label: '新一轮去这',
        required: true,
        hint: '填出边指向的节点 id；首次见或轮次变大时走它',
      },
      whenDuplicate: {
        type: 'string',
        label: '重复去这',
        required: true,
        hint: '填出边指向的节点 id；同一轮里的伴随通知走它',
      },
    },
    outputs: [
      { key: 'duplicate', label: '是否重复' },
      { key: 'round', label: '这一轮的轮次' },
    ],
    async run(spec: FlowNodeSpec, context): Promise<NodeResult> {
      const config = spec.config
      const keyTemplate = text(config, 'key')
      const newTarget = text(config, 'whenNew')
      const duplicateTarget = text(config, 'whenDuplicate')
      if (keyTemplate === '' || newTarget === '' || duplicateTarget === '') {
        return { ok: false, detail: '判重节点缺配置：key / whenNew / whenDuplicate 都要填', failure: 'config' }
      }
      // 出边里没有这个 id 就等于把它扔进黑洞：判重说「去这里」，执行器找不到这条边，
      // 这一格后面什么都没有，而看板上一切正常。
      const edges = new Set((spec.out ?? []).map(edge => edge.to))
      const absent = [newTarget, duplicateTarget].filter(id => !edges.has(id))
      if (absent.length > 0) {
        return {
          ok: false,
          detail: `判重节点的出边里没有 ${absent.join('、')}（现在只有 ${[...edges].join('、') || '无'}）`,
          failure: 'config',
        }
      }

      const values = asValues(context.vars)
      const key = fillTemplate(keyTemplate, values).trim()
      if (key === '') {
        return { ok: false, detail: `登记键算出来是空的（模板：${keyTemplate}）`, failure: 'config' }
      }
      const roundText = text(config, 'round')
      const rawRound = roundText === '' ? '' : fillTemplate(roundText, values).trim()
      let incoming: number | null = null
      if (rawRound !== '') {
        const parsed = Number(rawRound)
        if (!Number.isInteger(parsed) || parsed < 0) {
          return { ok: false, detail: `轮次「${rawRound}」不是非负整数`, failure: 'config' }
        }
        incoming = parsed
      }

      let book
      try {
        book = await readBook(options.home)
      } catch (error: unknown) {
        return { ok: false, detail: `读派单登记簿失败：${describe(error)}`, failure: 'transient' }
      }
      const known = book[key]
      const duplicate = !isNewRound(known?.round, incoming)

      if (!duplicate) {
        const next = {
          // 这一封没给轮次就沿用簿里那个：`null` 表示仍然不知道，别拿 0 冒充。
          round: incoming ?? known?.round ?? null,
          at: new Date().toISOString(),
          ...(typeof context.event['uid'] === 'string' ? { ref: context.event['uid'] } : {}),
        }
        try {
          await writeBook(options.home, { ...book, [key]: next })
        } catch (error: unknown) {
          // 记不进去就不派：宁可少派一次并说清楚，也不要每封邮件都派一次。
          return { ok: false, detail: `写派单登记簿失败：${describe(error)}`, failure: 'transient' }
        }
      }

      const roundLabel = incoming === null ? '未给轮次' : `第 ${String(incoming)} 轮`
      const knownLabel = known === undefined ? '没登记过' : known.round === null ? '记的是未知轮次' : `记的是第 ${String(known.round)} 轮`
      return {
        ok: true,
        detail: duplicate
          ? `${key} 已是同一轮（${roundLabel}，${knownLabel}），跳过`
          : `${key} 是新的一轮（${roundLabel}，${knownLabel}）`,
        output: { duplicate: duplicate ? 'yes' : 'no', round: incoming === null ? '' : String(incoming) },
        next: [duplicate ? duplicateTarget : newTarget],
      }
    },
  }
}

/** 一句人话描述一次失败。 */
function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 本连接器注册的全部图节点。
 * @param options - 家目录与日志。
 * @returns 节点列表。
 */
export function createDshFlowNodes(options: DshFlowNodeOptions): readonly FlowNode[] {
  return [dedupeNode(options)]
}
