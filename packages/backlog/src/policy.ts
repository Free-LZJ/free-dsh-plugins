/**
 * The one paragraph an agent reads at the start of every turn.
 *
 * A tool nobody knows about is a tool nobody calls. The section is short on
 * purpose: it says *when* a leftover belongs here, and what this plugin will
 * never do (run the command, delete the file) so the model does not try to make
 * it act on its behalf.
 *
 * The host's system-prompt service is reached through its documented shape,
 * declared here rather than imported: no package in this repository ships that
 * service's types, and the plugin must still mount where the service is absent.
 *
 * @module @free-lzj/dsh-backlog/policy
 */

import type { Context } from '@deepseek-ai/cordis'

/** The slice of the harness's system-prompt service this plugin uses. */
export interface PromptSectionApi {
  /**
   * Add one named section to the prompt.
   * @param definition - name, ordering weight, and text.
   * @returns a disposer removing the section again.
   */
  section(definition: { readonly name: string; readonly order: number; readonly text: string }): () => void
  /**
   * The ordering weight the host gives a known section.
   * @param name - a host section name such as `TEAM_POLICY`.
   * @returns the weight, when the host reports one.
   */
  getSectionOrder(name: string): number | undefined
}

/** Section name, unique among the host's sections. */
export const POLICY_SECTION = 'backlog:policy'

/** The weight used when the host does not report `TEAM_POLICY`. */
const FALLBACK_TEAM_POLICY_ORDER = 600

/** How far below/above the team policy this section sits; it is a sibling, just later. */
const OFFSET = 100

/** What every agent is told about this plugin, every turn. */
export const BACKLOG_POLICY = [
  '## 遗留项（backlog）',
  '',
  '只在「跨会话仍然成立、要人做完才算完」时才用 `backlog_add`：临时文件/目录/分支/worktree 还在且只有人手删；改动需要人在真机上验收；发现但本次不修的缺陷；跑完没看的结果。只写在回复末尾的东西下一个人看不到。',
  '',
  '- 写清怎么做完：`title` 一行说要做的事，`acceptance` 写验收判据，`detail` 补原因与位置，`paths`/`commands` 每行一个。',
  '- 不要用它替代 `todo_write`（只管当前会话）或 `workbench_notify`（现在就有人在看）。',
  '- 会话收尾前用 `backlog_list` 自查一遍；做完的用 `backlog_close` 关掉，别留僵尸条目。',
  '- 它只展示和复制路径与命令，不执行任何删除或命令：要动手的是人。',
].join('\n')

/**
 * Register the policy section, if the prompt surface is mounted.
 * @param ctx - the Host plugin context.
 */
export function registerPolicy(ctx: Context): void {
  ctx.inject(['systemPrompt'], (inner) => {
    const api = inner.get('systemPrompt') as unknown as PromptSectionApi | undefined
    if (api === undefined || typeof api.section !== 'function') return
    const reported = typeof api.getSectionOrder === 'function' ? api.getSectionOrder('TEAM_POLICY') : undefined
    const base = typeof reported === 'number' && Number.isFinite(reported) ? reported : FALLBACK_TEAM_POLICY_ORDER
    inner.effect(
      () => api.section({ name: POLICY_SECTION, order: base + OFFSET, text: BACKLOG_POLICY }),
      'backlog: policy section',
    )
  })
}