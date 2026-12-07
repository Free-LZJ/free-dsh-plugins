# @free-lzj/dsh-workbench

**DSH 的工作台：插件有了统一的首页，通知有了统一的出口，规则有了唯一的一份状态。**

装好后侧边栏第一个图标就是它。工作台的顶栏是**六个视图**：看板（默认）/ 待处理 / 执行记录 / 事件流 / 连接器 / 应用——视觉与对话页的「对话 / 轨迹 / 上下文」同一套页签规格。**应用**是已接入工作台的插件列表（默认卡片宫格，可切列表 / 紧凑网格，支持搜索与置顶），点卡片在主区域打开那个插件的面板。**看板**是决策结果的视图：进来的工作事件先分类、再路由，最后落成卡片。六个视图都住在同一个 `main:workbench` 面板里，切换只改一个字段。同时它是**平台内核**：面板怎么接进来、通知怎么发出去，都由它事先定好的接口说了算。

工作表里只有接入过的插件——没接入的第三方插件不会出现在应用视图，工作台不枚举 profile 里装了什么。所以「工作台里有什么」完全由各插件自己声明，不由 dsh 加载了什么决定。

## 能力

### 1. 面板接入契约

插件不再自己抢侧边栏，而是声明「我是工作台的一个面板」：

```ts
import { useWorkbenchPanel } from '@free-lzj/dsh-workbench-contract'

export function apply(ctx: ClientContext): void {
  useWorkbenchPanel(ctx, {
    id: 'mail',                       // main 槽的键，工作台按它打开面板
    title: () => t('panel'),
    description: () => t('description'),
    keywords: () => ['mail', 'imap'],
    order: 20,
    render: MailPanel,                // 面板本体；布局照常给它 main 的两个席位
    icon: <MailIcon />,
  }, {
    locale: NS,                       // 没有工作台时，退回自己的侧边栏入口
    order: 40,
    label: () => t('panel'),
    Icon: MailIcon,
  })
}
```

两种模式由**运行时**决定，不是编译期开关：

| 模式 | 什么时候 | 结果 |
|---|---|---|
| **接入** | 组合里有工作台 | 插件交出侧边栏那一格，只在工作台首页出现；面板本身（`main:<id>`）**保留**，工作台按这个键打开它 |
| **独立** | 没有工作台 / 工作台被禁用 | 插件保留自己的侧边栏图标与面板，行为和装工作台之前完全一样 |

判断不是「启动时看一次」：Loader 行的顺序由用户的 profile 决定，工作台可能**晚于**插件挂载；工作台被禁用时插件也要把侧边栏还回来。所以契约用 `ctx.inject` 跟随服务出现/消失，这条路径有专门的测试。

契约由独立的 [`@free-lzj/dsh-workbench-contract`](../workbench-contract) 提供。它是**零运行时 import 的普通模块**：消费方打包时把它内联进去，所以插件不需要工作台在页面的 module table 里，也**不产生运行时依赖**——没装工作台照样能装上。

### 2. 通知接口 + 可替换渠道

任何插件（Host 半边）都能把一条通知交给工作台统一处理：

```ts
await ctx.workbench?.notify({
  title: '新邮件',
  body: '来自张三：季度评审改到周四',
  tone: 'info',
  source: 'mail',
})
```

工作台决定「怎么告诉用户」：渠道是一组**策略**，注册在内核里、由配置多选启用。

还有一条是工作台自己发的：**一条任务这一轮失败时**，Host 半边会投一条 `tone: 'error'` 的通知——标题是「任务失败：<任务标题>」，正文是断点那一步的原话（链停在那里，后面的动作没有执行），带会话的顺手挂上 `sessionId`。同一轮只喊一次，重跑再失败会再喊；**重启前就失败的不补发**，把旧账从头上再喊一遍只会让人把通知关掉。它走的就是上面这套渠道，所以关掉桌面与声音，就只剩通知中心里的一条记录。

### 3. 任务看板

看板是工作台的第一个视图：一行状态条（待处理 / 进行中 / 已处理 / 异常）+ **待处理 / 进行中 / 已处理**三列，每列有名称、计数、一句说明与空态。**一件事一张卡**：同一件事派生出来的卡（邮件派单 → 子会话 → 会话里的子派单）共用 `rootId`，看板按它收成一张链路卡，卡面标「N 步」，列的计数与状态条数的也是链路数而不是卡数——一步在跑就算进行中，一步在等就算待处理。卡片按五行解剖：来源与单号与优先级、标题、描述、类型与置信度、执行器与状态与最后活动（规则版本与路由 id 收进详情，卡面不印版本号）；置信度低于 0.6 的卡上直接写明「低于阈值，未自动派单」。操作条（派单 / 详情 / 移到…）常显——隐藏过一版，card 底部空出一条按钮高的白带，比少几个按钮更难看。空看板只说一次，不叠状态条与三列空框。

移列两条路都通：HTML5 拖拽（列在悬停时高亮），以及卡片上的「移到…」菜单——**拖拽不可键盘化，所以菜单不是备选而是等价路径**。卡片详情走 `Modal`（DSH 没有 Drawer 原语），但**是宽版**：`Modal` 默认 `width: min(380px,100%)` 只够确认框，详情把 `className` 覆到 `min(960px,100%)`、高度吃满 Modal 的 padding box（不写 `100vh`，主面板比视口矮一个标题栏），正文两栏——左栏是「这件事是什么」（分类、优先级、置信度、执行器、规则与版本、判断依据），右栏是「它怎么走到现在」（链路 + 会话日志），760px 以下回落单列。**动作全在底栏**（移到… / 已回写 / 派单 / 关闭），正文只放信息，读和做不混在一列里。链路是一条竖向步骤条，把这件事的每一步（含挂在这条链上的通知）按发生顺序列出来，打开时依次点亮，配一个「重播流转」重走一遍（纯 CSS `animation-delay`，`prefers-reduced-motion` 下不播）。卡片有会话时右栏还带只读日志与插话输入框。

「已处理」列按天折叠：今天展开，更早的每天一行，点开才列——找历史靠搜索，不靠一直往下滚。键盘走位是 `j` / `k` 在**屏幕上可见的**卡片之间移动焦点（折叠起来的卡不在其中）、`Enter` 开详情、`Esc` 关。

### 4. 规则视图

工作台第四个入口以外的那一页（`规则`）：**规则文件里现在有哪些规则**、每条规则的条件与动作（动作只展示，不带开关）、规则顺序与启停，以及引擎最近对哪些事件做了什么、还能不能撤销（含试跑）。

**规则状态归工作台。** 事件流、任务链、任务记录、撤销与到期执行都在 [`@free-lzj/dsh-decision`](../decision/README.md) 的 `TaskEngine` 里，由本包的 Host 半边实例化并持有，通过 `ctx.workbench.tasks` 露给连接器；页面读的是它自己的 `/dsh-workbench/rules/*`，写完立刻回读，所以页面上看到的永远是引擎手上的那一份。

连接器（今天只有邮件）只做两件事：把收到的事件喂给引擎（`triage()`），并把自己的条件与动作注册进引擎。引擎不认识任何邮件字段。

**没装连接器**是正常状态：规则页说「还没有连接器提供规则」，不画一份空规则表让人以为装错了；「引擎没响应」是另一句话，两者在页面上长得不一样。

改**条件**不在这页做：规则是磁盘上的文本，条件怎么写属于编辑文件，所以每条规则带一个「复制修改指令」——把规则当前定义和文件路径拼成一段话进剪贴板，粘给 agent 就行；剪贴板拿不到（非安全上下文）时退化成把整段指令显示出来，不静默失败。页面底部另有规则原文（`<details>`，只读），要看文件真正长什么样不必去翻磁盘。

**试跑**在每条命中记录上：记录里已经带着那件事在哪（账号 / 文件夹 / uid），所以不用再给一个「选事件」的控件——点一下拿它重跑当前规则，就地回答「会命中哪条、会做什么、为什么」，**不改动任何东西**。

连接器视图列出已注册的 `TaskConnector`、节点类型、触发器与等待探针。**没有事件模拟器**：事件只从真实连接器进来。

流转统一由 `@free-lzj/dsh-decision` 的 `TaskEngine` 执行：

| 阶段 | 作用 |
|---|---|
| 触发器 | 连接器把事件交给引擎；按优先级首个接手的连接器定任务，`dedupeKey` 挡住重复事件 |
| 分类 | 可选；标签集为空时整个跳过，不额外调用模型 |
| 流程图 / 规则 | 从 `events/`、`workflows/` 或迁移后的 `rules.yml` 读取，按优先级和边条件路由 |
| 动作 | `session`、`llm`、`notify`、`http`、`script`、`mcp` 等实现由连接器注册；核心只按接口分发 |
| 记录 | 一个事件至多一个任务，一个任务只有一条 `TaskNode` 链；失败保留断点，可关闭、重试或取消 |

工作台只做门面和投影：看板、执行体、规则/命中记录和通知都从同一台引擎与同一份台账读取，不再另存一套卡片状态。

| 渠道 | 行为 |
|---|---|
| `desktop` | 走浏览器 Web Notification，在 Windows 通知中心弹出（需要授权） |
| `inapp` | 工作台通知中心：铃铛角标 + 列表 |
| `sound` | 一声短提示音 |

- 前两个渠道**只在有页面打开时**才计划投递（`plan()` 会回答否），因此不会「通知丢掉还不知道」。需要一个「没开页面也能送达」的渠道时，注册一个新的实现即可——见下面「加一个渠道」。
- 一条通知可以同时走多个渠道；某个渠道失败只影响它自己，`notify()` 不 reject，通知照常进中心。
- 至少保留一个渠道：设置行的最后一个开关是锁住的。
- 配置里出现本版本不认识的渠道 id（升级删了实现）会被丢弃并告警，不会让配置整个失效。

### 5. 条目契约：通知能被「处理」

`notify` 是一条**一次性通知**：收完就完了，不能标记已处理、不能点、不能追责。需要用户做一个决定时用 `raise`——它多给两样东西：**身份**（返回的 id）与**状态**。

```ts
const item = await ctx.workbench?.raise({
  title: '建议归档这封推广邮件',
  body: '规则「推广与电子报」把 1 封邮件移到了「推广」',  // 列表里那一行摘要
  detail: '命中的是 rule:v3「推广与电子报」；这封信来自 newsletter@…。归档后可在「推广」文件夹找回。',
  source: 'mail',
  kind: 'mail',                     // 谁举起的：点按钮时路由回它
  sessionId: '…',                   // 点通知时落到这个会话（可选）
  task: { connector: 'dsh', key: '…' },  // 或者落到看板上的这张卡（可选）
  actions: [
    { id: 'apply', label: '执行', style: 'primary' },
    { id: 'skip', label: '不用' },
  ],
})
```

举起方注册「用户点了我的条目」的处理器：

```ts
ctx.workbench?.onAction('mail', async (item, actionId) => {
  if (actionId !== 'apply') return
  // 真正把事做掉；抛出的错误会显示在条目旁边，而且**条目不会被标成已处理**
})
```

| 能力 | 说明 |
|---|---|
| `raise(notice)` | 建一条条目；`notify` 就是它的退化形态（没有动作） |
| `onAction(kind, handler)` | 按 `kind` 注册处理器；重复注册后者生效，注销后点击被拒绝 |
| `actOn(id, actionId)` | 用户点了某个动作。**处理器成功才标 `resolved`**——失败必须留在队列里 |
| `dismiss(id)` | 用户说「不是我的事」 |
| `snooze(id, until)` | 到某个时刻之后再出现 |
| `markSeen(id)` / `markAllSeen()` | 记「看过了」（`seenAt`），**不动 `state`**：还在等你的条目仍然算待处理 |
| `state().awaiting` | 还等着用户的**工作台条目**数（Host 算的，被 snooze 的不算；会话层面的「等你回答」没有接入本版本，所以不在这个数里） |

三条设计上不肯让步的地方：

1. **工作台不知道任何动作的含义**：它只把 `(条目 id, 动作 id)` 交回举起它的插件。所以加一种新动作不需要改工作台。
2. **动作失败时条目不消失**：否则界面会告诉用户「处理了」，而实际没有；失败原因显示在条目旁边。
3. **读过不是处理过**：`seenAt` 只让列表不再标未读，`state` 与 `awaiting` 一动不动。把打开过当成已处理，队列就会骗人。
4. **`awaiting` 由 Host 算，且只数工作台条目**：每个界面显示同一个数，也不会把 snooze 到明天的算成待处理。**不声称它是「工作台条目 + 会话待回答」的并集**——那是另一件事，没有接入就不假装有。

首页的第一块从「插件目录」换成了**注意力队列**（下面是 `state().running` 提供的「进行中的会话」）：工作台要回答的第一个问题是「现在需要我决定什么」，插件目录是手段不是目的。

### 6. 自动化日志：它做过的事

有些事不需要人决定，只是「我顺手做了」——归档一封推广、标记一条通知。这类事**不该进队列**（一天二十封就是二十条打扰），所以走另一条通道：

```ts
ctx.workbench?.log({
  source: 'mail',
  title: '按「推广与电子报」处理了：限时优惠',
  detail: '已标记为已读；已移动到「推广」',
  ok: true,
})
```

- 只进首页的**自动化日志**（默认折叠在队列下面，最近 5 条），封顶 100 条，不打角标、不计入 `awaiting`、不投递任何渠道。
- `ok: false` 表示「试过但失败了」，日志里标成警告色——日志不能读起来像成功。
- 它不是审计台账：完整历史留在做事的那个插件里（例如邮件插件自己的命中记录）。

### 7. agent 可调用的工具

除了插件之间调的 `ctx.workbench`，Host 半边还给**会话里的 agent** 注册了五个常驻工具（走 `ctx.tools`，同样按可选依赖处理）：

| 工具 | 用途 | 关键约束 |
|---|---|---|
| `workbench_notify` | 让 agent 主动推一条通知（桌面通知 + 通知中心 + 提示音） | 不阻塞、不等人回答；需要人做决定时仍然要在对话里问 |
| `open_session` | 在一个已存在的工作目录里开会话，把 `prompt` 作为第一条消息投递进去 | `cwd` 必须是**已存在**的绝对路径；本工具不建目录；会话归该目录的工作区（已有就复用，没有按目录建）；**只服务交互场景**（人要开一个会话），不制造看板任务；会话**默认留在侧边栏**（这是用户要的会话），要藏起来就开 `hideAgentSessions` |
| `session_list` | 列出正在跑与最近动过的会话（`match` 按标题/目录模糊过滤，`withinMinutes` 默认 1440） | 只读；运行中的排前面，同 id 只出现一次 |
| `session_interject` | 往一个正在跑的会话里插一句话（默认 `steer` 改方向，也可 `followup` 排队） | 不能给自己插话；会话已经不在了会报错，不会静默失败 |
| `session_relay` | 把某个会话的**最后一条回复**转述给另一个会话（可加前缀、可截断） | 源会话还没有回复时明确失败（transient），不转一段空的过去 |

第六个工具 `task_milestone` **只装在 `workbench-task` 这个 agent preset 里**，不进全局工具表：任务流用 `session` 动作建会话时默认带这个 preset，会话每轮结束调它报一句进度/完成，任务链那一格才往下走。用户自己的对话看不见它——「按需注册」在 DSH 里就是 preset 的作用域，不需要按会话逐个挂载。宿主没装载那条 preset 声明时，建会话会退回默认组合重试（少这一个工具，派单照常跑）。
`open_session` 解决的是「活要落在某个具体仓库里干」：会话的工作目录在创建那一刻就定了，所以想在读完工单 / 读完邮件之后再决定去哪个仓库，只能让当前会话用这个工具开下一跳。顺序与邮件插件的会话动作一致——先通过工作台的会话端口 `createSession({cwd, agentPreset?})` 建出会话，再 `rename` 起名，最后 `followup` 投递第一条消息。这个端口在本机由 `sessionController` 实现（2026-10-30 实测：`create` / `resolveAgent` / `rename` / `followup` 在 Host 侧可用；`agents.createSession` 不存在）；宿主没有该服务时工具报「这个部署没有提供建会话的能力」，不会建出半成品会话。

会话归它自己的目录：端口先按 `cwd` 找已有工作区，没有就按这个目录建一个，然后用 `workspaceId` 建会话——平台建完即登记，归属失败会直接让这次调用失败，不会留下「建好了却不在任何工作区」的会话。`.agents/worktrees/<单号>` 里的会话按它自己的目录分组；工作台自己的专属工作区只接派单、邮件路由这类工作台分配的活。缺 `workspaceRegistry` 的宿主照样能建会话，只是不归组。

隐藏的默认值按入口分：agent 用这个工具替人开的会话**默认留在侧边栏**（那是用户自己要的，执行体页照样记账）；派单、邮件路由那种工作台自己分配的会话默认藏起来。两个开关见配置表的 `hideAgentSessions` 与 `hideWorkbenchSessions`。

**会话归它派生自的那条任务，不自己开一条。** 调用它的会话如果挂在某条任务链上，工具只在那条链上补一格 `session` 节点（会话 id、标题、工作目录），没有归属任务就什么都不挂——以前它会给每次派单发一条 `workbench.tool.invoked`、看板上凭空多出一张卡，那条路已经删了。事件流要开会话，用连接器的 `session` 动作（它还能挂起等会话跑完），不要靠工具。

这三个会话工具解决的是同一个问题：**同一件事不要开两条链**。派单最贵的错不是漏派，而是同一张工单被两个人各派一次——两条会话在同一个仓库里互相踩，比没派还麻烦。所以派单会话有义务先 `session_list` 查一眼：已经有人在做的，用 `session_interject` 把新信息插进去就够了；只是相关的，用 `session_relay` 把它的结论取来当背景。什么时候该插话、什么时候该新开，由会话里的 agent 按提示词判断（见 `packages/mail/defaults/basic.yml` 与工单工作流里的 `instructions`），不是硬编码的控制流。

`session.wait` **没有**做成工具：工具是同步的请求-响应，而「等某个会话干完」是任务链的挂起语义，走连接器的 `session` 动作（它能把任务挂起再被探针唤醒），塞进工具只会卡住调用方的这一轮。

缺 `tools` 时不注册（只记一行日志）；缺会话端口（`sessionController`，旧版宿主）时 `open_session` / `session_interject` / `session_relay` 报一句能读的原因。

### 8. 内置 DSH 动作连接器与能力总览

工作台不只提供引擎，**DSH 宿主的动作由本包自己提供**（`src/abilities/`，随包一起装进来，不用另装一个插件）。它走的是与第三方连接器**完全相同**的注册通路（`ctx.workbench.tasks.register`），区别只在「谁写在同一棵树里」：

- 连接器 id `dsh`：`session`（建会话 / 投递 / 等它干完）、`notify`、`script`、`mcp`、`http`、`llm`，外加三个别处没有的动作——`session.interject`（往正在跑的会话里插一句话）、`session.relay`（会话之间转述）、`session.wait`（挂起等某个会话结束）。
- 等待探针：`session:` 令牌的等待**不只**对这个连接器触发的任务生效。邮件规则里 `session` 之后的等待，即使任务不是 dsh 触发的，也能被它唤醒。
- **能力总览**（只读）：这个部署现有哪些工具、哪些宿主服务、以及 DSH 连接器提供的**全部动作 kind**（`session` / `followup` / `notify` / `script` / `mcp` / `http` / `llm` 这七个旧 kind 与 `session.interject` / `session.relay` / `session.wait` 三条自造的一起列，参数取自动作自己的 `config`，标题取自它的 `label`）。每条标**来源**（工作台 / 遗留台账 / DSH 宿主 / 某个 MCP 服务器 / 其他插件）、一句**给人看的中文介绍**和参数，按分组折叠、可搜索；同一条能力的规则入口（`session.interject` 这类动作 kind）挂在工具那一行下面，不另画一行。数据来自 `GET /dsh-workbench/abilities/catalog`（只答同源请求）。**表的范围是部署级**：路由侧是不带 scope 的 `ctx.tools.definitions()`，按会话作用域或按权限条件注册的工具（`read` / `pwsh` / `subagent` 这类）拿不到，页面顶上那句话写明这条边界——宁可说清「不在表里」，也不让人以为「部署里没有」。

**来源与介绍从哪来**：工具注册表只给 name / description / parameters，说不清「谁带来的」，DSH 自带的工具也没有中文。所以本包维护一份归属清单 `src/abilities/inventory.ts`——它同时是**套件清单**（哪些插件随工作台成套安装）和**工具事实**（提供者、一句话介绍、孪生动作）。一处的数据三处用（页面的来源标签、孪生合并、`tests/abilities/inventory.spec.ts` 的守门），别再写第二张表。清单里没有、也不是 `mcp__<server>__<tool>` 形态的工具按「其他插件」标，不冒充宿主。

第三方 MCP 工具（`mcp__<server>__<tool>`）**不在清单里，也不翻译**：MCP 服务器是用户自己装的，写死一张中文表第二天就过期，所以页面上沿用服务器自带的描述、只取标题句或首句（≤120 字，过长按词边界截并标省略号），来源标服务器名。

动作记录里的 `plugin` 是 `workbench`：看板把「谁派的这一格」记成工作台自己，不是某个外部插件。

装配在 `src/index.ts` 的 `apply` 里：先取 `lookup = { get: name => ctx.get(name) }`，用它建 `createDshPorts(lookup, log)`（会话 / 投递 / 通知等宿主端口），再 `decision.register(createDshConnector(lookup, { log, ports }))` 与 `decision.registerProbe(customWaitProbe(ports))`，两者都套在 `ctx.effect` 里，工作台被禁用时一起撤掉。缺某个宿主服务（例如旧版没有 `sessionController`）不会阻止注册：那个动作在目录里标「本部署没有」，真调用时才报一句能读的原因。

### 9. 执行体台账：谁在替工作台干活

工作台派单（`open_session` 工具与会话动作）与调一次模型（`llm` 动作，或连接器里 `classify` 这种经工作台模型端口发起的调用），都会在**执行体**页留一行。一行不是「一个会话」——它有 `kind`：

| kind | 什么时候出现 | 有 `sessionId` 吗 |
|---|---|---|
| `session` | 工作台建的会话（`open_session` 工具、连接器的 `session` 动作） | 有 |
| `llm` | 一次模型调用：`llm` 动作，或连接器（邮件分类这类「只想问一句」的场景）经工作台模型端口发起的调用 | 没有 |

连接器自己不碰台账：它调模型时把归属（`taskId` / `flowId` / `nodeId` / `ruleId`）塞进 `prepareCall` 的第 4 个参数，由模型端口的包装层记账——**同一个调用不会被记两遍**，工作台自己的 `llm` 动作本来就走台账自记账，包装层见不到 meta 就原样透传。

没有「agent」这个类别：按预设跑起来的活本身就是一条会话，记在 `session` 行里；单独列一类会与它重复，而且从来没有过写入点。旧版本写下的 `agent` 行读盘时按 `session` 迁移，不丢。

每行带 `state`（`running` / `waiting` / `done` / `failed` / `stopped`，看的是「在思考 / 等输入 / 干完了 / 挂了 / 被停了」，不是进程在不在）、`origin`（`taskId` / `ruleId` / `flowId` / `nodeId`，即它是哪条规则、哪个任务、哪张图的哪个节点派出来的）与失败原因。

页面上是统计条 + 两个 `SegmentedControl`（类别 / 时间窗）+ **按归属分组的卡片网格**（未归属的归到「工作台直接发起」）+ 右侧固定详情：点开一张卡看归属、时间、会话、「打开会话 / 停止 / 隐藏 / 归档」。失败原因直接印在卡片上，不用点开才看得见。

**状态怎么落定**：`llm` 行等的是这次调用自己的回调——成功落 `done`，失败落 `failed`，十分钟还没回来落 `stopped`（没有回调会再来了）。`session` 行问的是宿主：插件每 15 秒对一次账，宿主报它正在跑就是 `running`，刚建出来还没动静是 `waiting`，超过一分钟没动静、宿主也不再报它活跃就落 `done`；会话从会话库里消失（被删）落 `stopped`。**这条判定依赖宿主 agent 服务会报活跃状态**：读的是 Agent 的 `status`（`idle` / `running`，转场时宿主发 `agent/status`），更早的部署只给 `isActive()`，这时回落到它。两者都没有才是「问不出来」——那不是「没在跑」，此时对账不动会话行（状态停在「进行中」），插件启动时会在日志里说一次。

台账落在 `$DSH_HOME/dsh-workbench/runs.json`（`0600`、临时文件 + `rename`），最多 500 行，超出按时间挤掉最旧的——**还在跑（`running` / `waiting`）的行不受这条限制**，先挤落定的行。读到旧格式（裸数组、没有 `version`）会被迁移函数接住，不改历史行的语义；文件读坏会改名成 `runs.json.bad-<时间>` 留档，再以空台账继续。

**隐藏集合单独存一份**（`$DSH_HOME/dsh-workbench/runs-hidden.json`）：藏了哪些会话、整块藏了哪个工作区，以这个文件为准，`runs.json` 行上的标记只是快照。理由很实际——行会被 500 条上限挤掉，但「藏起来」是用户此刻的选择，不能因为台账写满就失效。旧版只写行、没有这个文件时，启动会按行里的标记补一份；文件读坏同样改名留档并重建。

**隐藏**：默认只藏工作台自己分配的会话（派单、邮件路由），装了 [`@free-lzj/dsh-workspace-sidebar`](https://github.com/Free-LZJ/free-dsh-plugins/tree/main/packages/workspace-sidebar) 时它们从侧边栏消失、只出现在执行体页；agent 用 `open_session` 替人开的会话默认不藏，因为它就是用户要的那个会话。两个开关分别是 `hideWorkbenchSessions`（默认 `true`）与 `hideAgentSessions`（默认 `false`）；没装那个包时侧边栏是官方渲染，这两行无效、会话照旧出现。隐藏是**视图过滤**，不是归档：会话照常跑，也照常能在这里点开。

## 安装

```sh
# Web
dsh plugin --profile web add @free-lzj/dsh-workbench

# 桌面端
dsh plugin --profile desktop add @free-lzj/dsh-workbench
```

> 看板的内容来自**连接器**。工作台只提供引擎（`ctx.workbench.tasks`），并**内置**一台 DSH 宿主动作连接器（id `dsh`，见上一节）；邮件事件与邮件域动作由 `@free-lzj/dsh-mail` 提供（另装）。一台连接器都没有时连接器页会说「还没有连接器接入规则」——这是正常状态，不是装坏了。

本包自带 `dsh.bundle`，`dsh plugin add` 已经插入 `workbench` 这一行，所以 profile 补丁里**不用也不要**再手写同 id 的 `- insert:`（同一个 id 两行 → 插件市场预检报 `duplicate loader entry id` 并回滚安装）；要覆盖配置就写一行同 id 的 override（`- id: workbench` + `config:`，**不带** `insert`）。

<details>
<summary>从本仓库安装（改本包时才需要）</summary>

```sh
pnpm install
pnpm --filter @free-lzj/dsh-workbench run build

dsh plugin --profile desktop add "<本仓库绝对路径>/packages/workbench"
```

</details>

装完**重启一次 dsh**（Host 半边是启动时加载的 JS）。改浏览器半边刷新页面即可。

## 从 `dsh-console` 升级（0.4.0）

0.3.x 及更早这个包叫 `@free-lzj/dsh-console`；0.4.0 起包名、Loader 行 id、宿主服务名、路由与 agent 工具名全部换成 `workbench`。**这是破坏性变更**，profile 里的旧行必须换掉：

```sh
# 先移除旧的 @free-lzj/dsh-console 行（CLI 没有 remove 子命令时手改 profile 补丁），再装新包
dsh plugin --profile web add @free-lzj/dsh-workbench
```

新旧两行同时存在会加载两个工作台（`console` 与 `workbench` 两个 Loader id），它们抢同一块面板与同一组路由，界面会重复或报错。

盘上的状态会自动搬，不用手工拷：

- 首次启动把 `$DSH_HOME/dsh-console/` **复制**到 `$DSH_HOME/dsh-workbench/`（偏好、通知与日志记录、执行体台账、规则文件都在里面）。旧目录**不删**，目标已有的同名文件**不覆盖**，搬了什么、跳过了什么都写进 `$DSH_HOME/dsh-workbench/.migrated-from-console.json`——之后启动看到这个标记就不再搬。确认新目录正常后可以自行删掉旧的。
- 规则文件里的事件名跟着改：`events/*.yml` 的 `trigger: console:tool` 改成 `trigger: workbench:tool`（只动 `trigger` 这一行；缩进、引号、行尾注释与条件行里的字符串都不动）。不改的话升级后每条事件都会落成「没有接…的事件流」，看板上不再出现新卡片。
- `tasks.json` 里旧任务的身份串（`triggerId`、`key`、`eventKey`、事件的 `source` 与 `dedupeKey`）在加载时改写成 `workbench` 前缀，改写前把原文件备份成 `tasks.json.pre-v2.json`（只备份一次，之后的迁移不会覆盖它）。

另外这些对外的名字也变了，自定义脚本或自己写的面板直连时注意：路由 `/dsh-console/*` → `/dsh-workbench/*`、写操作头 `x-dsh-console` → `x-dsh-workbench`、agent 工具 `console_notify` → `workbench_notify`。面板契约现在由独立的 `@free-lzj/dsh-workbench-contract` 提供，工作台不再导出契约子路径。装了 `@free-lzj/dsh-mail` 或 `@free-lzj/dsh-workspace-sidebar` 的，这两个包也要升级到兼容版本。

## 配置

| 字段 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `channels` | `('desktop' \| 'inapp' \| 'sound')[]` | 全部三个 | 通知走哪些渠道。设置 → 通用 → **通知** 里多选；选中的结果记在偏好里，这一行只是**新装的默认值** |
| `layout` | `'grid' \| 'list' \| 'compact'` | `grid` | 首页布局。首页右上角切换；同上，这一行是默认值 |
| `hideWorkbenchSessions` | `boolean` | `true` | **派单、邮件路由**这类工作台自己分配的会话是否从侧边栏隐藏（需要装 `@free-lzj/dsh-workspace-sidebar`；没装时这一行无效，侧边栏仍是官方渲染） |
| `hideAgentSessions` | `boolean` | `false` | agent 用 `open_session` 替人开的会话是否从侧边栏隐藏。默认不藏：那是用户要的会话，藏在执行体页反而难找 |
| `runsWorkspace` | `string` | `<DSH_HOME>/workbench` | 工作台**自己分配**的会话（派单、邮件路由等）归属的专属工作区；会话也在这个目录里跑。agent 用 `open_session` 指定了目录的会话归那个目录的工作区，不落这里；留空即用默认目录 |

看板**没有**连接器、分类器、执行器之类的配置：它们归连接器自己（`ctx.workbench.tasks`），工作台不用一行 YAML 去开关别人包里的实现。看板上有哪些连接器、能用哪些动作，取决于装了什么：`dsh` 是**内置**的，邮件域动作来自 `@free-lzj/dsh-mail`（另装），第三方包还能再注册自己的。

页面的置顶、「上次停在哪一页」、以及**布局与通知渠道的选择**（`$DSH_HOME/dsh-workbench/prefs.json`）不在这一行里：它们是**用户点击产生**的状态，不是配置。上面的 `layout` / `channels` 只是没有点击时的默认值——手改这一行会作废之前的选择；想回到默认值，删掉 `prefs.json` 里对应的 `layout` / `channels` 即可。

## 工作台里的界面

界面跑在 DSH 的页面里，所以完全用 DSH 的设计系统（`ui-primitives` 控件 + `--dsw-*` token），不另起一套；约束见 [`rules/plugin-ui.md`](https://github.com/Free-LZJ/free-dsh-plugins/blob/main/rules/plugin-ui.md)。

- **页头 + 视图导航**：页头左侧页面标题 16/24、字重 500，右侧是通知按钮；导航条 1:1 复刻对话页页签——`gap: 36px`、13/16 字重 500、tertiary，选中项用 `--dsw-alias-state-business-primary` + 2px 底条，底部一条 0.5px 发丝线（`--dsw-alias-border-l3`）。导航是 `Button` + `aria-current="page"`，不声明 `role="tablist"`（那是 `ui-primitives` 的语义）。页头、导航与内容区共用同一层 `bg-layer-1`，整页读起来是一张纸，不是「页头透壁纸、内容区实底」的色带。
- **看板**：状态条与三列卡片，卡片用 DSH 的设置卡片材质（R20 + `--dsw-alias-settings-card-fill` / `--dsw-alias-settings-card-stroke`）；状态永远带文字，不只靠色点。三列等高于看板可用高度，卡片多了各自滚动；<1080px 时降为单列。
- **应用**：已接入的插件卡片。标题 14/20 字重 500、说明 12/18 tertiary；卡片末尾的「⋯」`Menu` 里是**置顶 / 取消置顶**。搜索与三种布局的 `SegmentedControl` 收在这一视图里，不再占页头。
- **执行体**：左栏是统计条 + 筛选 + 卡片网格（`auto-fill` 的 230px 列，不是一排列表），右栏是固定详情。卡片用与看板同一套设置卡片材质；类别、状态都带文字（色点只是辅证）；<1080px 时详情掉到卡片下面、统计变两列。
- **通知中心**：角标数的是**还需要你决定的**条目（与状态条同一个数）；面板里按「月 / 周 / 日」三级分节、逐级展开，默认只展开最新的一月一周一日，未读的条目带一个圆点，底部可以「全部标为已读」或清空。**列表只给一行摘要**——点开是详情弹层：发生了什么、什么时候、正文与 `detail` 全文，然后才是「能做什么」（跳来源 / 条目的动作 / 标为已读 / 忽略）。打开详情即记已读。
- **设置 → 通用 → 通知**：渠道从多选下拉里选（`Menu` 的 `selectedIds`）。设置行用 DSH 的设置行几何——标题 14/22、说明 12/18 tertiary、`padding: 16px 0`、`border-bottom: 0.5px solid var(--dsw-alias-border-l2)`。
- **宽度**：内容区最大 1440px 并居中，2560px 的窗口不会被拉成一条横贯全屏的表格；<720px 时页头与内容留白收窄。空态只有一种排版（一个共用的 `dshc-empty`）。

## 谁的数据在哪一半

列表不是 Host 下发的：面板的标题、说明、顺序、图标都由**接入插件自己的浏览器半边**声明，只有那一侧能渲染它们；Host 只保存置顶 id 列表和通知、渠道、布局。浏览器把两边拼成卡片，所以「工作台显示哪些插件」这件事没有第二份真相。

## 给插件作者：三个扩展点

| 想做的事 | 用什么 |
|---|---|
| 把面板接进工作台 | 浏览器半边 import `@free-lzj/dsh-workbench-contract` 的 `useWorkbenchPanel` |
| 发一条通知 | Host 半边 `ctx.workbench.notify({...})`（可选依赖，用 `?.`） |
| 加一个通知渠道 | 在本包里 `ctx.workbench.channels.register({ id, plan, deliver })`，再在设置行加一个名字 |
| 把自己的触发器、条件与动作交给事件流引擎 | Host 半边 `ctx.workbench.tasks.register(connector)`（见 `@free-lzj/dsh-decision` 的 `TaskConnector`） |

前两个是给外部插件的稳定接口；后两个目前是包内扩展点（渠道实现在 `src/builtin-channels.ts`，注册在 `src/index.ts`；事件流引擎的装配在 `src/rules/index.ts`）。加渠道**不需要**改通知派发逻辑——派发只认识接口；加连接器也不需要改事件流引擎——引擎不认识任何一种实现。

## 数据边界

- **路由**：`/dsh-workbench/state`（读快照）、`/dsh-workbench/events`（SSE：状态与通知）、`/dsh-workbench/config`（写配置）、`/dsh-workbench/activate`（把 DSH 窗口带到前台，见下）。执行体另有两条：`/dsh-workbench/runs`（GET/HEAD，读台账与隐藏集合）与 `/dsh-workbench/run`（POST：`stop` / `hide` / `show` / `archive`）。读路由只回答同源请求；写路由额外要求 `x-dsh-workbench: 1` 与 JSON content-type——跨站表单发不出这个自定义头。看板另有三条：`/dsh-workbench/workbench/state`（读看板）、`/dsh-workbench/workbench/ingest`（投递事件）、`/dsh-workbench/workbench/action`（派单 / 移卡 / 插话 / 暂停 / 继续 / 结束），同一套守卫；其中 ingest 目前只接受同源请求，外部 webhook 接入要先补签名校验。事件流引擎另有七条（路由名沿用 `rules`，改的是文件不是路径）：`/dsh-workbench/rules/state`、`/rules/runs`、`/rules/enable`、`/rules/condition`、`/rules/priority`、`/rules/undo`、`/rules/test`，同一套守卫。
- **状态**：`$DSH_HOME/dsh-workbench/prefs.json`（置顶 id 列表 + 当前视图 + 布局 + 通知渠道），权限 `0600`，写盘走临时文件 + `rename`；偏好修改由 Host 串行事务管理，写盘成功后才更新内存。注意力队列与自动化日志在 `records.json`（一次落一份快照）；执行体台账与隐藏集合在 `runs.json`（最多 500 行，旧格式由迁移函数接住）。
- **事件流状态**：`$DSH_HOME/dsh-workbench/rules/` 下的 `events/*.yml`（事件流：触发器 + 判定图）、`workflows/*.yml`（子工作流）、`flows/*.yml`（单图）。任务在 `tasks.db`，不可用时回退 `tasks.json`；延迟动作在 `deferred.json`。图解析失败时**保留上一份可用的图**并报错，目录被监听，改完下一件事就用新图。旧 `rules.yml` 只在启动迁移阶段处理：先备份为 `rules.yml.bak-before-v2-*`，再写 v2 flow，最后落 `rules-migrated.json` 幂等标记；日常读路径不再长期双读旧形状。
- **通知**：条目与自动化日志落在 `records.json`（最多 50 条条目、100 条日志，旧的被挤出），重启后原样读回（含 `seenAt`）；不对外发送。
- **点通知回前台**：桌面通知被点中时，页面先记已读，再 POST `/dsh-workbench/activate` 请 Host 把窗口带到前台，然后按 `sessionId` → `task` → `link` → 通知中心的顺序落到来源。Host 侧不 import Electron：Windows 上先用 `reg query` 确认 `dsh://` 协议已注册，再 `cmd /c start dsh://open`，交给桌面客户端的单实例逻辑聚焦窗口；子进程的环境变量里会摘掉 `ELECTRON_RUN_AS_NODE`（宿主自己带着它以 node 模式运行，不摘的话协议处理器也会跑成 node、什么都不做，这条是实测出来的）；协议没注册就**什么都不做**（否则系统会弹「找不到应用」），非 Windows 或非桌面客户端直接回答「这里没有窗口可唤」，页面照旧 `window.focus()` 降级。
- **任务审计**：`Task` 与 `TaskNode` 记录保留每步动作、节点、结果、失败和来源；看板与执行体都从这份记录投影，不另写一套卡片真相。

## 已知限制

- **事件流视图不再依赖某个连接器，但它需要连接器才有内容**：图、任务记录与撤销归工作台自己的 `TaskEngine`（`@free-lzj/dsh-decision`），页面读 `/dsh-workbench/rules/*`。没有连接器注册时这页说「还没有连接器」，不画空列表——「没有事件流」与「没有连接器」是两件事；「引擎没响应」又是第三件，文案分开。今天工作台内置 `dsh` 连接器（DSH 宿主动作 + 等待探针，见「内置 DSH 动作连接器与能力总览」），`@free-lzj/dsh-mail` 另装时再注册邮件自己的条件与动作；它把自己的连接器注册进这个引擎，并优先使用工作台的实例（没装工作台时自己建同一个类、写同一个目录），所以图永远只有一个读/写者。
- **规则视图只读回来了最近 20 条命中**：引擎最多给 100 条，页面画 20 条再报一句「共 N 条」；再往前翻要等搜索/分页，v0 不做。
- **执行体的「隐藏」只对装了 `@free-lzj/dsh-workspace-sidebar` 的部署生效**：侧边栏是官方 `sidebar.workspaces` 渲染的，工作台只能往台账里写标记；没有那个包接管这一块时，官方的渲染不会读我们的标记。**没装不是坏了**——执行体页照常列出这些行，只是侧边栏里也看得见。`llm` 行没有 `sessionId`（一次调用不是会话），所以它没有「打开会话」按钮，只有停止与隐藏。点「放回侧边栏」会把这一行和它代表的会话一起放回；整块隐藏的工作区只有当没有任何一行还钉着它时才跟着放出。
- **`dsh` 执行器要显式打开**：`workbenchWorkspace` 填一个目录、且宿主的 `sessionController` 可用，`dsh` 才注册成真实会话（派单就跑一轮真实对话）。留空则该 id **根本不存在**，路由表指着它只会得到「执行器未注册」的 hold，而不是一个假装在跑的壳。真实会话**不支持暂停**（一轮对话没法暂停），`end` 会停掉这一轮，`interrupt` 会把话投进会话。没有第二种 `dsh` 实现：派给 DSH 就是把卡变成一条真实会话。
- **`codex` 仍是模拟执行器**：只跑固定脚本、不调模型、不改代码；接真实 agent 是以后实现同一执行器接口的事，不是改看板。
- **读盘完成会推进一次 revision 并推送**：重启后页面若在读盘完成前问过一次（拿到 revision 0 的空板），之后带 `since=0` 的轮询本会被判成「没变」，看板就一直空着——卡片其实在磁盘上。现在 `load()` 结束时 bump 一次，`ingest` 也先等 `ready`，重启后第一张卡不会和恢复中的卡片交错。
- **看板不自动回写**：完工的卡只标「待回写」，钉钉 / Jira / 邮箱的出站动作都没有接；确认后回写的流程等用户定。
- **判据的文字归页面**：卡片上的「判断依据」在 Host 那边是**代码 + 参数**（`classify-none`、`route-matched{route}`…），文字由工作台按 locales 渲染。英文界面下不会再冒出中文句子；页面不认识的代码退化成卡片上存的原文，再退化成一句通用说明——**任何情况下都不会把代码显示给人**。旧卡片存的是整句，读盘时归一化成 `legacy` 行原样保留，不做一次性迁移脚本。路由与分类各记了一遍的同一条判据只显示一次（按 `code` + 参数去重，不按渲染后的文字——文字可翻译）。
- **「待处理」只数工作台条目**：状态条的数字是工作台条目数——同一条会话举了多条通知时按会话去重；没有会话的纯提醒各自算一件。会话层面的「等你回答」没有接入本版本（宿主没有可用的会话交互状态来源），所以这个数**不是**它与条目的并集，界面与文档都按「只统计条目」说。以前写成并集，是留了一个兑现不了的承诺。
- **分支条件值可以点开改**：列表型条件（`any`）在事件流页上是可点的值，点开是逗号分隔的输入框，回车/失焦保存、Esc 取消；异构条件（`regex` / `attachment` / `classifier`）仍是只读，因为它们的值和别的字段绑在一起，硬做输入框只会写坏 `events/*.yml`。已真机确认交互（点开 → 输入框带出当前值 → Esc 不写盘）；**保存**这一步没有在你的实例上跑，那会改你真实的事件流文件——写入路径由内核与路由的测试覆盖。
- **「待回写」有出口**：跑完的卡片带着 `awaitingConfirmation`，详情里给一个「已回写」按钮把它清掉。出站系统还没接，所以这是**人的声明**而不是自动判断——也正因为如此，它必须是一次点击，而不是定时器；它在详情里是次要按钮，不是主操作。
- **LLM 分类器已真机验证**（`--patch` overlay、`workbenchClassifier: llm`、`workbenchModel: deepseek-account/deepseek-chat`）：投一条「导出报表偶发超时」，卡片判据是 `classify-llm`（`model: deepseek-chat`）加一句人话解释，`kind=bug`、`confidence=0.9`、`priority=high`——同一段文字在规则分类器下只是「命中 bug 关键词 1 个」。
- **LLM 分类器（`workbenchClassifier: 'llm'` + `workbenchModel: 'provider/model'`）**：同一个 `Classifier` 契约的模型实现。调用形状取自宿主自己的 `dsh-session-title-llm`（`llm.prepareCall` → `stream` 的 `text-delta`），不需要 agent、不需要会话。两条硬规则：**绝不抛错**（调用失败、答案读不懂、没配模型都回退到规则分类，并把原因写进卡片判据）、**绝不臆造分类**（答案里的 kind/priority 必须落在看板自己的词表里，否则整条作废）。
- **连接器页多了一块「执行器」**：列出这个部署**真正注册了**哪些执行器（`已注册`）。路由表指着一个不在名单里的 id 是配置问题，用户得看得见——这也正是文档说的「没有接口就不给假按钮」。
- **待处理页的「进行中的会话」从宿主 `agents` 注册表读**（`agents.list()` + `status === 'running'`，旧部署回落 `isActive()`）；会话**创建**走 `sessionController`（2026-10-30 实测它在 Host 侧可用，`agents.createSession` 不存在）。标题取会话自己的标题投影（`sessions` + `sessionTitle`），取不到时退到首条用户消息摘要；两者都没有时显示「未命名会话 · 短 id」，不印裸 UUID。列表里的「进入会话」走可选依赖 `uiWorkspace.openSession`：没有这个服务的部署只是少一个按钮。
- **执行器名单进状态**：`/workbench/state` 现在带 `executors`（`{id,label}[]`），页面因此能区分「还没接」和「接了但坏了」——路由表指着一个不存在的执行器是配置问题，不是点坏了。
- **重启不留僵尸卡**：落盘时正处在「进行中」的卡片，读回来会回到待处理（会话还在就标「已暂停」，否则 idle）——重启后没有任何运行还活着，说它在跑是假话。那种暂停的会话也**恢复不了**（handle 随进程消失），所以派单会收尾旧会话、开一条新的，而不是把按钮做成假动作。
- **轮询是增量的，有会话在跑时也是**：页面每两秒带 `?since=<revision>&logsSince=<最新一条日志的时间>` 读一次看板。结构没变、只是会话在打日志时，Host 只回上一次之后的新日志行（`{ revision, logs }`），不重发整份文档；两者都没变才回 `{ unchanged: true }`，且不触发重绘。标签页在后台时不轮询，切回来读一次。
- **写盘是合并的**：一次运行每走一步就写一行日志，而以前每行都会把整份文档序列化 + rename。现在同一时刻只有一个写在飞，期间的改动只标脏，写完之后再补一次——一串日志的成本从「N 次整份写」降到「一次 + 一次补写」，落盘结果仍是最新那份。
- **一次投递只建一张卡**：去重键在分类**之前**就占位，所以同一个事件并发投递两次也只会得到一张卡（第二次回答 `duplicate: true`）。
- **链路靠 `rootId` 串，存量靠推断**：`/workbench/ingest` 与 `ctx.workbench.ingestWorkbenchEvent` 都可以带 `rootId`；工具 `open_session` 按调用它的会话自动归链（不要求模型多传参数），通知按 `sessionId` 自动归链，**邮件规则建的会话卡按 `source.uid` 归到那封邮件的卡上**（连接器把邮件 id 写进 `externalId` 就行，不用额外传根）。**存量卡**（升级前写下的、没有根的）在启动时按标题与时间推断一次：共享两个标题 token 或一个带数字的长标识符（`PROJ-229676`）、相差 2 小时内、一条链最多 8 张——三条都满足才并。并出来的链带 `chainInferred`，详情里明说「这是推断的，可能合错」并给每步「拆开」；拆开记 `chainDetached`，下次启动不会把它推回去。**新数据仍然只认 `rootId`**：没带根的派生卡自成一条链，推断只补历史，不会在运行期反复改判。
- **派单不会丢会话**：卡片还挂着活的会话时，派单复用它（暂停的直接恢复、已结束的先收尾再开新的），不会覆盖 `sessionId` 留下一条没人管的会话。
- **看板没有审 diff**：用户明确暂缓，v0 的「已处理」只表示 run 跑完了，不表示 diff 被审过。
- **钉钉与 Jira 是占位**：看板里列得出、配得上，但不发真实请求；它们的事件目前只能经 ingest 路由以对应来源投递演示。
- **接管只到侧边栏那一格**：侧边栏面板列表是平台的一个列表槽，没有按 id 过滤的入口。所以接入工作台的插件交出的只是**侧边栏那一格**；它在 `main` 上的面板仍然存在（正是工作台打开它的方式）。别的插件若在别处放了自己的入口，工作台管不到。
- **列表里只有接入过的插件**：这是刻意的——工作台不枚举 profile，也就不会列出、更不会「内嵌」没接入的插件。它们照旧从自己的侧边栏入口进入。
- **snooze 是延迟，不是忽略**：到点后条目自己回到「待处理」并重新计数；队列里不会把 `seen` 渲染成「已忽略」。实现是 Host 的一个定时器（`state()` 读取时也兜底扫一次），所以不会出现「到点了但界面不动」。
- **条目有上限，没有归档**：`records.json` 只留最近 50 条条目与 100 条日志，再往前的被挤出；清空队列会落盘，清掉的不再回来。
- **桌面通知需要授权**：浏览器拒绝后 `desktop` 渠道投递失败（仅影响它自己），设置行会说明原因。授权只能由用户在浏览器里给。
- **「带窗口到前台」只在 Windows 桌面客户端成立**：Web 里打开时浏览器不允许页面把别的窗口抬到前面，Host 会回答 `unsupported-platform` / `not-desktop`，页面只做到 `window.focus()`；Windows 上还要求 `dsh://` 协议已注册（桌面客户端启动时会注册）。
- **`plan()` 需要页面在场**：`desktop` / `inapp` / `sound` 都要求至少一个工作台页面在流式接收事件；没有页面时投递为空（通知仍进内存）。这是「页面才能弹通知」的物理限制，不是遗漏。
- **契约是内联的**：改契约（`packages/workbench-contract/src/index.ts`）之后，消费方要**重新构建**才拿到新版；契约的产物形状有测试兜底，但版本对齐靠各自发版。

## 浏览器产物与生命周期

- `lib/client.js` 是 Workbench 的轻入口，必须自包含；不要把 React Flow、`html-to-image` 等重依赖重新塞进入口。
- 看板和规则页由 `lib/client.flow-pages.js` 承载，切页时通过 `require.async('./client.flow-pages.js')` 加载。
- 同一面板 owner 重新加载时先释放旧 slot；旧 fiber 的晚卸载不能删除新注册。契约侧的 owner 逻辑在 [`workbench-contract`](../workbench-contract/src/index.ts)。
- 不要恢复 `@free-lzj/dsh-workbench/contract` 旧子路径或 `link:../workbench`；接入方应从独立契约包导入。

## 开发

```sh
pnpm --filter @free-lzj/dsh-workbench run typecheck
pnpm --filter @free-lzj/dsh-workbench run build

# 重新扫描 DSH 源码里的宿主服务，生成 src/abilities/catalog/services.generated.ts

# vitest 的 include 是仓库根相对路径，测试要从仓库根跑
pnpm exec vitest run packages/workbench
```

测试不连网、不弹真通知：渠道用注入的 `PageSurfaces` 假实现，页面事件流用真的 SSE 编解码但由测试驱动 `EventSource`，契约的两种模式跑在真的 cordis Context + 真的插槽注册表上（注册表取自渲染器浏览器半边，不是替身）。

## License

[MIT](LICENSE)
