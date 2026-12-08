/**
 * 任务里程碑工具：任务流打开的会话用它告诉流程图「这一格干到哪了」。
 *
 * 为什么单独成包而不是挂在主插件上：**只有任务流会话该看见它**。用户自己的对话
 * 里多出「报完成」的工具，模型会好奇点一下，然后拿到一句「没有任务在等你」——
 * 白费一步，还让工具表看起来像出了错。DSH 的 agent preset 正好是「一个会话装载
 * 哪些工具」的声明，所以这个工具只出现在 `workbench-task` 这个 preset 里；宿主
 * 用别的 preset 开的会话根本看不见它。
 *
 * 完成判定只认这里：宿主报 idle 只说明「这一轮没有 driver」，会话可能只是停下来
 * 问问题，也可能被用户按了停止。所以会话每轮结束调一次，由它自己说完成没完成、
 * 结果是什么。
 *
 * @module @free-lzj/dsh-workbench/preset/milestone
 */

import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { MilestoneReport } from '@free-lzj/dsh-decision'
import type { WorkbenchHost } from '../workbench-host.ts'

/** 工具名；会话按这个名字调用。 */
export const TASK_MILESTONE_TOOL = 'task_milestone'

/** 允许上报的四种状态。 */
const STATUSES: readonly MilestoneReport['status'][] = ['working', 'done', 'failed', 'blocked']

/** 工具注册表里本模块用得到的那部分。 */
interface ToolRuntimeLike {
  register(definition: unknown): () => void
}

/**
 * 把里程碑工具装进当前 preset 的 scope。
 *
 * 全局 `ctx`（宿主组合）与 preset scope 都调用这一个函数：注册到哪一层，就只有
 * 那一层下的会话看得见——这正是「按需注册」在 DSH 里的落点，不需要按会话挂载。
 * @param ctx - 装配上下文（宿主或 preset scope）。
 */
export default function apply(ctx: Context): void {
  const tools = ctx.get('tools') as ToolRuntimeLike | undefined
  if (tools?.register === undefined) return
  const definition = defineTool({
    name: TASK_MILESTONE_TOOL,
    description:
      '告诉任务流「这一轮干到哪了」。你是任务流打开的会话，**每一轮结束都要调一次**：'
      + 'working = 还在做（只更新进度，任务继续等）；done = 这一格做完了（任务往下走，'
      + 'result 会交给后面的节点）；failed = 这一格做不成；blocked = 卡住了等人做决定。'
      + '不调就等于没完成，任务会一直等到超时。',
    parameters: {
      status: {
        type: 'string',
        enum: STATUSES,
        required: true,
        description: 'working 报进度 / done 完成 / failed 失败 / blocked 要人处理',
      },
      result: {
        type: 'string',
        description: '一句话结果：完成了什么、卡在哪。done 与 failed 必填。',
      },
      data: {
        type: 'object',
        additionalProperties: true,
        description: '结构化结果；会并进任务变量，后续节点可以直接引用。',
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: { ok: { type: 'boolean' }, message: { type: 'string' } },
        additionalProperties: false,
      },
      render: (_args, value) => [{ type: 'text', text: value.message ?? '' }],
    },
    async execute(args, exec) {
      // 会话 id 在 Agent 的 `session.id` 上；`agent.sessionId` 是早期猜测的字段，宿主从没给过。
      // 两个都读一遍：老实现按 sessionId 判，新实现按 session.id 判，谁在就认谁。
      const agent = exec?.agent as
        | { readonly sessionId?: unknown; readonly session?: { readonly id?: unknown } }
        | undefined
      const sessionId = typeof agent?.session?.id === 'string' && agent.session.id !== ''
        ? agent.session.id
        : agent?.sessionId
      if (typeof sessionId !== 'string' || sessionId === '') {
        return { ok: false, message: '这个工具只能在会话里调用（拿不到当前会话 id）' }
      }
      // 服务在调用时取：宿主可能比 preset 晚挂载，注册时取一次会把它们记成缺失。
      const host = ctx.get('workbench') as WorkbenchHost | undefined
      const tasks = host?.tasks
      if (tasks?.reportMilestone === undefined) {
        return { ok: false, message: '这个部署没有任务引擎，进度没地方报' }
      }
      const data = args.data
      const report: MilestoneReport = {
        // 参数声明是 required + enum，运行时由工具层校验过；这里只做类型收窄。
        status: args.status as MilestoneReport['status'],
        ...(args.result === undefined || args.result.trim() === '' ? {} : { result: args.result }),
        ...(typeof data === 'object' && data !== null && !Array.isArray(data)
          ? { data: data as Readonly<Record<string, unknown>> }
          : {}),
      }
      const ack = await tasks.reportMilestone(sessionId, report)
      return { ok: ack.ok, message: ack.message }
    },
  })
  ctx.effect(() => tools.register(definition), 'workbench: task milestone tool')
}
