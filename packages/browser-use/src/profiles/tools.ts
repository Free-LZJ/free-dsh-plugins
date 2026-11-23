/**
 * 两个 agent 可调用的工具：另开一个干净浏览器 profile、把它关掉。
 *
 * 为什么是「另开」而不是「接管」：用户自己那个浏览器里登着账号、开着工作页面，
 * 不该为了跑一次自动化就往里塞标签页（`m01118` 的原话是「甚至临时 profile」）。
 * 开出来的是独立用户数据目录，daemon 会当成第二条实例，和用户自己的实例互不干扰；
 * 之后用 `bsk session start --browser <instance_id>` 就能把会话挂到它上面。
 *
 * 关掉时必须连进程一起杀、临时目录一起删——否则每跑一次都会在磁盘和进程表里留垃圾。
 *
 * @module @free-lzj/dsh-browser-use/profiles/tools
 */

import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { BrowserProfileHost } from './launch.ts'

/** 工具注册表里本模块用得到的那部分；注册返回一个注销函数。 */
interface ToolRuntimeLike {
  register(definition: unknown): () => void
}

/** 允许的 profile 形态。 */
const PROFILE_KINDS = ['temporary', 'persistent'] as const

/**
 * 注册两个浏览器 profile 工具；没有工具注册表时什么都不做。
 * @param ctx - Host 上下文。
 * @param host - 临时 profile 的生命周期宿主。
 * @returns 注销函数，交给调用方的 `ctx.effect`。
 */
export function registerBrowserProfileTools(ctx: Context, host: BrowserProfileHost): () => void {
  const tools = ctx.get('tools') as ToolRuntimeLike | undefined
  if (tools?.register === undefined) {
    ctx.logger.info('browser-use: 没有工具注册表，浏览器 profile 工具未注册')
    return () => undefined
  }

  const openTool = defineTool({
    name: 'browser_profile_open',
    description:
      '另开一个干净的浏览器实例（独立用户数据目录，不动用户正在用的那个窗口），并等它的扩展连上 bsk daemon。' +
      '用于「不要碰我正在用的浏览器」或需要未登录/独立环境的场景。返回的 instance_id 交给 bsk 会话（bsk session start --browser <id>）即可控制它。' +
      '默认临时 profile：关闭时删掉，不保留登录态；要长期复用同一个环境就传 profile: "persistent" 和 name。',
    parameters: {
      channel: { type: 'string', description: '浏览器通道：edge / chrome / chromium；不给就按 edge → chrome → chromium 挑第一个装上的' },
      url: { type: 'string', description: '启动时打开的地址；不给就 about:blank' },
      profile: { type: 'string', enum: PROFILE_KINDS, description: 'temporary（默认，关闭即删）或 persistent（~/.bsk/profiles/<name>）' },
      name: { type: 'string', description: '持久 profile 的名字，默认 default；只对 persistent 有意义' },
      headless: { type: 'boolean', description: '无头启动；无头下扩展能否连上 daemon 取决于浏览器版本' },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          instance_id: { type: 'string' },
          channel: { type: 'string' },
          executable: { type: 'string' },
          profile_dir: { type: 'string' },
          pid: { type: 'number' },
          url: { type: 'string' },
        },
        additionalProperties: false,
      },
      render: (_args, value) => [
        {
          type: 'text',
          text: `已拉起 ${value.channel} 实例 ${value.instance_id}（pid ${value.pid}，profile ${value.profile_dir}）。用 bsk session start --browser ${value.instance_id} 把会话挂上去。`,
        },
      ],
    },
    async execute(args) {
      const instance = await host.launch({
        ...(args.channel === undefined ? {} : { channel: args.channel }),
        ...(args.url === undefined ? {} : { url: args.url }),
        ...(args.profile === undefined ? {} : { profile: args.profile }),
        ...(args.name === undefined ? {} : { name: args.name }),
        ...(args.headless === undefined ? {} : { headless: args.headless }),
      })
      return {
        instance_id: instance.instance_id,
        channel: instance.channel,
        executable: instance.executable,
        profile_dir: instance.profile_dir,
        pid: instance.pid,
        url: instance.url,
      }
    },
  })

  const closeTool = defineTool({
    name: 'browser_profile_close',
    description:
      '关掉由 browser_profile_open 拉起的浏览器实例（连进程一起杀，临时 profile 的目录一并删除）。' +
      '传 instance_id 或 pid 之一即可。用户自己的浏览器不会被关掉。',
    parameters: {
      instance_id: { type: 'string', description: 'browser_profile_open 返回的 instance_id' },
      pid: { type: 'number', description: '实例的进程号；启动超时等场景只知道 pid' },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          closed: { type: 'boolean' },
          instance_id: { type: 'string' },
          pid: { type: 'number' },
          profile_dir: { type: 'string' },
          profile_removed: { type: 'boolean' },
        },
        additionalProperties: false,
      },
      render: (_args, value) => [
        {
          type: 'text',
          text: value.closed
            ? `已关闭实例 ${value.instance_id ?? value.pid}` +
              (value.profile_removed === false ? `，但临时目录 ${value.profile_dir ?? ''} 没删掉（文件仍被占用），需要手动清理` : '')
            : '没有找到这个实例（可能已经关掉了）',
        },
      ],
    },
    async execute(args) {
      if (args.instance_id === undefined && args.pid === undefined) {
        throw new Error('browser_profile_close 需要 instance_id 或 pid 之一')
      }
      const closed = await host.close({
        ...(args.instance_id === undefined ? {} : { instance_id: args.instance_id }),
        ...(args.pid === undefined ? {} : { pid: args.pid }),
      })
      if (closed === undefined) return { closed: false }
      return {
        closed: true,
        ...(closed.instance_id === undefined ? {} : { instance_id: closed.instance_id }),
        pid: closed.pid,
        ...(closed.profile_dir === undefined ? {} : { profile_dir: closed.profile_dir }),
        ...(closed.profile_removed === undefined ? {} : { profile_removed: closed.profile_removed }),
      }
    },
  })

  const disposers = [tools.register(openTool), tools.register(closeTool)]
  return () => {
    for (const dispose of disposers) dispose()
  }
}
