/**
 * Panel copy, in the two locales the shell ships.
 *
 * Shell labels and the conversation's task-result heading live here. The Host
 * serves the framed mail document with its own copy.
 *
 * @module @free-lzj/dsh-mail/client/locales
 */

/** Chinese copy: the panel's primary language. */
export const zh = {
  panel: '邮件',
  title: '邮件面板',
  taskResult: '任务结果',
  openSource: '打开邮件',
  description: '读、搜、标已读、星标与删除，新邮件可按规则交给 agent',
}

/** English copy for the sidebar entry and the frame's accessible name. */
export const en = {
  panel: 'Mail',
  title: 'Mail panel',
  taskResult: 'Task result',
  openSource: 'Open email',
  description: 'Read, search, flag and delete; hand new mail to an agent by rule',
}

/** The keys this namespace defines. */
export type MailLocaleKey = keyof typeof zh
