/**
 * The workbench's one stylesheet.
 *
 * A dynamically loaded browser half receives no stylesheet from the shell: the
 * Web client serves this package's `lib/client.js` and nothing else, so the
 * workbench carries its own copy and installs it once while the plugin is
 * applied.
 *
 * The rules follow DSH's own style guide (`docs/web-styling.zh.md` and
 * `docs/ui-radius.zh.md` in the harness repository) rather than inventing a
 * look:
 *
 * - every colour is a `--dsw-alias-*` semantic token, never a literal;
 * - radii come only from the shared scale (R8 compact control, R12 row, R16
 *   multi-line cell, R20 card, R28 panel) and neutral hairlines are `0.5px`;
 * - the header copies the conversation page's top bar and the view navigation
 *   copies its tab strip (`gap: 36px`, 13/16, business-primary plus a 2px bar),
 *   so the workbench reads as another DSH surface rather than a second product;
 * - font sizes always travel with their line height (14/22, 13/20, 12/18, 11/16);
 * - the controls themselves are the shared primitives; what is left here is
 *   layout and the two surfaces no primitive draws.
 *
 * @module @free-lzj/dsh-workbench/client/styles
 */

/** Class names the installed stylesheet defines. */
export const CLS = {
  root: 'dshc-root',
  header: 'dshc-header',
  title: 'dshc-title',
  tools: 'dshc-tools',
  search: 'dshc-search',
  nav: 'dshc-nav',
  navItem: 'dshc-nav-item',
  navItemActive: 'dshc-nav-item-active',
  body: 'dshc-body',
  view: 'dshc-view',
  viewHead: 'dshc-view-head',
  viewHeading: 'dshc-view-heading',
  viewHint: 'dshc-view-hint',
  viewMeta: 'dshc-view-meta',
  viewSubheading: 'dshc-view-subheading',
  appsTools: 'dshc-apps-tools',
  cards: 'dshc-cards',
  list: 'dshc-list',
  compact: 'dshc-compact',
  card: 'dshc-card',
  cardOpen: 'dshc-card-open',
  cardMain: 'dshc-card-main',
  cardIcon: 'dshc-card-icon',
  cardTitle: 'dshc-card-title',
  cardDesc: 'dshc-card-desc',
  cardActions: 'dshc-card-actions',
  empty: 'dshc-empty',
  noticePanel: 'dshc-notice-panel',
  noticeList: 'dshc-notice-list',
  notice: 'dshc-notice',
  noticeTitle: 'dshc-notice-title',
  noticeBody: 'dshc-notice-body',
  noticeTime: 'dshc-notice-time',
  noticeFoot: 'dshc-notice-foot',
  noticeGroups: 'dshc-notice-groups',
  noticeGroupNested: 'dshc-notice-group-nested',
  noticeDayList: 'dshc-notice-day-list',
  noticeRow: 'dshc-notice-row',
  noticeRowUnread: 'dshc-notice-row-unread',
  noticeRowHead: 'dshc-notice-row-head',
  noticeRowMeta: 'dshc-notice-row-meta',
  noticeUnreadDot: 'dshc-notice-unread-dot',
  noticeDetailModal: 'dshc-notice-detail-modal',
  noticeDetailContent: 'dshc-notice-detail-content',
  noticeDetailText: 'dshc-notice-detail-text',
  noticeDetailLink: 'dshc-notice-detail-link',
  noticeDetailFoot: 'dshc-notice-detail-foot',
  openError: 'dshc-open-error',
  attention: 'dshc-attention',
  attentionHead: 'dshc-attention-head',
  attentionHeading: 'dshc-attention-heading',
  attentionSubheading: 'dshc-attention-subheading',
  attentionList: 'dshc-attention-list',
  attentionItem: 'dshc-attention-item',
  attentionMain: 'dshc-attention-main',
  attentionTitle: 'dshc-attention-title',
  attentionBody: 'dshc-attention-body',
  attentionMeta: 'dshc-attention-meta',
  attentionMetaRow: 'dshc-attention-meta-row',
  attentionMainButton: 'dshc-attention-main-button',
  attentionActions: 'dshc-attention-actions',
  attentionFailure: 'dshc-attention-failure',
  attentionArchive: 'dshc-attention-archive',
  running: 'dshc-running',
  runningLabel: 'dshc-running-label',
  runningList: 'dshc-running-list',
  runningItem: 'dshc-running-item',
  noticeActions: 'dshc-notice-actions',
  noticeFailure: 'dshc-notice-failure',
  noticeSuccess: 'dshc-notice-success',
  noticeWarn: 'dshc-notice-warn',
  noticeError: 'dshc-notice-error',
  row: 'dshc-row',
  rowText: 'dshc-row-text',
  rowTitle: 'dshc-row-title',
  rowDesc: 'dshc-row-desc',
  selector: 'dshc-selector',
  chevron: 'dshc-chevron',
  board: 'dshc-board',
  boardHint: 'dshc-board-hint',
  boardFailure: 'dshc-board-failure',
  statusBar: 'dshc-status-bar',
  stat: 'dshc-stat',
  statValue: 'dshc-stat-value',
  statLabel: 'dshc-stat-label',
  boardColumns: 'dshc-board-columns',
  column: 'dshc-column',
  columnOver: 'dshc-column-over',
  columnHead: 'dshc-column-head',
  columnTitleRow: 'dshc-column-title-row',
  columnTitle: 'dshc-column-title',
  columnCount: 'dshc-column-count',
  columnHint: 'dshc-column-hint',
  columnEmpty: 'dshc-column-empty',
  cardsList: 'dshc-cards-list',
  cardsGrid: 'dshc-cards-grid',
  dayGroups: 'dshc-day-groups',
  dayGroup: 'dshc-day-group',
  boardCard: 'dshc-board-card',
  boardCardTitle: 'dshc-board-card-title',
  boardCardBody: 'dshc-board-card-body',
  cardFrom: 'dshc-card-from',
  cardRef: 'dshc-card-ref',
  cardPriority: 'dshc-card-priority',
  cardFacts: 'dshc-card-facts',
  cardNote: 'dshc-card-note',
  cardFoot: 'dshc-card-foot',
  cardExecutor: 'dshc-card-executor',
  cardStatus: 'dshc-card-status',
  cardWhen: 'dshc-card-when',
  cardBar: 'dshc-card-bar',
  detailHeading: 'dshc-detail-heading',
  detailList: 'dshc-detail-list',
  detailReasons: 'dshc-detail-reasons',
  detailReason: 'dshc-detail-reason',
  detailNote: 'dshc-detail-note',
  detailChainFoot: 'dshc-detail-chain-foot',
  cardDetailDialog: 'dshc-card-detail-dialog',
  cardDetailScroll: 'dshc-card-detail-scroll',
  cardDetailColumns: 'dshc-card-detail-columns',
  cardDetailSide: 'dshc-card-detail-side',
  cardDetailMain: 'dshc-card-detail-main',
  cardDetailFooterStart: 'dshc-card-detail-footer-start',
  steps: 'dshc-steps',
  step: 'dshc-step',
  stepIndex: 'dshc-step-index',
  stepBody: 'dshc-step-body',
  stepTitle: 'dshc-step-title',
  stepMeta: 'dshc-step-meta',
  stepWhen: 'dshc-step-when',
  stepTail: 'dshc-step-tail',
  stepNotice: 'dshc-step-notice',
  sessionBox: 'dshc-session-box',
  sessionLogTitle: 'dshc-session-log-title',
  sessionLog: 'dshc-session-log',
  logLine: 'dshc-log-line',
  ruleNotice: 'dshc-rule-notice',
  testBox: 'dshc-test-box',
  testVerdict: 'dshc-test-verdict',
  ruleRawBlock: 'dshc-rule-raw-block',
  ruleRawTitle: 'dshc-rule-raw-title',
  ruleRaw: 'dshc-rule-raw',
  ruleDropped: 'dshc-rule-dropped',
  ruleList: 'dshc-rule-list',
  ruleTree: 'dshc-rule-tree',
  ruleTreeTrigger: 'dshc-rule-tree-trigger',
  ruleTreeStem: 'dshc-rule-tree-stem',
  ruleTreeFan: 'dshc-rule-tree-fan',
  ruleTreeCol: 'dshc-rule-tree-col',
  ruleTreeNode: 'dshc-rule-tree-node',
  ruleTreeNodeOff: 'dshc-rule-tree-node-off',
  ruleTreeName: 'dshc-rule-tree-name',
  ruleTreeWhen: 'dshc-rule-tree-when',
  ruleTreeActions: 'dshc-rule-tree-actions',
  ruleTreeAction: 'dshc-rule-tree-action',
  ruleScopes: 'dshc-rule-scopes',
  ruleItem: 'dshc-rule-item',
  ruleHead: 'dshc-rule-head',
  ruleOrder: 'dshc-rule-order',
  ruleName: 'dshc-rule-name',
  ruleTools: 'dshc-rule-tools',
  ruleWhen: 'dshc-rule-when',
  ruleThen: 'dshc-rule-then',
  ruleWhenLabel: 'dshc-rule-when-label',
  ruleWhenValue: 'dshc-rule-when-value',
  ruleWhenValueButton: 'dshc-rule-when-value-button',
  ruleValueInput: 'dshc-rule-value-input',
  ruleCondition: 'dshc-rule-condition',
  ruleAction: 'dshc-rule-action',
  runList: 'dshc-run-list',
  runItem: 'dshc-run-item',
  runHead: 'dshc-run-head',
  runWhen: 'dshc-run-when',
  runRule: 'dshc-run-rule',
  runSubject: 'dshc-run-subject',
  runTail: 'dshc-run-tail',
  runActions: 'dshc-run-actions',
  runAction: 'dshc-run-action',
  focus: 'dshc-focus',
  focusList: 'dshc-focus-list',
  focusItem: 'dshc-focus-item',
  focusMain: 'dshc-focus-main',
  focusTitle: 'dshc-focus-title',
  focusMeta: 'dshc-focus-meta',
  focusState: 'dshc-focus-state',
  connectorList: 'dshc-connector-list',
  connectorItem: 'dshc-connector-item',
  connectorName: 'dshc-connector-name',
  connectorMeta: 'dshc-connector-meta',
  connectorDirection: 'dshc-connector-direction',
  connectorState: 'dshc-connector-state',
  connectorOn: 'dshc-connector-on',
  connectorOff: 'dshc-connector-off',
  connectorNote: 'dshc-connector-note',
  taskCard: 'dshc-task-card',
  taskCardHead: 'dshc-task-card-head',
  taskCardTitle: 'dshc-task-card-title',
  taskCardMeta: 'dshc-task-card-meta',
  taskCardFoot: 'dshc-task-card-foot',
  taskCardHint: 'dshc-task-card-hint',
  taskCardOpen: 'dshc-task-card-open',
  taskCardActions: 'dshc-task-card-actions',
  /** 复制 ID 靠左：它与右边那排「处理这条」的动作不是一回事。 */
  taskCardCopy: 'dshc-task-card-copy',
  archiveGroups: 'dshc-archive-groups',
  dimRow: 'dshc-dim-row',
  dimLabel: 'dshc-dim-label',
  chain: 'dshc-chain',
  chainStep: 'dshc-chain-step',
  chainStepFailed: 'dshc-chain-step-failed',
  chainGlyph: 'dshc-chain-glyph',
  chainBody: 'dshc-chain-body',
  chainName: 'dshc-chain-name',
  chainDetail: 'dshc-chain-detail',
  chainMark: 'dshc-chain-mark',
  chainStepRunning: 'dshc-chain-step-running',
  chainMore: 'dshc-chain-more',
  chainSummary: 'dshc-chain-summary',
  chainOut: 'dshc-chain-out',
  chainSpent: 'dshc-chain-spent',
  chainData: 'dshc-chain-data',
  detail: 'dshc-detail',
  detailHead: 'dshc-detail-head',
  detailTitle: 'dshc-detail-title',
  detailMeta: 'dshc-detail-meta',
  detailSection: 'dshc-detail-section',
  detailEvents: 'dshc-detail-events',
  detailEventRow: 'dshc-detail-event-row',
  detailEventAt: 'dshc-detail-event-at',
  detailEventText: 'dshc-detail-event-text',
  detailEventRule: 'dshc-detail-event-rule',
  detailActions: 'dshc-detail-actions',
  detailModal: 'dshc-detail-modal',
  detailModalContent: 'dshc-detail-modal-content',
  flowBar: 'dshc-flow-bar',
  flowSplit: 'dshc-flow-split',
  flowSide: 'dshc-flow-side',
  flowBox: 'dshc-flow-box',
  flowNodePane: 'dshc-flow-node-pane',
  flowFull: 'dshc-flow-full',
  flowNodeCard: 'dshc-flow-node-card',
  flowNodeHead: 'dshc-flow-node-head',
  flowNodeName: 'dshc-flow-node-name',
  flowNodeSection: 'dshc-flow-node-section',
  flowNodePre: 'dshc-flow-node-pre',
  flowHint: 'dshc-flow-hint',
  nodeList: 'dshc-node-list',
  nodeRow: 'dshc-node-row',
  nodeRowHead: 'dshc-node-row-head',
  nodeAt: 'dshc-node-at',
  nodeSpent: 'dshc-node-spent',
  nodeDetail: 'dshc-node-detail',
  flowTimeline: 'dshc-flow-timeline',
  flowTimelineSummary: 'dshc-flow-timeline-summary',
  runsLayout: 'dshc-runs-layout',
  runsMain: 'dshc-runs-main',
  runsStats: 'dshc-runs-stats',
  runsStat: 'dshc-runs-stat',
  runsStatValue: 'dshc-runs-stat-value',
  runsStatLabel: 'dshc-runs-stat-label',
  runsStatDot: 'dshc-runs-stat-dot',
  runsBar: 'dshc-runs-bar',
  runsGroups: 'dshc-runs-groups',
  runsGroup: 'dshc-runs-group',
  runsGroupHead: 'dshc-runs-group-head',
  runsGroupTitle: 'dshc-runs-group-title',
  runsGroupCount: 'dshc-runs-group-count',
  runsCards: 'dshc-runs-cards',
  runsCard: 'dshc-runs-card',
  runsCardOpen: 'dshc-runs-card-open',
  runsCardHead: 'dshc-runs-card-head',
  runsCardTitle: 'dshc-runs-card-title',
  runsCardMeta: 'dshc-runs-card-meta',
  runsCardFailure: 'dshc-runs-card-failure',
  runsCardActions: 'dshc-runs-card-actions',
  runsDetail: 'dshc-runs-detail',
  runsDetailHead: 'dshc-runs-detail-head',
  runsDetailTitle: 'dshc-runs-detail-title',
  runsDetailClose: 'dshc-runs-detail-close',
  runsDetailSection: 'dshc-runs-detail-section',
  runsDetailLabel: 'dshc-runs-detail-label',
  runsDetailValue: 'dshc-runs-detail-value',
  runsDetailActions: 'dshc-runs-detail-actions',
  runsNothing: 'dshc-runs-nothing',
} as const

/** Id of the one style element the workbench installs, keyed so a reload replaces it. */
const STYLE_ELEMENT_ID = 'dsh-workbench-styles'

/** The stylesheet body. */
const CSS = `
.${CLS.root}{display:flex;flex-direction:column;height:100%;min-height:0;background:var(--dsw-alias-bg-layer-1)}
.${CLS.header}{flex:none;box-sizing:border-box;display:flex;align-items:center;gap:8px;min-height:30px;padding:10px 28px 10px 20px}
.${CLS.title}{margin:0;font-size:16px;line-height:24px;font-weight:500;color:var(--dsw-alias-label-primary)}
.${CLS.tools}{margin-left:auto;display:flex;align-items:center;gap:8px}
.${CLS.search}{width:200px}
/* Conversation tabs, copied: 35px strip above the rule, 13/16 at weight 500,
   business-primary plus a 2px bar for the current one. The tab's own padding
   puts its bottom edge on the rule so the bar covers it. */
.${CLS.nav}{flex:none;display:flex;gap:36px;margin-top:10px;padding:0 28px 0 20px;border-bottom:0.5px solid var(--dsw-alias-border-l3)}
.${CLS.nav} .${CLS.navItem}{height:auto;min-height:0;padding:0 0 9px;border-radius:0;background:transparent;font-size:13px;line-height:16px;font-weight:500;color:var(--dsw-alias-label-tertiary);position:relative}
.${CLS.nav} .${CLS.navItem}:hover:not(:disabled){background:transparent;color:var(--dsw-alias-label-secondary)}
.${CLS.nav} .${CLS.navItem}:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.${CLS.nav} .${CLS.navItemActive},.${CLS.nav} .${CLS.navItemActive}:hover:not(:disabled){color:var(--dsw-alias-state-business-primary)}
.${CLS.nav} .${CLS.navItemActive}::after{content:'';position:absolute;right:0;left:0;bottom:-1px;height:2px;background:var(--dsw-alias-state-business-primary)}
.${CLS.body}{display:flex;flex:1;flex-direction:column;gap:16px;min-height:0;overflow-y:auto;padding:16px 28px 32px 20px}
.${CLS.body}>*{width:100%;max-width:1440px;margin-right:auto;margin-left:auto}
.${CLS.view}{display:flex;flex-direction:column;gap:10px}
/* 规则树：一个触发节点，横排到每条规则，再竖排到它自己的动作。连线只有 0.5px
   细线——横线是一条贯穿的「总线」，每列从它上面垂下一根。规则多到挤不下时整棵树
   横向滚动，而不是把节点压扁。 */
.${CLS.ruleTree}{display:flex;flex-direction:column;align-items:center;overflow-x:auto;padding:6px 0 10px}
.${CLS.ruleTreeTrigger}{padding:6px 12px;border:0.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-settings-card-fill);font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary)}
.${CLS.ruleTreeStem}{width:0;height:14px;border-left:0.5px solid var(--dsw-alias-border-l3)}
.${CLS.ruleTreeFan}{position:relative;display:flex;align-items:flex-start;gap:20px;padding-top:14px}
.${CLS.ruleTreeFan}::before{content:'';position:absolute;top:0;left:0;right:0;border-top:0.5px solid var(--dsw-alias-border-l3)}
.${CLS.ruleTreeCol}{position:relative;display:flex;flex-direction:column;align-items:center;min-width:0}
.${CLS.ruleTreeCol}::before{content:'';position:absolute;top:0;left:50%;height:14px;border-left:0.5px solid var(--dsw-alias-border-l3)}
.${CLS.ruleTreeNode}{box-sizing:border-box;width:176px;padding:6px 8px;border:0.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-settings-card-fill);font-size:12px;line-height:18px}
.${CLS.ruleTreeNodeOff}{opacity:0.55}
.${CLS.ruleTreeName}{display:block;font-weight:500;color:var(--dsw-alias-label-primary)}
.${CLS.ruleTreeWhen}{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px}
.${CLS.ruleTreeActions}{display:flex;flex-direction:column;gap:4px;width:100%;padding-top:10px}
.${CLS.ruleTreeAction}{padding:3px 8px;border:0.5px dashed var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);text-align:center}.${CLS.viewHead}{display:flex;flex-direction:column;gap:2px}
.${CLS.viewHeading}{margin:0;font-size:15px;line-height:22px;font-weight:500;color:var(--dsw-alias-label-primary)}
.${CLS.viewHint}{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.${CLS.viewMeta}{margin:0;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.${CLS.viewSubheading}{display:flex;align-items:center;gap:6px;margin:8px 0 0;font-size:13px;line-height:20px;font-weight:500;color:var(--dsw-alias-label-primary)}
.${CLS.appsTools}{display:flex;align-items:center;gap:8px;margin-bottom:4px}
/* The board: a summary strip, then three columns of cards — the seats that need a
   glance. The fourth seat (put away) is a folded row below them, because that is the
   one that grows without bound. The strip is a line of figures, not four controls —
   it carries no fill so it reads as a summary. The board never steals height from
   the attention queue above it: it grows to its content and the page scrolls. */
.${CLS.board}{display:flex;flex:none;flex-direction:column;gap:12px}
.${CLS.statusBar}{display:flex;flex:none;flex-wrap:wrap;align-items:center;gap:4px 24px}
.${CLS.stat}{display:flex;align-items:center;gap:6px}
.${CLS.statValue}{font-size:16px;line-height:24px;font-weight:500;color:var(--dsw-alias-label-primary)}
.${CLS.statLabel}{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.${CLS.boardHint}{margin:0;flex:none;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.${CLS.boardFailure}{margin:0;flex:none;font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary)}
.${CLS.boardColumns}{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;align-items:start}
/* 三个座位是平的：没有哪个天然更重要；窄屏退成单列（见文件末的媒体查询）。 */
.${CLS.column}{display:flex;flex-direction:column;gap:8px;min-width:0;padding:10px;border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-2)}
.${CLS.columnOver}{box-shadow:inset 0 0 0 1px var(--dsw-alias-state-business-primary)}
.${CLS.columnHead}{display:flex;flex:none;flex-direction:column;gap:2px}
.${CLS.columnTitleRow}{display:flex;align-items:center;gap:6px}
.${CLS.columnTitle}{margin:0;font-size:13px;line-height:20px;font-weight:500;color:var(--dsw-alias-label-primary)}
.${CLS.columnCount}{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.${CLS.columnHint}{margin:0;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.${CLS.columnEmpty}{margin:0;padding:16px 8px;border:1px dashed var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);text-align:center;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.${CLS.cardsList}{display:flex;flex-direction:column;gap:8px;margin:0;padding:0;list-style:none}
/* 待办铺成网格：一行八百多像素的卡，标题读起来要横着追字；两列刚好。 */
.${CLS.cardsGrid}{display:grid;grid-template-columns:repeat(auto-fill,minmax(360px,1fr));gap:8px;margin:0;padding:0;list-style:none}
.${CLS.dayGroups}{display:flex;flex-direction:column;gap:10px}
.${CLS.dayGroup}{display:flex;flex:none;flex-direction:column;gap:6px}
/* 一张任务卡：标题、来源、链路，加一条动作带。只读为主——动作只出现在失败和归档上。 */
.${CLS.taskCard}{display:flex;flex-direction:column;overflow:hidden;border:0.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-settings-card-fill)}
.${CLS.taskCard}:hover{background:var(--dsw-alias-interactive-bg-hover)}
.${CLS.taskCardOpen}{display:flex;flex-direction:column;gap:6px;width:100%;padding:10px 12px;border:0;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
.${CLS.taskCardOpen}:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
.${CLS.taskCardActions}{display:flex;justify-content:flex-end;gap:6px;padding:0 12px 8px}
.${CLS.taskCardCopy}{margin-right:auto}
/* 归档里的分组：每组一个折叠行，组与组之间留一点呼吸。 */
.${CLS.archiveGroups}{display:flex;flex-direction:column;gap:8px}
/* 归档的维度切换：一行胶囊，选中那档自己亮着。 */
.${CLS.dimRow}{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin:8px 0 4px}
.${CLS.dimLabel}{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.${CLS.taskCardHead}{display:flex;align-items:flex-start;gap:8px;min-width:0}
.${CLS.taskCardTitle}{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;flex:1;min-width:0;font-size:13px;line-height:20px;font-weight:500;color:var(--dsw-alias-label-primary)}
.${CLS.taskCardMeta}{display:inline-flex;flex:none;align-items:center;gap:4px}
.${CLS.taskCardFoot}{display:flex;align-items:center;justify-content:space-between;gap:8px;padding-top:6px;border-top:0.5px solid var(--dsw-alias-border-l2)}
.${CLS.taskCardHint}{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
/* 链路：一列圆点，一条发丝竖线把它们串起来。序列就是序列，不需要图布局引擎。 */
.${CLS.chain}{position:relative;display:flex;flex-direction:column;margin:0;padding:0;list-style:none}
.${CLS.chainStep}{position:relative;display:grid;grid-template-columns:16px minmax(0,1fr);align-items:start;gap:8px;padding:3px 0}
.${CLS.chainStep}::before{content:'';position:absolute;left:7px;top:16px;bottom:-3px;border-left:0.5px solid var(--dsw-alias-border-l2)}
.${CLS.chainStep}:last-child::before{display:none}
.${CLS.chainGlyph}{display:flex;align-items:center;justify-content:center;height:16px}
.${CLS.chainBody}{display:flex;min-width:0;flex-direction:column;gap:1px}
.${CLS.chainName}{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.${CLS.chainDetail}{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.${CLS.chainStepFailed} .${CLS.chainName}{color:var(--dsw-alias-state-error-primary)}
.${CLS.chainMark}{margin-left:6px;padding:0 4px;border-radius:var(--dsw-radius-sm);font-size:10px;line-height:14px;color:var(--dsw-alias-label-tertiary);background:var(--dsw-alias-bg-layer-3)}
.${CLS.chainStepRunning} .${CLS.chainGlyph}{animation:dshc-chain-pulse 1.1s ease-in-out infinite}
@keyframes dshc-chain-pulse{0%,100%{opacity:1}50%{opacity:.35}}
@media (prefers-reduced-motion:reduce){.${CLS.chainStepRunning} .${CLS.chainGlyph}{animation:none}}
.${CLS.chainMore}{display:block}
.${CLS.chainSummary}{display:block;cursor:pointer;list-style:none}
.${CLS.chainSummary}::-webkit-details-marker{display:none}
.${CLS.chainOut}{display:flex;flex-direction:column;gap:4px;margin-top:2px;padding:4px 8px;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-3)}
.${CLS.chainSpent}{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.${CLS.chainData}{margin:0;max-height:240px;overflow:auto;font-size:11px;line-height:16px;white-space:pre-wrap;word-break:break-word;color:var(--dsw-alias-label-secondary)}
/* 归档节奏：四个一档的选择，当前那档是主按钮。 */
/* 详情弹窗：抬头、触发记录、链路、动作。
   弹窗要装得下一张流程图，所以撑到 80% 视口；内容列自己滚，弹窗本身不滚。 */
.${CLS.detailModal}{width:80vw;height:80vh;max-height:100%}
.${CLS.detailModalContent}{flex:1;min-height:0;overflow-y:auto}
.${CLS.detail}{display:flex;flex-direction:column;gap:16px}
.${CLS.detailHead}{display:flex;flex-direction:column;gap:4px}
.${CLS.detailTitle}{margin:0;font-size:15px;line-height:22px;font-weight:500;color:var(--dsw-alias-label-primary)}
.${CLS.detailMeta}{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.${CLS.detailSection}{margin:0 0 6px;font-size:11px;line-height:16px;font-weight:500;color:var(--dsw-alias-label-tertiary)}
.${CLS.detailEvents}{display:flex;flex-direction:column;gap:4px;margin:0;padding:0;list-style:none}
.${CLS.detailEventRow}{display:grid;grid-template-columns:max-content minmax(0,1fr) max-content;align-items:baseline;gap:8px}
.${CLS.detailEventAt}{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}
.${CLS.detailEventText}{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.${CLS.detailEventRule}{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.${CLS.detailActions}{display:flex;flex-wrap:wrap;gap:6px}
/* 实例详情里的执行流程：左图画布、右一格详情。
   两栏是必须的——详情原来堆在画布下面，80vh 的弹窗里画布占掉一半，点一下节点卡片
   掉到折叠线以下，看着就是「点了没反应」。 */
.${CLS.flowSplit}{display:flex;align-items:stretch;gap:12px;min-height:0}
.${CLS.flowSide}{display:flex;flex-direction:column;gap:6px;flex:1;min-width:0;min-height:0}
.${CLS.flowBar}{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:24px}
.${CLS.flowBar} .${CLS.flowHint}{max-width:70%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.${CLS.flowBox}{border:0.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-lg);overflow:hidden;background:var(--dsw-alias-bg-layer-1)}
.${CLS.flowNodePane}{flex:none;width:320px;max-height:440px;overflow-y:auto;padding-right:2px}
/* 全屏：盖住整个视口，Esc 退出。弹窗再大也大不过屏幕。 */
.${CLS.flowFull}{position:fixed;inset:0;z-index:60;display:flex;flex-direction:column;padding:14px 16px;background:var(--dsw-alias-bg-layer-1)}
.${CLS.flowFull} .${CLS.flowSplit}{flex:1;min-height:0}
.${CLS.flowFull} .${CLS.flowBox}{flex:1;min-height:0;display:flex}
.${CLS.flowFull} .${CLS.flowNodePane}{width:400px;max-height:none}
.${CLS.flowNodeCard}{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border:0.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-2)}
.${CLS.flowNodeHead}{display:flex;align-items:center;gap:8px}
.${CLS.flowNodeName}{font-size:13px;line-height:18px;font-weight:500;color:var(--dsw-alias-label-primary)}
.${CLS.flowNodeSection}{margin:0;font-size:11px;line-height:16px;font-weight:500;color:var(--dsw-alias-label-tertiary)}
.${CLS.flowNodePre}{margin:0;max-height:220px;overflow:auto;font-size:11px;line-height:16px;white-space:pre-wrap;word-break:break-word;color:var(--dsw-alias-label-secondary)}
.${CLS.flowHint}{margin:0;font-size:11px;line-height:16px;color:var(--dsw-alias-state-warn-primary)}
.${CLS.nodeList}{display:flex;flex-direction:column;gap:8px;margin:0;padding:0;list-style:none}
.${CLS.nodeRow}{display:flex;flex-direction:column;gap:4px;padding:6px 8px;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-3)}
.${CLS.nodeRowHead}{display:flex;align-items:center;gap:8px}
.${CLS.nodeAt}{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}
.${CLS.nodeSpent}{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.${CLS.nodeDetail}{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary)}
.${CLS.flowTimeline}{margin-top:4px}
.${CLS.flowTimelineSummary}{cursor:pointer;list-style:none;font-size:11px;line-height:16px;font-weight:500;color:var(--dsw-alias-label-tertiary)}
.${CLS.flowTimelineSummary}::-webkit-details-marker{display:none}
.${CLS.boardCard}{position:relative;display:flex;flex-direction:column;gap:6px;padding:10px 12px;border:0.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-settings-card-fill);cursor:grab}
.${CLS.boardCard}:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.${CLS.cardFrom}{display:flex;align-items:center;gap:6px;min-width:0}
.${CLS.cardRef}{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.${CLS.cardPriority}{margin-left:auto;display:inline-flex;flex:none}
.${CLS.boardCardTitle}{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;margin:0;font-size:15px;line-height:22px;font-weight:500;color:var(--dsw-alias-label-primary)}
.${CLS.boardCardBody}{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.${CLS.cardFacts}{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.${CLS.cardNote}{margin:0;font-size:11px;line-height:16px;color:var(--dsw-alias-state-warn-primary)}
.${CLS.cardFoot}{display:flex;align-items:center;gap:6px;padding-top:6px;border-top:0.5px solid var(--dsw-alias-border-l2);font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary)}
.${CLS.cardExecutor}{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.${CLS.cardStatus}{flex:none;font-weight:500;color:var(--dsw-alias-label-primary)}
.${CLS.cardWhen}{margin-left:auto;flex:none;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
/* The action bar is always laid out and always visible: hiding it left a blank
   strip the height of a button inside every card, and "there is something you can
   do here" is worth more than the quiet. Keyboard focus still lights the card up. */
.${CLS.cardBar}{display:flex;flex-wrap:wrap;gap:6px}
.${CLS.detailHeading}{margin:12px 0 4px;font-size:13px;line-height:20px;font-weight:500;color:var(--dsw-alias-label-primary)}
.${CLS.detailList}{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:4px 12px;margin:0}
.${CLS.detailList} dt{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.${CLS.detailList} dd{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary)}
.${CLS.detailReasons}{display:flex;flex-direction:column;gap:2px;margin:0;padding:0 0 0 16px}
.${CLS.detailReason}{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.${CLS.detailNote}{margin:4px 0 0;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
/* 详情是产品页，不是确认框：Modal 的默认 380px 只够确认用，链路与会话放不下。
   宽度与高度都相对 Modal 的 padding box 定（不写 vh —— 主面板比 100vh 矮一个标题栏）。
   类名重复一次是为了把特异性抬到 CSS Module 之上：插件样式表与模块样式的注入顺序
   不可依赖，同优先级会看运气。 */
.${CLS.cardDetailDialog}.${CLS.cardDetailDialog}{width:min(960px,100%);max-height:100%}
.${CLS.cardDetailDialog} .${CLS.cardDetailScroll}{overflow-y:auto;min-height:0;flex:1 1 auto}
.${CLS.cardDetailColumns}{display:grid;grid-template-columns:minmax(0,320px) minmax(0,1fr);gap:24px;align-items:start}
.${CLS.cardDetailSide},.${CLS.cardDetailMain}{display:flex;min-width:0;flex-direction:column}
.${CLS.cardDetailFooterStart}{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-right:auto}
.${CLS.detailChainFoot}{display:flex;align-items:flex-start;gap:12px;margin-top:8px}
.${CLS.detailChainFoot} .${CLS.detailNote}{flex:1;margin:0}
@media (max-width:760px){
  .${CLS.cardDetailColumns}{grid-template-columns:minmax(0,1fr)}
}
/* 链路详情：一条竖列，步骤按发生顺序依次点亮（animation-delay 由行内样式给）。
   动画只是把顺序走一遍——播完就是一列静态可读的字，reduced-motion 下直接不播。 */
@keyframes dshc-step-in{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}
.${CLS.steps}{display:flex;flex-direction:column;gap:8px;margin:0;padding:0;list-style:none}
.${CLS.step}{display:grid;grid-template-columns:18px minmax(0,1fr) max-content;align-items:start;gap:8px;animation:dshc-step-in .3s ease-out both}
.${CLS.stepNotice}{opacity:.9}
.${CLS.stepIndex}{display:inline-flex;flex:none;align-items:center;justify-content:center;width:18px;height:18px;border-radius:50%;background:var(--dsw-alias-bg-layer-3);font-size:11px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.${CLS.stepBody}{display:flex;min-width:0;flex:1;flex-direction:column;gap:2px}
.${CLS.stepTitle}{font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary)}
.${CLS.stepMeta}{display:flex;flex-wrap:wrap;align-items:center;gap:6px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.${CLS.stepWhen}{font-size:11px;line-height:24px;color:var(--dsw-alias-label-tertiary);white-space:nowrap}
.${CLS.stepTail}{display:inline-flex;align-items:center;justify-content:flex-end;gap:6px}
@media (prefers-reduced-motion:reduce){
  .${CLS.step}{animation:none}
}
.${CLS.sessionBox}{display:flex;flex-direction:column;gap:6px;padding:8px 10px;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-2)}
.${CLS.sessionLogTitle}{margin:0;font-size:11px;line-height:16px;font-weight:500;color:var(--dsw-alias-label-secondary)}
.${CLS.sessionLog}{display:flex;flex-direction:column;gap:2px;max-height:160px;overflow-y:auto;margin:0;padding:0;list-style:none}
.${CLS.logLine}{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);white-space:pre-wrap}
/* 规则视图：一条规则一张卡（Rule → conditions → actions），命中记录各自一条。 */
.${CLS.ruleNotice}{margin:0;padding:8px 10px;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-2);font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);white-space:pre-wrap;overflow-wrap:anywhere}
.${CLS.testBox}{display:flex;flex-direction:column;gap:2px;margin-top:4px;padding:6px 8px;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-settings-card-fill);box-shadow:inset 0 0 0 0.5px var(--dsw-alias-settings-card-stroke)}
.${CLS.testVerdict}{margin:0;font-size:11px;line-height:16px;color:var(--dsw-alias-label-primary)}
.${CLS.ruleRawBlock}{border:0.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);padding:6px 10px}
.${CLS.ruleRawTitle}{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);cursor:pointer}
.${CLS.ruleRaw}{margin:6px 0 0;max-height:260px;overflow:auto;font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);white-space:pre-wrap;overflow-wrap:anywhere}
.${CLS.ruleDropped}{margin:0;padding:0 0 0 16px;font-size:11px;line-height:16px;color:var(--dsw-alias-state-warn-primary)}
.${CLS.ruleScopes}{margin:0 0 8px}
.${CLS.ruleList}{display:flex;flex-direction:column;gap:8px;margin:0;padding:0;list-style:none}
.${CLS.ruleItem}{display:flex;flex-direction:column;gap:6px;padding:10px 12px;border:0.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-settings-card-fill)}
.${CLS.ruleHead}{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.${CLS.ruleOrder}{display:inline-flex;align-items:center;justify-content:center;min-width:16px;height:16px;border-radius:50%;background:var(--dsw-alias-bg-layer-3);font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary)}
.${CLS.ruleName}{font-size:13px;line-height:20px;font-weight:500;color:var(--dsw-alias-label-primary)}
.${CLS.ruleTools}{display:inline-flex;align-items:center;gap:4px;margin-left:auto}
.${CLS.ruleWhen},.${CLS.ruleThen}{display:flex;flex-wrap:wrap;align-items:center;gap:6px;font-size:12px;line-height:18px}
.${CLS.ruleWhenLabel}{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.${CLS.ruleWhenValue}{font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.${CLS.ruleWhenValueButton}{height:auto;min-height:0;max-width:100%;padding:0 2px;border:0;border-bottom:1px dashed var(--dsw-alias-border-l4);border-radius:0;background:transparent;font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);text-align:left;cursor:pointer}
.${CLS.ruleWhenValueButton}:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.${CLS.ruleWhenValueButton}:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.${CLS.ruleValueInput}{display:flex;flex:1 1 240px;width:100%;min-width:0}
.${CLS.ruleCondition},.${CLS.ruleAction}{display:inline-flex;align-items:center;gap:4px}
/* 编辑时就地占一整行：长值列表不该挤在条件标签旁边只剩一个输入框的宽度。 */
.${CLS.ruleCondition}:has(> .${CLS.ruleValueInput}){flex:1 1 100%}
.${CLS.ruleValueInput}{flex:1 1 100%;width:100%}
.${CLS.runList}{display:flex;flex-direction:column;gap:6px;margin:0;padding:0;list-style:none}
.${CLS.runItem}{display:flex;flex-direction:column;gap:2px;padding:8px 10px;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-2)}
.${CLS.runHead}{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.${CLS.runWhen}{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.${CLS.runRule}{font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary)}
.${CLS.runSubject}{flex:1;min-width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.${CLS.runTail}{display:inline-flex;align-items:center;gap:6px;margin-left:auto}
.${CLS.runActions}{display:flex;flex-direction:column;gap:2px;margin:0;padding:0 0 0 4px;list-style:none}
.${CLS.runAction}{display:flex;align-items:center;gap:6px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary)}
.${CLS.focus}{display:flex;flex-direction:column;gap:10px}
.${CLS.focusList}{display:flex;flex-direction:column;gap:6px;margin:0;padding:0;list-style:none}
.${CLS.focusItem}{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 12px;border:0.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-settings-card-fill)}
.${CLS.focusMain}{display:flex;flex-direction:column;gap:2px;min-width:0}
.${CLS.focusTitle}{font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary)}
.${CLS.focusMeta}{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.${CLS.focusState}{display:inline-flex;align-items:center;gap:6px;flex:none}
.${CLS.connectorList}{display:flex;flex-direction:column;gap:6px;margin:0;padding:0;list-style:none}
.${CLS.connectorItem}{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:8px 10px;border:0.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-settings-card-fill)}
.${CLS.connectorName}{font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary)}
.${CLS.connectorMeta}{display:inline-flex;gap:4px}
.${CLS.connectorDirection}{padding:0 6px;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-3);font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary)}
.${CLS.connectorState}{display:inline-flex;gap:6px;margin-left:auto;font-size:11px;line-height:16px}
.${CLS.connectorOn}{color:var(--dsw-alias-state-success-primary)}
.${CLS.connectorOff}{color:var(--dsw-alias-label-tertiary)}
.${CLS.connectorNote}{flex-basis:100%;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.${CLS.cards}{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:10px;margin:0;padding:0;list-style:none}
.${CLS.list}{display:flex;flex-direction:column;gap:6px;margin:0;padding:0;list-style:none}
.${CLS.compact}{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:8px;margin:0;padding:0;list-style:none}
.${CLS.card}{position:relative;display:flex;flex-direction:column;width:100%;min-width:0;overflow:hidden;border:0.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-settings-card-fill)}
.${CLS.cardOpen}{box-sizing:border-box;display:flex;flex:1 1 auto;flex-direction:column;align-items:stretch;gap:2px;width:100%;min-height:52px;padding:12px 14px;border:0;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
.${CLS.cardOpen}:hover{background:var(--dsw-alias-interactive-bg-hover)}
.${CLS.cardOpen}:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
.${CLS.compact} .${CLS.cardOpen}{min-height:0;padding:10px 12px}
.${CLS.cardMain}{display:flex;align-items:center;justify-content:space-between;gap:12px;min-width:0}
.${CLS.compact} .${CLS.cardMain}{gap:8px}
.${CLS.cardIcon}{display:inline-flex;flex:none;align-items:center;justify-content:center;color:var(--dsw-alias-label-secondary)}
.${CLS.cardTitle}{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14px;line-height:20px;font-weight:500;color:var(--dsw-alias-label-primary)}
.${CLS.cardDesc}{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.${CLS.cardActions}{position:absolute;top:4px;right:4px;display:flex;align-items:center;opacity:0}
.${CLS.card}:hover .${CLS.cardActions},.${CLS.card}:focus-within .${CLS.cardActions}{opacity:1}
.${CLS.empty}{margin:0;padding:16px 0;text-align:center;font-size:13px;line-height:20px;color:var(--dsw-alias-label-tertiary)}
/* The notice popover is portaled, so it carries its own fixed frame and the
   same layer the shared menu list uses to clear modal overlays (z 1000). */
.${CLS.noticePanel}{position:fixed;top:auto;left:auto;z-index:1100}
.${CLS.noticeList}{display:flex;flex-direction:column;width:360px;max-height:440px;overflow-y:auto;padding:8px}
.${CLS.notice}{display:flex;flex-direction:column;gap:2px;padding:8px;border-radius:var(--dsw-radius-md)}
.${CLS.noticeTitle}{font-size:13px;line-height:20px;font-weight:500;color:var(--dsw-alias-label-primary)}
.${CLS.noticeActions}{display:flex;gap:6px;flex-wrap:wrap;margin-top:2px}
.${CLS.openError}{margin:0 0 8px;font-size:13px;line-height:20px;color:var(--dsw-alias-state-error-primary)}
.${CLS.attention}{display:flex;flex:none;flex-direction:column;gap:8px;padding:12px;border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-settings-card-fill);box-shadow:inset 0 0 0 0.5px var(--dsw-alias-settings-card-stroke)}
.${CLS.attentionHead}{display:flex;align-items:center;justify-content:space-between;gap:8px}
.${CLS.attentionHeading}{margin:0;font-size:14px;line-height:22px}
.${CLS.attentionSubheading}{margin:4px 0 0;font-size:12px;line-height:18px;font-weight:500;color:var(--dsw-alias-label-secondary)}
.${CLS.attentionList}{list-style:none;margin:0;padding:0;display:flex;flex-direction:column}
.${CLS.attentionItem}{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:6px 0;border-bottom:0.5px solid var(--dsw-alias-border-l2)}
.${CLS.attentionMain}{display:flex;flex-direction:column;gap:2px;min-width:0}
.${CLS.attentionTitle}{font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary)}
.${CLS.attentionBody}{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.${CLS.attentionMeta}{display:flex;align-items:center;gap:6px}
.${CLS.attentionMetaRow}{display:flex;align-items:center;justify-content:space-between;gap:8px}
/* 标题即入口：点它看全部交代，按钮留给「要做什么」，两件事不挤在一个按钮上。 */
.${CLS.attentionMainButton}{display:flex;flex-direction:column;gap:2px;min-width:0;padding:0;border:0;background:transparent;font:inherit;text-align:left;cursor:pointer}
.${CLS.attentionMainButton}:hover .${CLS.attentionTitle}{text-decoration:underline}
.${CLS.attentionActions}{display:flex;gap:6px;flex-wrap:wrap;flex-shrink:0}
.${CLS.attentionFailure}{flex-basis:100%;margin:2px 0 0;font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary)}
/* 归档默认收着：处理完的条目该离开视线，而不是留在原地被标成灰色。 */
.${CLS.attentionArchive}{display:flex;flex-direction:column;gap:4px;min-height:0}
.${CLS.running}{display:flex;flex-direction:column;gap:2px;padding:6px 8px;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-2)}
.${CLS.runningLabel}{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.${CLS.runningList}{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:2px}
.${CLS.runningItem}{display:flex;flex-direction:column}
.${CLS.noticeFailure}{margin:0 0 4px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.${CLS.noticeBody}{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);white-space:pre-wrap}
.${CLS.noticeTime}{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.${CLS.noticeSuccess} .${CLS.noticeTitle}{color:var(--dsw-alias-state-success-primary)}
.${CLS.noticeWarn} .${CLS.noticeTitle}{color:var(--dsw-alias-state-warn-primary)}
.${CLS.noticeError} .${CLS.noticeTitle}{color:var(--dsw-alias-state-error-primary)}
.${CLS.noticeFoot}{display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:6px 8px 0;margin-top:6px;border-top:0.5px solid var(--dsw-alias-border-l2)}
/* 通知列表按「月 > 周 > 日」三级折起来：靠缩进而不是靠多一层菜单表达嵌套。 */
.${CLS.noticeGroups}{display:flex;flex-direction:column;gap:2px}
.${CLS.noticeGroupNested}{display:flex;flex-direction:column;gap:2px;margin-left:4px;padding-left:10px;border-left:0.5px solid var(--dsw-alias-border-l2)}
.${CLS.noticeDayList}{display:flex;flex-direction:column;gap:2px;margin:0;padding:0;list-style:none}
.${CLS.noticeRow}{display:flex;flex-direction:column;gap:2px;width:100%;padding:8px;border:0;border-radius:var(--dsw-radius-md);background:transparent;font:inherit;text-align:left;cursor:pointer}
.${CLS.noticeRow}:hover{background:var(--dsw-alias-interactive-bg-hover)}
.${CLS.noticeRowHead}{display:flex;align-items:baseline;gap:6px;min-width:0}
.${CLS.noticeRowHead} .${CLS.noticeTitle}{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.${CLS.noticeRowMeta}{display:flex;flex-wrap:wrap;align-items:center;gap:4px;margin-top:2px}
/* 未读用一个小点，而不是整行加粗：一屏里全是粗体等于没有重点。 */
.${CLS.noticeUnreadDot}{flex:none;width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-state-warn-primary)}
.${CLS.noticeRowUnread} .${CLS.noticeTitle}{font-weight:600}
.${CLS.noticeDetailModal}{width:560px;max-width:90vw}
.${CLS.noticeDetailContent}{max-height:60vh;overflow-y:auto}
.${CLS.noticeDetailText}{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary);white-space:pre-wrap}
.${CLS.noticeDetailLink}{align-self:flex-start;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:0;border:0;background:transparent;font:inherit;font-size:12px;line-height:18px;color:var(--dsw-alias-link);text-align:left;cursor:pointer}
.${CLS.noticeDetailLink}:hover{text-decoration:underline}
.${CLS.noticeDetailFoot}{display:flex;justify-content:flex-end}
.${CLS.row}{display:flex;align-items:center;gap:8px;padding:16px 0;border-bottom:0.5px solid var(--dsw-alias-border-l2)}
.${CLS.rowText}{display:flex;flex:1;flex-direction:column;gap:4px;min-width:0;padding-right:48px}
.${CLS.rowTitle}{font-size:14px;line-height:22px;color:var(--dsw-alias-label-primary)}
.${CLS.rowDesc}{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.${CLS.selector}{display:inline-flex;align-items:center;gap:12px;height:36px;padding:0 14px;border:0;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-module-platform);font:inherit;font-size:14px;line-height:22px;color:var(--dsw-alias-label-primary);cursor:pointer}
.${CLS.selector}:hover{background:var(--dsw-alias-interactive-bg-hover)}
.${CLS.chevron}{flex:none}

/* 执行体页：统计条 + 分组卡片 + 右侧详情，不用一整列。 */
.dshc-runs-layout{display:grid;grid-template-columns:minmax(0,1fr);gap:16px;align-items:start}
.dshc-runs-layout[data-detail='true']{grid-template-columns:minmax(0,1fr) 300px}
.dshc-runs-main{display:flex;flex-direction:column;gap:14px;min-width:0}
.dshc-runs-stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px}
.dshc-runs-stat{display:flex;align-items:center;gap:8px;padding:10px 12px;border:0.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-settings-card-fill)}
.dshc-runs-stat-value{font-size:18px;line-height:24px;font-weight:600;color:var(--dsw-alias-label-primary)}
.dshc-runs-stat-label{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.dshc-runs-stat-dot{flex:none}
.dshc-runs-bar{display:flex;flex-wrap:wrap;align-items:center;gap:10px}
.dshc-runs-groups{display:flex;flex-direction:column;gap:16px}
.dshc-runs-group{display:flex;flex-direction:column;gap:8px}
.dshc-runs-group-head{display:flex;align-items:baseline;gap:8px;min-width:0}
.dshc-runs-group-title{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px;line-height:20px;font-weight:500;color:var(--dsw-alias-label-secondary)}
.dshc-runs-group-count{flex:none;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.dshc-runs-cards{display:flex;flex-wrap:wrap;gap:8px}
.dshc-runs-card{position:relative;display:flex;flex:1 1 260px;flex-direction:column;max-width:360px;min-width:0;overflow:hidden;border:0.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-settings-card-fill)}
.dshc-runs-card[data-selected='true']{border-color:var(--dsw-alias-state-business-primary)}
.dshc-runs-card-open{display:flex;flex:1 1 auto;flex-direction:column;gap:6px;padding:12px 14px;border:0;background:transparent;font:inherit;text-align:left;cursor:pointer}
.dshc-runs-card-open:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dshc-runs-card-open:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
.dshc-runs-card-head{display:flex;align-items:flex-start;gap:6px;min-width:0}
.dshc-runs-card-title{display:-webkit-box;flex:1;min-width:0;overflow:hidden;-webkit-box-orient:vertical;-webkit-line-clamp:2;font-size:13px;line-height:20px;font-weight:500;color:var(--dsw-alias-label-primary);word-break:break-word}
.dshc-runs-card-meta{display:flex;flex-wrap:wrap;align-items:center;gap:6px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.dshc-runs-card-failure{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;line-height:16px;color:var(--dsw-alias-state-error-primary)}
.dshc-runs-card-actions{display:flex;flex-wrap:wrap;gap:4px;padding:0 14px 10px}
.dshc-runs-detail{position:sticky;top:12px;display:flex;flex-direction:column;gap:12px;padding:14px;border:0.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-settings-card-fill)}
.dshc-runs-detail-head{display:flex;align-items:flex-start;gap:8px;min-width:0}
.dshc-runs-detail-title{display:-webkit-box;flex:1;min-width:0;overflow:hidden;-webkit-box-orient:vertical;-webkit-line-clamp:3;font-size:14px;line-height:20px;font-weight:500;color:var(--dsw-alias-label-primary);word-break:break-word}
.dshc-runs-detail-close{flex:none}
.dshc-runs-detail-section{display:flex;flex-direction:column;gap:4px}
.dshc-runs-detail-label{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.dshc-runs-detail-value{font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary);word-break:break-word}
.dshc-runs-detail-actions{display:flex;flex-wrap:wrap;gap:6px}
.dshc-runs-nothing{padding:24px 0;text-align:center;font-size:13px;line-height:20px;color:var(--dsw-alias-label-tertiary)}
@media (max-width:1080px){
  .dshc-runs-layout[data-detail='true']{grid-template-columns:minmax(0,1fr)}
  .dshc-runs-detail{position:static}
  .dshc-runs-stats{grid-template-columns:repeat(2,minmax(0,1fr))}
}

/* Narrow panels: the three columns become one scrolling stack. A 2560px window
   still reads as a page because the body caps its content width above. */
@media (max-width:1080px){
  .${CLS.boardColumns}{grid-template-columns:minmax(0,1fr)}
}
@media (max-width:720px){
  .${CLS.header}{padding:8px 16px}
  .${CLS.nav}{gap:20px;padding:0 16px}
  .${CLS.body}{padding:12px 16px 24px}
}
`

/**
 * Install the stylesheet once.
 * @returns the disposer that removes it (the browser half's unload).
 */
export function installWorkbenchStyles(): () => void {
  if (typeof document === 'undefined') return () => {}
  const existing = document.querySelector(`style[data-plugin-css=${JSON.stringify(STYLE_ELEMENT_ID)}]`)
  if (existing !== null) return () => {}
  const style = document.createElement('style')
  style.dataset.plugin = '@free-lzj/dsh-workbench'
  style.dataset.pluginCss = STYLE_ELEMENT_ID
  style.textContent = CSS
  document.head.appendChild(style)
  return () => {
    style.remove()
  }
}
