/**
 * Panel copy, in the two locales the shell ships.
 *
 * Only what the shell draws lives here: the sidebar row's label, the panel's
 * heading, and the buttons a person clicks. Everything an agent writes (titles,
 * details, commands) is data and is shown as written.
 *
 * @module @free-lzj/dsh-backlog/client/locales
 */

/** Chinese copy: the panel's primary language. */
export const zh = {
  panel: '遗留项',
  title: '遗留项台账',
  description: '跨会话留下的待办：要人删的临时文件、要人验收的改动、发现但没修的缺陷',
  kindCleanup: '该清理',
  kindVerify: '要验收',
  kindFix: '没修',
  kindFollowup: '待跟进',
  kindDecision: '待决定',
  filterOpen: '未完成',
  filterClosed: '已完成',
  filterAll: '全部',
  addPlaceholder: '加一条：要做什么，怎么算做完',
  addHint: '回车加入，Shift+回车换行',
  add: '加入',
  addFailed: '加入失败',
  empty: '没有未完成的遗留项',
  emptyClosed: '没有已完成的遗留项',
  loading: '读取中…',
  loadFailed: '读取失败',
  retry: '重试',
  done: '完成',
  drop: '丢弃',
  reopen: '重开',
  closeNote: '怎么完成或为什么丢弃（可留空）',
  acceptance: '验收',
  detail: '说明',
  paths: '路径',
  commands: '命令',
  copy: '复制',
  copied: '已复制',
  copyFailed: '复制失败',
  fromTool: 'agent 记录',
  fromPanel: '手动记录',
  fromApi: '外部接口',
  openCount: '条未完成',
  closedAtLabel: '完成于',
  commandsNote: '这些命令只展示，需要你自己在执行侧跑',
}

/** English copy for the sidebar row and the panel's controls. */
export const en = {
  panel: 'Backlog',
  title: 'Open loops',
  description: 'Leftovers that outlive a session: files only a person may delete, changes only a person can accept, defects noticed and not fixed',
  kindCleanup: 'Cleanup',
  kindVerify: 'To verify',
  kindFix: 'Unfixed',
  kindFollowup: 'Follow-up',
  kindDecision: 'To decide',
  filterOpen: 'Open',
  filterClosed: 'Closed',
  filterAll: 'All',
  addPlaceholder: 'Add one: what to do, and what "done" means',
  addHint: 'Enter to add, Shift+Enter for a new line',
  add: 'Add',
  addFailed: 'Could not add',
  empty: 'No open loops',
  emptyClosed: 'No closed loops',
  loading: 'Loading…',
  loadFailed: 'Could not load',
  retry: 'Retry',
  done: 'Done',
  drop: 'Drop',
  reopen: 'Reopen',
  closeNote: 'How it was finished, or why it is dropped (optional)',
  acceptance: 'Done when',
  detail: 'Detail',
  paths: 'Paths',
  commands: 'Commands',
  copy: 'Copy',
  copied: 'Copied',
  copyFailed: 'Copy failed',
  fromTool: 'from an agent',
  fromPanel: 'added by hand',
  fromApi: 'from the API',
  openCount: 'open',
  closedAtLabel: 'closed',
  commandsNote: 'Shown only; run them yourself',
}

/** The keys this namespace defines. */
export type BacklogLocaleKey = keyof typeof zh
