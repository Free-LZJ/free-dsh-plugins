/**
 * Every string the Abilities page can show, in zh and en.
 *
 * The page owns no copy of its own: badges, empty/error states, group headings
 * and the counts line all come from this dictionary, so adding a word means
 * touching both languages here instead of hunting a literal in the component.
 *
 * @module @free-lzj/dsh-workbench/abilities/client/locales
 */

import type { AbilityGroup } from '../../abilities/protocol.ts'

/** Dictionary namespace owned by this plugin (matches `LocaleNamespaceMap`). */
export const NS = 'panel.abilities'

/** Chinese copy: the page's default language. */
export const zh = {
  panel: '能力总览',
  title: '能力总览',
  description: '这台 DSH 现在能做什么：工具、宿主服务与本插件自造的能力，一张只读清单',

  loading: '正在读目录…',
  retry: '重试',
  errorTitle: '目录没读到',
  /** An HTTP refusal: the status comes from the Host, the sentence from here. */
  errorHttp: '宿主回了 HTTP {status}。',
  /** 200 with the wrong shape: a broken contract, not an empty catalog. */
  errorMalformed: '宿主回的不是一份目录。',

  empty: '这个部署没有登记任何能力。',
  emptyHint: '工具、宿主服务、自定义能力都没有应答——通常是插件没挂上，或者这是个空壳宿主。',

  /** The three numbers at the top of the page. */
  counts: '共 {total} 个能力，{available} 个可用，{callable} 个可调用',
  /**
   * 这张表的范围：**部署级**注册。按会话作用域注册、或按权限条件注册的工具
   * 没有 scope 就取不到（`ctx.tools.definitions()` 不带 scope 时只给全局视图），
   * 所以页面必须把这句话说出来，而不是让人以为「列表里没有＝部署里没有」。
   */
  scopeNote: '这张表只列部署级注册的能力：按会话作用域或按权限条件注册的工具（读写文件、跑命令、子代理这类）不在其中——它们只对具体会话可见。',
  /** The per-group item count beside a group heading. */
  groupCount: '{count} 项',

  search: '搜索能力',
  searchPlaceholder: '按名称、id 或说明过滤',
  searchNoMatch: '没有匹配「{query}」的能力',
  clearSearch: '清除搜索',

  sourceTool: '工具',
  sourceService: '服务',
  sourceCustom: '自定义',
  /** 挂在工具那一行下面的动作 kind：同一条能力的流程入口。 */
  alternateAction: '流程入口',

  callable: '可调用',
  unavailable: '本部署没有',

  paramsToggle: '参数（{count}）',
  paramRequired: '必填',
  paramOptional: '可选',

  failuresTitle: '有一层没读到',
  failuresHint: '下面这些来源采集失败，其余照常显示。',

  groupSession: '会话',
  groupWorkspace: '工作区',
  groupFile: '文件',
  groupExec: '执行',
  groupSchedule: '调度',
  groupModel: '模型',
  groupMcp: 'MCP',
  groupSkill: '技能',
  groupAgent: '智能体',
  groupGoal: '目标',
  groupNet: '网络',
  groupOther: '其它',
}

/** English copy, key for key with {@link zh}. */
export const en: Record<keyof typeof zh, string> = {
  panel: 'Abilities',
  title: 'Abilities',
  description: 'What this DSH deployment can do: tools, host services and this plugin\'s own abilities, in one read-only list',

  loading: 'Reading the catalog…',
  retry: 'Retry',
  errorTitle: 'Could not read the catalog',
  errorHttp: 'The host answered HTTP {status}.',
  errorMalformed: 'The host answered something that is not a catalog.',

  empty: 'This deployment registers no abilities.',
  emptyHint: 'No tools, host services or custom abilities answered — usually a plugin that is not mounted, or a bare host.',

  counts: '{total} abilities, {available} available, {callable} callable',
  scopeNote: 'This list covers deployment-level registrations only: tools registered per session scope or behind permission conditions (file access, commands, subagents) are not listed — they are visible to a session, not to a deployment.',
  groupCount: '{count} items',

  search: 'Search abilities',
  searchPlaceholder: 'Filter by title, id or summary',
  searchNoMatch: 'No ability matches “{query}”',
  clearSearch: 'Clear search',

  sourceTool: 'Tool',
  sourceService: 'Service',
  sourceCustom: 'Custom',
  alternateAction: 'Workflow action',

  callable: 'Callable',
  unavailable: 'Not in this deployment',

  paramsToggle: 'Parameters ({count})',
  paramRequired: 'required',
  paramOptional: 'optional',

  failuresTitle: 'One layer could not be read',
  failuresHint: 'The sources below failed to collect; everything else is shown as usual.',

  groupSession: 'Session',
  groupWorkspace: 'Workspace',
  groupFile: 'Files',
  groupExec: 'Exec',
  groupSchedule: 'Schedule',
  groupModel: 'Model',
  groupMcp: 'MCP',
  groupSkill: 'Skills',
  groupAgent: 'Agents',
  groupGoal: 'Goals',
  groupNet: 'Network',
  groupOther: 'Other',
}

/** The keys this namespace defines. */
export type AbilitiesLocaleKey = keyof typeof zh

/**
 * Group name to dictionary key.
 *
 * Groups are data (the `GROUP_ORDER` enum), not copy: the dictionary only holds
 * the words. A group missing here is a compile error through the record type.
 */
export const GROUP_LABELS: Record<AbilityGroup, AbilitiesLocaleKey> = {
  session: 'groupSession',
  workspace: 'groupWorkspace',
  file: 'groupFile',
  exec: 'groupExec',
  schedule: 'groupSchedule',
  model: 'groupModel',
  mcp: 'groupMcp',
  skill: 'groupSkill',
  agent: 'groupAgent',
  goal: 'groupGoal',
  net: 'groupNet',
  other: 'groupOther',
}
