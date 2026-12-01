/**
 * The three agent-facing tools: record a leftover, read the list, tick one off.
 *
 * This is the channel that makes the plugin worth having: a model that notices
 * "the temp directory is still there" has nowhere to put that today — an answer
 * at the end of a reply scrolls away, and `todo_write` dies with the session.
 *
 * The tool registry is optional (the same arrangement the workbench uses): if a
 * composition has none, registration is a no-op instead of a half-mounted
 * plugin.
 *
 * @module @free-lzj/dsh-backlog/tools
 */

import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { BACKLOG_KINDS, BacklogInputError, type BacklogKind } from './protocol.ts'
import { shortId } from './store.ts'
import type { BacklogHost } from './host.ts'

/** The part of the tool registry this module uses; registration returns a disposer. */
interface ToolRuntimeLike {
  register(definition: unknown): () => void
}

/**
 * The session a call belongs to, when the runtime reports one.
 *
 * The execution context hands over the agent itself, and `Agent.id` *is* the
 * session id in this runtime (`packages/core/agent/src/types.ts`). `session.id`
 * is accepted too: older compositions expose the session record that way, and
 * reading a field that never exists (`agent.sessionId`) silently recorded every
 * item without a source session.
 * @param exec - the tool call context.
 * @returns the session id, or undefined.
 */
function sessionOf(exec: { readonly agent?: unknown } | undefined): string | undefined {
  const agent = exec?.agent as { readonly id?: unknown; readonly session?: { readonly id?: unknown } } | undefined
  if (typeof agent?.id === 'string' && agent.id !== '') return agent.id
  if (typeof agent?.session?.id === 'string' && agent.session.id !== '') return agent.session.id
  return undefined
}

/**
 * Register the three tools; without a registry this does nothing.
 * @param ctx - the Host context.
 * @param host - the live backlog.
 * @returns a disposer for the caller's `ctx.effect`.
 */
export function registerAgentTools(ctx: Context, host: BacklogHost): () => void {
  const registry = ctx.get('tools') as ToolRuntimeLike | undefined
  if (registry?.register === undefined) {
    ctx.logger.info('backlog: 没有工具注册表，agent 工具未注册')
    return () => undefined
  }

  const addTool = defineTool({
    name: 'backlog_add',
    description:
      '把一件「跨会话仍然成立、要人做完才算完」的遗留项记进工作台遗留项台账。用于：临时文件/目录/分支/worktree 还在且只有人手删；改动需要人在真机上验收；发现但本次不修的缺陷；跑完没看的结果。只记录，不执行任何命令。',
    parameters: {
      title: { type: 'string', required: true, description: '一行说清要做什么（不超过 200 字）' },
      kind: {
        type: 'string',
        enum: BACKLOG_KINDS,
        description: '分类：cleanup 该清的东西 / verify 要人验收 / fix 未修的缺陷 / followup 以后跟进 / decision 等人拍板',
      },
      detail: { type: 'string', description: '为什么留下、具体还剩什么' },
      acceptance: { type: 'string', description: '怎么算做完了（验收判据）' },
      paths: { type: 'string', description: '相关文件或目录，每行一个；只展示和复制，不会被打开或删除' },
      commands: { type: 'string', description: '需要人手动执行的命令，每行一个；本插件只展示和复制，绝不执行' },
      dedupeKey: { type: 'string', description: '去重键：同一 key 已有未完成项时不再重复记录' },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          id: { type: 'string' },
          duplicate: { type: 'boolean' },
          message: { type: 'string' },
        },
        additionalProperties: false,
      },
      render: (_args, value) => [{ type: 'text', text: value.message ?? '' }],
    },
    async execute(args, exec) {
      const sessionId = sessionOf(exec)
      try {
        const result = await host.add({
          title: args.title,
          ...(args.kind === undefined ? {} : { kind: args.kind as BacklogKind }),
          ...(args.detail === undefined ? {} : { detail: args.detail }),
          ...(args.acceptance === undefined ? {} : { acceptance: args.acceptance }),
          ...(args.paths === undefined ? {} : { paths: args.paths.split(/\r?\n/) }),
          ...(args.commands === undefined ? {} : { commands: args.commands.split(/\r?\n/) }),
          ...(args.dedupeKey === undefined ? {} : { dedupeKey: args.dedupeKey }),
          origin: { source: 'tool', ...(sessionId === undefined ? {} : { sessionId }) },
        })
        const id = shortId(result.item.id)
        return {
          ok: true,
          id,
          duplicate: result.duplicate,
          message: result.duplicate
            ? `这条已在遗留项里（#${id}）：${result.item.title}`
            : `已记入遗留项 #${id}：${result.item.title}`,
        }
      } catch (error: unknown) {
        const message = error instanceof BacklogInputError ? error.message : '记录失败，没有写入'
        return { ok: false, message }
      }
    },
  })

  const listTool = defineTool({
    name: 'backlog_list',
    description: '读工作台的遗留项台账。默认只列还没做完的；会话收尾前用它自查一遍，避免把没做完的事当成做完了。',
    parameters: {
      status: {
        type: 'string',
        enum: ['open', 'done', 'dropped', 'all'],
        description: '状态筛选：open（默认）/ done / dropped / all',
      },
      limit: { type: 'number', description: '最多返回多少条，默认 50' },
    },
    output: {
      schema: {
        type: 'object',
        properties: { count: { type: 'number' }, message: { type: 'string' } },
        additionalProperties: false,
      },
      render: (_args, value) => [{ type: 'text', text: value.message ?? '' }],
    },
    async execute(args) {
      const document = await host.sorted()
      const wanted = args.status ?? 'open'
      const rows = wanted === 'all' ? document.items : document.items.filter((item) => item.status === wanted)
      const limit = typeof args.limit === 'number' && args.limit > 0 ? Math.min(args.limit, 200) : 50
      const shown = rows.slice(0, limit)
      if (shown.length === 0) {
        return { count: 0, message: wanted === 'open' ? '当前没有未完成的遗留项' : '没有符合条件的遗留项' }
      }
      const lines = shown.map((item) => {
        const parts = [`#${shortId(item.id)}`, `[${item.kind}]`, item.title]
        if (item.acceptance !== undefined) parts.push(`验收：${item.acceptance}`)
        if (item.paths !== undefined) parts.push(`路径：${item.paths.join(' / ')}`)
        if (item.commands !== undefined) parts.push(`命令：${item.commands.join(' ; ')}`)
        return `- ${parts.join(' ')}`
      })
      const tail = rows.length > shown.length ? `\n（共 ${rows.length} 条，只显示前 ${shown.length} 条）` : ''
      return { count: rows.length, message: `${rows.length} 条遗留项：\n${lines.join('\n')}${tail}` }
    },
  })

  const closeTool = defineTool({
    name: 'backlog_close',
    description: '把一条遗留项标成完成或丢弃。做完的事随手关掉，别让它变成僵尸条目。',
    parameters: {
      id: { type: 'string', required: true, description: '遗留项 id（完整 id 或 backlog_list 显示的短 id）' },
      outcome: { type: 'string', enum: ['done', 'dropped'], required: true, description: 'done 已完成 / dropped 不再需要' },
      note: { type: 'string', description: '怎么完成的，或为什么丢弃' },
    },
    output: {
      schema: {
        type: 'object',
        properties: { ok: { type: 'boolean' }, message: { type: 'string' } },
        additionalProperties: false,
      },
      render: (_args, value) => [{ type: 'text', text: value.message ?? '' }],
    },
    async execute(args) {
      const result = await host.close(args.id, {
        outcome: args.outcome,
        by: 'agent',
        ...(args.note === undefined ? {} : { note: args.note }),
      })
      if (result === undefined) {
        return { ok: false, message: `没有找到 #${args.id}，先用 backlog_list 看一下可用的 id` }
      }
      return {
        ok: true,
        message: `已${args.outcome === 'done' ? '完成' : '丢弃'} #${shortId(result.item.id)}：${result.item.title}`,
      }
    },
  })

  const disposers = [registry.register(addTool), registry.register(listTool), registry.register(closeTool)]
  return () => {
    for (const dispose of disposers) dispose()
  }
}
