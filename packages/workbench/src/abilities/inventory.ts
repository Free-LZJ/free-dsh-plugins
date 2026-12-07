/**
 * 归属清单：谁提供了什么，以及给人看的一句话。
 *
 * 能力目录有三位来源（工具反射、服务清单、自定义能力），但**工具反射拿不到归属**：
 * 宿主的 `ToolDefinition` 只有 name / description / parameters，没有「哪个插件注册的」。
 * 想按来源区分、想给 DSH 宿主的工具补一句中文介绍、想把「同一能力的模型入口与流程
 * 入口」并成一行，都得有一份自己的清单。这份就是，且只有这一份——套件成员、工具归属、
 * 孪生动作三件事都从这里读，别再写第二张表。
 *
 * 清单写歪的代价是页面标错来源，所以 `tests/abilities/inventory.spec.ts` 把它钉住：
 * 套件成员与 `packages/*` 的 `cordis.patch.yml` 必须一一对上，每条工具事实都必须有介绍。
 *
 * @module @free-lzj/dsh-workbench/abilities/inventory
 */

import type { AbilityOrigin } from './protocol.ts'

/** 套件成员：装了工作台就该在的那些插件。顺序即文档与页面里的排列顺序。 */
export interface SuitePlugin {
  /** `packages/` 下的目录名，也是 Loader 行 id 的来源。 */
  readonly dir: string
  /** 包名，与 `package.json` 逐字一致（测试会比对）。 */
  readonly package: string
  /** 给人看的中文名；目录里的「来源」标的就是它。 */
  readonly label: string
}

/**
 * 套件里的插件。
 *
 * 「必须」在 DSH 里只能装配出来，装不出来（`dependencies` 不给 Loader 行），所以这份
 * 清单的用处不是说给 Loader 听，而是给**读的人和 CI** 听：这些是一套，缺哪个都是缺件。
 * 库包（`decision` / `host-http` / `workbench-contract`）不在里面——它们随消费方自动装，
 * 没有 Loader 行，也没有「有没有装」这回事。
 */
export const SUITE_PLUGINS: readonly SuitePlugin[] = [
  { dir: 'workbench', package: '@free-lzj/dsh-workbench', label: '工作台' },
  { dir: 'workspace-sidebar', package: '@free-lzj/dsh-workspace-sidebar', label: '侧边栏' },
  { dir: 'backlog', package: '@free-lzj/dsh-backlog', label: '遗留台账' },
  { dir: 'mail', package: '@free-lzj/dsh-mail', label: '邮箱' },
  { dir: 'worktree', package: '@free-lzj/dsh-worktree', label: '工作树' },
  { dir: 'browser-use', package: '@free-lzj/dsh-browser-use', label: '浏览器接管' },
  { dir: 'agent-import', package: '@free-lzj/dsh-agent-import', label: '代理配置导入' },
]

/** 不属于套件、但目录里会出现的来源。 */
const EXTRA_ORIGINS: Readonly<Record<string, AbilityOrigin>> = {
  host: { kind: 'host', label: 'DSH 宿主' },
  other: { kind: 'other', label: '其他插件' },
  lingshu: { kind: 'other', label: '灵枢' },
}

/** 一条工具事实。 */
export interface ToolFact {
  /**
   * 提供者：套件成员的目录名（`workbench` / `backlog` …），或
   * `host`（DSH 自带）、`other`（认不出归属的第三方插件）。
   */
  readonly owner: string
  /** 一句话中文介绍。页面拿它当说明；不给就只能退回工具自己的（往往是英文长文）描述。 */
  readonly intro: string
  /** 同一条能力的流程入口（动作 `kind`）。给了就在目录里并成一行，不画两行。 */
  readonly action?: string
}

/**
 * 工具 → 提供者 / 介绍 / 孪生动作。
 *
 * 这里**只收本部署实际看得见的那批**：宿主自己按需暴露的（读写文件、跑命令这类随
 * 沙箱与权限条件注册的工具）不在全局目录里，也就不必编介绍——编了也没地方显示。
 * 认不出的一律落到「其他插件」，宁可标得含糊，也不冒充宿主。
 *
 * 第三方 MCP 工具（`mcp__<server>__<tool>`）**故意不收**：它们是用户自己装的，服务器
 * 换版本、加工具、改文案都发生在仓库之外，硬编一张中文表第二天就过期。目录按首句
 * 沿用它们自己的描述（见 `catalog/tools.ts` 的 `leadOf`），表里只留「谁带来的」。
 */
export const TOOL_FACTS: Readonly<Record<string, ToolFact>> = {
  // ── 工作台自己的五个工具：每个都有对应的流程动作，除了 session_list ────────────
  workbench_notify: {
    owner: 'workbench',
    intro: '给你发一条工作台通知（桌面通知 + 通知中心 + 提示音）；不阻塞、不等待回答。',
    action: 'notify',
  },
  open_session: {
    owner: 'workbench',
    intro: '在已存在的目录里新建工作区并开一个会话，把 prompt 作为它的第一条消息投递进去。',
    action: 'session',
  },
  session_list: {
    owner: 'workbench',
    intro: '列出正在跑或最近动过的会话：派单之前先查有没有人已经在做同一件事。',
  },
  session_interject: {
    owner: 'workbench',
    intro: '往正在跑的会话里插一句话：steer 当场改道，followup 排队等它空闲。',
    action: 'session.interject',
  },
  session_relay: {
    owner: 'workbench',
    intro: '把源会话的最后一条回复取出来转给目标会话，两条链之间传结论不用人抄。',
    action: 'session.relay',
  },

  // ── 遗留台账 ────────────────────────────────────────────────────────────
  backlog_add: {
    owner: 'backlog',
    intro: '把一件「跨会话仍然成立、要人做完才算完」的事记进遗留项台账。',
  },
  backlog_list: {
    owner: 'backlog',
    intro: '读遗留项台账：默认只列还没做完的，会话收尾前用它自查。',
  },
  backlog_close: {
    owner: 'backlog',
    intro: '把一条遗留项标成完成或丢弃，别让做完的事变成僵尸条目。',
  },

  // ── DSH 宿主自带 ────────────────────────────────────────────────────────
  read_mcp_resource: { owner: 'host', intro: '按 URI 读一个 MCP 服务器上的资源。' },
  list_mcp_resources: { owner: 'host', intro: '列出某个 MCP 服务器提供的资源。' },
  list_mcp_resource_templates: { owner: 'host', intro: '列出某个 MCP 服务器的参数化资源模板。' },
  team_task_create: { owner: 'host', intro: '在共享任务板上建一条无主任务。' },
  team_task_get: { owner: 'host', intro: '读一条共享任务的完整最新值；改之前必须先读，拿 revision。' },
  team_task_list: { owner: 'host', intro: '列共享任务：就绪状态、负责人、revision、阻塞项与写作用域冲突。' },
  team_task_update: { owner: 'host', intro: '用 revision 做 compare-and-set 改一条共享任务（领取 / 完成 / 改依赖）。' },
  browser_profile_open: {
    owner: 'host',
    intro: '另开一个干净的浏览器实例（独立 profile），不动你正在用的那个窗口。',
  },
  browser_profile_close: {
    owner: 'host',
    intro: '关掉 browser_profile_open 拉起的实例：连进程一起杀，临时 profile 一并删掉。',
  },
  dsh_im_group_history: { owner: 'host', intro: '读当前 IM 群在本机归档的消息，或列出它的文件。' },
  dsh_im_group_file: { owner: 'host', intro: '把当前 IM 群里的一份文件取成会话副本再读，原文件不动。' },
  dsh_im_return_file: { owner: 'host', intro: '把一份已有文件或生成的图片登记成本轮 IM 可投递的附件。' },
  load_workspace_dependencies: { owner: 'host', intro: '取捆绑 Python / Node 的绝对路径与可用库清单。' },
  propose_action: { owner: 'host', intro: '在这条回答下面挂一张可选动作卡片；只能按 skill 指定的方式调。' },
  working_directory: { owner: 'host', intro: '读当前工作目录，或用 cd 切过去。' },
  remote_list_hosts: { owner: 'host', intro: '列出账号下在线的 Remote 主机。' },
  remote_list_workspaces: { owner: 'host', intro: '列一台 Remote 主机上的工作区与可用后端。' },
  remote_list_presets: { owner: 'host', intro: '列一台 Remote 主机上的 agent 预设。' },
  remote_list_sessions: { owner: 'host', intro: '列一个工作区里的根会话，或 ACP 后端目录。' },
  remote_read_session: { owner: 'host', intro: '读远端会话的历史、预设与当前执行状态。' },
  remote_create_session: { owner: 'host', intro: '在一台 Remote 主机的已有工作区里新建会话。' },
  remote_create_worktree: { owner: 'host', intro: '从已有工作区建 Git 工作树，并注册成新工作区。' },
  remote_select_preset: { owner: 'host', intro: '给一个还没开跑的远端会话选 agent 预设。' },
  remote_send_message: { owner: 'host', intro: '给远端会话发一条任务或追问；需要你授权。' },
  remote_interrupt_session: { owner: 'host', intro: '请求中止远端会话当前这一轮执行。' },
  remote_upload_file: { owner: 'host', intro: '把本地文件上传到远端会话的工作区。' },
  remote_download_file: { owner: 'host', intro: '把远端工作区里的文件下载到本机 Downloads。' },
  remote_get_operation: { owner: 'host', intro: '按 operationId 查一次创建/发送/中断/上传的回执。' },
  remote_wait_sessions: { owner: 'host', intro: '等一到八个远端会话空闲、失败或需要输入，最多等 60 秒。' },

  // ── 认得出、但不属于本仓的插件 ─────────────────────────────────────────
  cg: { owner: 'lingshu', intro: '灵枢认知图唯一入口：读、写、审、检索与自演化（40 个 op）。' },
  stg: { owner: 'lingshu', intro: '灵枢语义时空图：三元组关系、时间线、锚点与一致性。' },
  lingshu_cg: { owner: 'lingshu', intro: '【已弃用】cg 的旧名，保留兼容。' },
  lingshu_stg: { owner: 'lingshu', intro: '【已弃用】stg 的旧名，保留兼容。' },
}

/** MCP 工具名的前缀形态：`mcp__<server>__<tool>`。 */
const MCP_PREFIX = /^mcp__([^_]+(?:_[^_]+)*)__/

/** 动作 kind → 提供它的工具名，用来把模型入口与流程入口并成一行。 */
const ACTION_OWNER: ReadonlyMap<string, string> = new Map(
  Object.entries(TOOL_FACTS)
    .filter(([, fact]) => fact.action !== undefined)
    .map(([tool, fact]) => [fact.action as string, tool]),
)

/**
 * 一个套件成员的来源标签。
 * @param dir - `packages/` 下的目录名。
 * @returns 来源；不在套件里就是 undefined。
 */
export function pluginOrigin(dir: string): AbilityOrigin | undefined {
  const found = SUITE_PLUGINS.find(plugin => plugin.dir === dir)
  return found === undefined ? undefined : { kind: 'plugin', label: found.label }
}

/**
 * 一个工具的来源。
 * @param name - 工具名。
 * @returns 来源；MCP 工具按服务器名标，认不出归属的按「其他插件」。
 */
export function originOfTool(name: string): AbilityOrigin {
  const server = MCP_PREFIX.exec(name)
  if (server !== null) return { kind: 'mcp', label: server[1] as string }
  const fact = TOOL_FACTS[name]
  if (fact === undefined) return EXTRA_ORIGINS.other as AbilityOrigin
  return pluginOrigin(fact.owner) ?? EXTRA_ORIGINS[fact.owner] ?? EXTRA_ORIGINS.other as AbilityOrigin
}

/**
 * 一个工具的中文介绍。
 * @param name - 工具名。
 * @returns 介绍；清单里没有就是 undefined（调用方退回工具自己的描述）。
 */
export function introOfTool(name: string): string | undefined {
  return TOOL_FACTS[name]?.intro
}

/**
 * 一个工具对应的流程动作 kind。
 * @param name - 工具名。
 * @returns 动作 kind；这条能力只有当工具这一个入口时 undefined。
 */
export function actionOfTool(name: string): string | undefined {
  return TOOL_FACTS[name]?.action
}

/**
 * 一个动作 kind 是不是某条能力的流程入口。
 * @param kind - 动作 kind。
 * @returns 提供同一条能力的工具名；不是孪生动作就是 undefined。
 */
export function toolOfAction(kind: string): string | undefined {
  return ACTION_OWNER.get(kind)
}
