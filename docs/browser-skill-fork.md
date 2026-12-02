# BrowserSkill fork

本仓库 `vendor/browser-skill` 是 [Tencent/BrowserSkill](https://github.com/Tencent/BrowserSkill)
在 `dsh-plugin-v0.6.0`（提交 `84e3a24`，protocol **2.0**）上的 fork。它服务于
[`packages/browser-use`](../packages/browser-use/README.md)。扩展版本沿用上游的
`0.6.0`（Host 靠 manifest 版本判断要不要刷新已解压的副本）。

**这一段是本轮（2026-12-01）完成的迁移**：此前 fork 锁在 `dsh-plugin-v0.5.0`
（protocol 1.9），与 0.6.0 的 `bsk` 协议互斥，daemon 每秒踢一次扩展。现在基座换成
0.6.0，fork 的自有语义在其上重做一遍。

## 为什么改

上游的模型是「一个会话一个 Agent Window」：`bsk session start` 新建窗口（默认最小化），
真正要页面时在**那个窗口**里建标签页，`tab borrow` 用 `chrome.tabs.move` 把用户标签页
搬进去。对「操作你已经开着的浏览器」这个用途，用户看到的是两个症状：

1. `@` 一下多一个窗口、任务栏多一个空壳；
2. 页面从自己窗口里消失，跑到另一个窗口去；新建会话还会先冒一个 `about:blank`。

fork 把会话和窗口解耦：**会话不再拥有窗口**，它锚定用户最近聚焦的那个普通窗口，需要页面时
就地建后台标签页。上游 0.6.0 仍然是 Agent Window 模型（`session-manager/manager.ts` 里
`agentWindow.create(...)` 还在），所以这套改动一行都不能少。

| 行为 | 上游 | 本 fork |
|---|---|---|
| `session start` | 新建 Agent Window，最小化，里面放 `about:blank` | 只登记会话，锚定用户最近的普通窗口；不建窗口、不建标签页、不改焦点 |
| 首个需要页面的动作（`navigate`） | 在 Agent Window 里导航 | 在用户窗口里建**后台**标签页，创建时就带上目标地址（不经过 `about:blank`） |
| `tab borrow` | `chrome.tabs.move` 搬进 Agent Window | 就地接管：页面留在原窗口、原位置，只把 `scope` 从 `user` 改成 `agent` |
| `tab return` | 搬回用户窗口原位置 | 只放开控制，页面本来就在原地 |
| `session stop` | 关闭 Agent Window（连着里面的页面） | 关掉自己建的**后台标签页**，用户窗口和用户标签页一动不动 |
| 借用确认弹窗 | 默认每次确认 | 默认关闭（页面不再被搬走，没有可确认的破坏）；需要确认的人可在扩展弹窗里打开 |
| 无痕 / remote 会话 | 建 Agent Window | 仍然建 Agent Window（无痕窗口不允许被就地接管） |

「用户窗口里没有受控页」时，读/写类工具会明确失败并说「先 navigate 或 borrow」，**绝不**把
动作落到用户随手开的页面上。

## 改了哪些文件

相对上游 `dsh-plugin-v0.6.0`，`apps/extension` 下 28 个文件有差异：13 个源码/配置、
15 个测试跟随语义改断言。上游有而 fork 缺失的行一共 15 行，全部落在 fork **有意替换**的
位置上（`failure()` 的签名、`isAgentControlledTab` 的判据、`start()` 的注释、
`tab.windowId !== ctx.agentWindowId` 之类的窗口门），不是误删。

| 文件 | 改动 |
|---|---|
| `apps/extension/src/session-manager/manager.ts` | `SessionContext.ownsWindow`；`start()` 锚定用户窗口（`findAnchorWindow`），只在无痕/remote/找不到窗口时才走 `startWithAgentWindow()`；`adoptUserWindow()` 只记账、绝不建/关窗口；`stop()` 只关 `ownsWindow` 的窗口，关窗失败照样抛出（保留会话，daemon 可重试）；`release()` 只在登记确实属于本会话时清 `windowIndex`；`isAgentControlledTab` 对残缺上下文返回 `false` 而不是崩 |
| `apps/extension/src/session-manager/agent-window.ts` | `AgentWindowApi.findAnchorWindow()`：取最近聚焦的普通窗口并校验 `incognito`，拿不到窗口列表时返回 `null`（退化成自建窗口）；`minimize()` |
| `apps/extension/src/session-manager/event-handler.ts` | 就地接管后，标签页在用户窗口内移动只解绑该页，不结束会话 |
| `apps/extension/src/session-manager/window-routing.ts` | 构造函数新增 `routeUnrelated`（默认 `true` 保住上游用例），background 接线传 `false`：就地接管模式下只登记标签页位置，不再把「无关标签页」搬回用户窗口（那条路径在没有别的普通窗口时会直接造一个新窗口） |
| `apps/extension/src/session-manager/task-popups.ts` | 认领点击派生的**跨窗口**弹窗（上游要求同窗口）：只要有输入派生证据（`sourceFrameId === 0` + 来源页受本会话控制 + 输入时间窗）就进 `observedTabs`。非破坏性——`stop` 只释放、不关窗 |
| `apps/extension/src/tools/shared.ts` | `ChromeTabsApi.create()`；`resolveVisibleTargetTab` 在「锚定用户窗口」时只回落到受控页、否则报 `not_found`；新增 `findControlledTaskTab` / `createControlledTaskTab`；`enforceAgentWindow` 的窗口门改成**控制权门**：本会话控制的标签页在哪个窗口都能写，未受控才拒（不能用 `ctx.remote` 当开关——本机就地接管会话的 `remote` 恒为 `false`） |
| `apps/extension/src/tools/navigation.ts` | 首个 `navigate` 发现没有任务页时自己建一个后台标签页，`waitForOpenedTaskTab` 只观察加载结果、不再发 `Page.navigate`（共享标签页不允许 agent 发起导航） |
| `apps/extension/src/tools/background-execution.ts` | 预解析阶段不为「首次导航」提前判死：`tool.navigate` 且未指定 `tab_id` 时放行，其余工具照旧报「没有受控页」 |
| `apps/extension/src/cooperation/controller.ts` | guarded_action 阶段同上放行（`session.ownsWindow === false` + `tool.navigate` + 无 `tab_id`/`bound`），并给这条放行补**会话级 prepare/dispatch 断言**（没有 tracked tab 可 prepare，否则会被共享标签页的 dispatch guard 当成「observation-only 读取」拒掉）；`LOAD_RECOVERY_METHODS` + `loadFailureRecoverable`/`recoverFailedLoad`：主文档加载失败的页仍可 `navigate`/`reload`/`tab_close` 脱困；`observeTab` 与窗口门只看控制权，被点击带到新窗口的页面也能观察 |
| `apps/extension/src/tools/tabs.ts` | `BORROW_IN_PLACE`；借用跳过 `tabs.move`；成功后在流程**最后**改锚定；`tab_return` 只放开控制；`authoriseAgentTab`（close/select）与 `tab_list` 的 `scope` 按控制权判定；`validateBorrowTarget` 允许借用「锚定窗口里还没受控的用户页」（半途接管可恢复），跨会话排他只对 `ownsWindow === true`（自建窗口）的会话生效——锚定同一用户窗口的两个会话之间不再互相判成「别人的 Agent Window」 |
| `apps/extension/src/lib/interaction-preferences.ts` | `confirmTabBorrow` 默认 `false`，只有显式 `true` 才确认 |
| `apps/extension/src/entrypoints/background.ts` | `AgentWindowRouting` 接线传 `routeUnrelated = false` |
| `apps/extension/wxt.config.ts` | manifest 描述改成 fork 语义（页面留在你自己的窗口里） |
| `apps/extension/src/**/__tests__/*`、`entrypoints/popup/App.test.tsx` | 跟随语义改断言（就地接管、默认不确认、跨窗口控制权） |

`apps/extension/src/lib/` 与 `packages/ui/src/lib/` 是上游的手写源码目录（不是构建产物），
根 `.gitignore` 的 `lib/` 规则会误挡，已经在 `.gitignore` 里用 `!` 开洞。

`crates/`（CLI、daemon、protocol）是上游原文：fork 只动扩展，因此不需要 Rust 工具链，
也不需要替换用户机器上的 `bsk.exe`。

目录识别与许可声明：`vendor/browser-skill/FORK.md` 是「这是 fork」的入口说明，
`vendor/browser-skill/README.md` / `README.zh-CN.md` 顶部有同样的提示（正文仍是上游原文）；
根 `NOTICE` 与 `packages/browser-use/THIRD-PARTY-NOTICES.md` 声明上游 MIT 与版权归属，
后者随 npm 包分发。

## 0.6.0 带来的语义变化（fork 必须适配的部分）

上游 0.5.0 → 0.6.0 是整棵扩展重写（`apps/extension` 368 文件 +52k/−17k 行）。对本 fork
真正有影响的是这几条：

| 变化 | fork 的适配点 |
|---|---|
| **协作控制权变成标签页级**：`session.ownsWindow`、`agentWindowId` 与「受控标签页」三者分开，跨窗口由控制权而非窗口归属判定 | `isAgentControlledTab`、`enforceAgentWindow`、`authoriseAgentTab`、`tab_list` 的 `scope` 全部改成控制权判据 |
| **共享标签页禁止 agent 发起导航**：`Page.navigate` 属于 effect，没有 `prepare` 的 guardedRunner 会被 `action-guard` 拒成 `Shared-tab observation cannot dispatch browser input` | 首个导航改由 `chrome.tabs.create({ url })` 打开页面，`handleNavigate` 只等加载结果；`controller.ts` 的放行分支补 prepare/dispatch 断言 |
| **`effect_state` 与 `FrameCollectionError`**：失败回执要说明「到底派发没有」（`none`/`unknown`） | 见下面「已知问题」里 `committed` 那条 |
| **严格目标策略**：写动作前要有当前 observation | 就地接管下 `sync --tab-id` 只对当前共享页有效，换页要重新 `sync`；这是 0.6.0 的行为 |

## 构建、随包分发与加载

扩展**随 npm 包分发**，不是用户自己去编译：

```sh
cd vendor/browser-skill
pnpm install --frozen-lockfile                     # 只有第一次需要

cd ../..                                           # 回到仓库根
pnpm --filter @free-lzj/dsh-browser-use build:extension
# 内部：pnpm --filter @browser-skill/extension build → 复制 dist/chrome-mv3 到
#       packages/browser-use/extension/（gitignore，prepublishOnly 每次发布会重做）
```

Host 启动时 `deployExtension()` 检查 `packages/browser-use/extension/`（发布后在包里叫
`extension/`）：目标目录缺失、或 `manifest.json` 版本不一致才整棵替换，版本相同则一个字节都不动
（`~/.bsk/extension-fork`，可用 `DSH_BROWSER_USE_EXTENSION_DIR` 覆盖）。目标目录里若是**别的扩展**，
一概不碰。

浏览器侧仍然要手动加载一次（浏览器不允许程序替你装解压扩展）：

1. `edge://extensions`（Chrome 用 `chrome://extensions`）→ 打开「开发人员模式」；
2. 「加载解压缩的扩展」→ 选 `~/.bsk/extension-fork`；
3. **移除或停用商店版 BrowserSkill**：两个同时启用会抢同一个连接；
4. 换新构建后在扩展列表点「重新加载」。

扩展必须和已安装的 `bsk` CLI 协议对齐：0.6.0 的 daemon 只认 protocol 2.0
（`MIN_COMPATIBLE_PROTOCOL = "2.0"`），1.9 的扩展会被踢掉（`daemon.log` 里是
`kicked: protocol major mismatch (peer=1.9, local=2.0)`）。现在两侧都是 2.0。

Host 侧有三层只读护栏，都在 `packages/browser-use/src/` 里，都不改任何配置：

1. **默认关掉 bsk 的自我升级、拉长 daemon 空闲窗口、让两半共用一个 scope**（`bsk-command.ts` 的
   `bskEnv()`）。插件拉起 `bsk mcp` 和 `bsk browsers --json` 时，若进程环境里没有
   `BSK_AUTO_UPDATE` 就补上 `off`，没有 `BSK_DAEMON_IDLE` 就补上 `12h`，没有 `BSK_SCOPE` 就补上
   `dsh-host-<Host pid>`；用户显式设过的值（含 `on`、`10m`、自己起的 scope 名）原样传下去，三个都
   设过时环境对象一个字节都不动。关自动更新是因为扩展是固定构建，不补这一刀，上游下一次升协议
   就会把整套浏览器工具换掉；拉空闲窗口是因为 daemon 默认 10 分钟无浏览器无会话就退场（源码
   `crates/bsk-cli/src/daemon/start.rs` 的空闲任务），关掉浏览器开个会回来工具就只能等冷启动，
   在 Windows 的 Job Object 不允许 breakaway 的宿主里冷启动会直接失败。
2. **两半共用一个 caller scope、一份会话**（`bsk-command.ts` 的 `bskScopeName()` /
   `bskScopeEnv()` + `index.ts` 给 MCP 客户端注入的 `env` + `mcp-tabs.ts` 的会话采纳）。
   插件有两个 `bsk mcp` 子进程：一个由 MCP 客户端拉起（模型手里的工具），一个由 `mcp-tabs` 拉起
   （`@` 菜单列标签页）。daemon 默认给每个 MCP 连接一个 `mcp:<pid>:<nonce>` 一次性 scope，于是两半
   被当成两个 agent，各自 `bsk_session start` 出一个会话——菜单那个还常驻不退；会话一多，扩展里
   按窗口归属判定的借用校验还会把「借用户窗口里的页」误判成抢别人的窗口。现在两边都带同一个
   `BSK_SCOPE`：模型那边由 MCP 客户端的 `env` 注入（只注入这一个键，不能把整个 `process.env` 传出去），
   菜单那边走 `bskEnv()`；菜单先 `bsk_ledger status`（只读，daemon 会把本 scope 绑定的会话 id 回给
   它）采纳已有会话，探不到才 `bsk_session start`，会话在两次菜单之间被停掉时按
   `has ended` / `no active session` / `session_stopped` 这类回执丢掉缓存重试一次。
3. **协议预检**（`version.ts`）。`FORK_PROTOCOL_MAJOR = 2`，**双向**判定：`bsk` 主版本与本世代
   不同就说明两侧互斥。启动时先读 `~/.bsk/daemon.json`（纯文件读，不起进程），运行中的 daemon
   跨世代就在 Host 日志里说明；工具失败时再补一层，读不到 daemon 才退回 `bsk --version`。
   命中时按方向给修法：旧世代（1.x）提示升级 `bsk`，新世代（3.x+）提示用 `DSH_BSK_PATH`
   指回 2.x 并关掉自动更新，同时说明这是「整套工具不可用」而不是页面操作失败。

## 验证过的行为

2026-12-01 在本机实测（`bsk` 0.6.0、daemon protocol 2.0、扩展构建 0.6.0）：

- **隔离实例**（`msedge --user-data-dir=...\.tmp\edge-verify-060 --load-extension=~/.bsk/extension-fork`）：
  `bsk doctor` 全绿 —— `ok daemon running`、`ok protocol compatible daemon protocol 2.0 (app 0.6.0)`、
  `ok extension connected 1 browser(s) connected`、`ok browser protocol compatible all 1 online browser(s) compatible`；
  `bsk browsers --json` 与 MCP 工具 `bsk_session({action:'browsers'})` 都返回
  `extension_version 0.6.0 / extension_protocol_version 2.0 / version_skew false`。
- **就地接管闭环**（同一实例，窗口 728035737）：
  1. `bsk session start --browser <实例>` → `agent_window_id` 就是用户已有窗口，**不建窗口**；
  2. `bsk open https://example.org/` → 用户窗口里多一个 `active=false`、`scope=agent` 的后台页，
     `url` 直接是目标地址 → 首个导航就地建页、没有 `about:blank`；
  3. `bsk tab borrow ... <tab>` → `original_window_id == agent_window_id`，页面 `window_id` 不变、
     `scope` 变 `agent` → 就地接管；`bsk tab return ... <tab>` → `returned_to_window_id` 仍是同一窗口、
     `returned_to_index` 是原位置，`scope` 回到 `user`；
  4. `bsk close` → agent 建的后台页被关掉，用户的标签页与窗口一个不少。
- **跨会话误判与两半共用会话**（同一构建，临时 profile 实例 98662097，`--load-extension` 指
  已部署的 `~/.bsk/extension-fork`）：起两个 `bsk mcp` 子进程，都带 `BSK_SCOPE=verify-scope-a`。
  子进程 A `bsk_session start` 得到会话 `mnbh`；用构建产物 `packages/browser-use/lib/index.js` 里的
  `BskMcpChannel`（`process.env.BSK_SCOPE` 同值）调 `listUserTabs`，`currentSession()` 返回的正是
  `mnbh`，`bsk_session list` 里也只有 `mnbh` 一个会话 —— 菜单半边不再另起常驻会话。再让另一个
  scope（`verify-scope-b`）开会话 `rriw`，此时 A 对用户窗口里的标签页 `bsk_tabs borrow` 仍然成功，
  回执 `{tab_id: 576946190, agent_window_id: 576946188, original_window_id: 576946188}` —— 就地接管，
  两个会话锚的是同一个窗口也不再被判成「别人的 Agent Window」（改之前这里会报
  `permission_denied / agent_window_scope`）。

### 验证时必须知道的坑

- **Edge 会缓存 unpacked 扩展的代码**。只重启浏览器进程（`--load-extension` 指同一目录）不会加载
  新文件，Service Worker 仍跑旧 bundle。必须 `chrome.runtime.reload()`：带
  `--remote-debugging-port=9333` 启动，连 CDP → `/json/list` 找 `type=service_worker` 的
  `background.js` → `Debugger.getScriptSource` 读 SW 真实源码（可以拿新构建里的字符串校验），
  再 `Runtime.evaluate` 执行 `chrome.runtime.reload()`，等 8 秒重新探。
- **新建的 profile 里 `--load-extension` 可能不生效**（只剩浏览器内置扩展）。验证用一个**已经加载过**
  该扩展的 profile，再 `runtime.reload()`；不要每次新建 profile。
- 本会话的宿主进程在不可 breakaway 的 Job Object 里，自启 daemon 会报
  `cannot start an independent Windows daemon ... os error 5`；验收时用后台常驻进程跑
  `bsk daemon start --foreground`（同一 `BSK_HOME`）。
- CLI 的位置参数：`bsk tab borrow --session <sid> <TAB_ID>`、`bsk tab return ...`、`bsk navigate ... <URL>`、
  `bsk session stop <SESSION>` 都是位置参数，写成 `--tab-id`/`--session` 会报 unexpected argument。
  `bsk tabs` 不存在，列标签页是 `bsk tab list`。
- `bsk sync --tab-id <非当前页>` 在 0.6.0 的协作模型下会报
  `permission_denied / reason: cooperation_sync_required`：那是「共享页控制权已变」，不是 fork 缺陷。

## 已知问题

- **`effect_state: committed` 回执没有回补**。fork 0.5.7 曾比对动作前后的主文档引用，把「原生输入
  确实派发过且主文档换掉了」判成 `effect_state: committed`（文案
  `The action committed a navigation; synchronize to continue on the new page`）。0.6.0 把这条路径
  整体重写成 `undispatched()` / `maybeRestoreObservation()` / `FrameCollectionError.toRpcError()`，
  本轮迁移**保留了 0.6.0 的写法**，`type EffectState = "none" | "unknown"`，没有 `committed`。
  后果：点一个会整页跳转的普通链接，回执仍是 `unknown`（语义上「不知道」，实际是「多半成了」）。
  行为上并无二致——两种回执都要求先 `sync`、不要重放——只是提示不如以前精确。回补是独立的一件
  小工作（见 backlog）。
- **已知失败用例 27 条，全部是预期失败（A 类）**。全量
  `pnpm --filter @browser-skill/extension test`（192 文件 / 4295 用例）实测
  **27 failed / 4260 passed / 8 skipped**（2026-12-01 15:04 复跑，含下面新增的跨会话回归用例）。
  迁移前 fork 0.5.7 的基线是 24 failed / 4048 passed，多出来的部分来自上游 0.6.0 新增的用例。

  换基座时先出的 36 条失败的定性（2026-12-01 逐条分析，报告已并入下表结论）：

  | 类别 | 条数 | 处置 | 含义 |
  |---|---|---|---|
  | **A** 预期失败 | 27 | 不改，随 fork 语义长期存在 | 上游断言的就是 fork 故意替换掉的「Agent Window 移动 / 归还 / 窗口归属」语义 |
  | **B** 真回归 | 7 | 已修（见下三处） | fork 补丁放松或破坏了 0.6.0 的安全、回执与跨窗口协作语义 |
  | **C** 抖动/环境 | 2 | 不改 | 15ms/5000ms 级别的超时用例，整机负载下随机失败，与改动无关 |

  A 类的根因（27 条里 25 条同源）：fork 的 borrow 在跨窗口时就地接管，**完全不
  `manager.stageBorrowedTab`、不 `chrome.tabs.move`** ——
  `src/tools/tabs.ts:1167-1170` 直接返回 snapshot；`:1368-1373` 的 `adoptUserWindow`
  把会话 `agentWindowId` 改写成被借页所在窗口；`:1858-1870` 的归还只
  `releaseReturnedTabState` 丢认领、不还原 group/pinned/邻位索引。于是所有
  「borrow 应把页面移进 Agent Window、return 应原样还原」的断言必然失败，
  「借出阶段中止/会话释放后回滚」的用例也因为没有 move 而进不了回滚分支。
  **再同步上游时这 27 条仍会失败，不要当成新回归。** 与 move 语义无关、且**已经改掉**的一条例外：
  `validateBorrowTarget` 末尾的跨会话归属循环原本不许借「别的会话 Agent Window 里的页」，而 fork
  里所有会话都锚定同一个用户窗口（`ownsWindow === false`），只要同时存在第二个会话，任何 borrow 都
  被判成 `permission_denied / agent_window_scope`；现已把排他条件收窄成
  `s.ownsWindow === true`。新增回归用例
  `borrows a tab in the person's window while another anchored session exists`
  （`src/tools/__tests__/tabs.test.ts`，两个 `findAnchorWindow` 会话锚同一窗口 + 借页成功）守着它。

  B 类的三处修法（都在 `apps/extension/src`，修完 7 条清零）：

  | # | 位置 | 问题 | 修法 |
  |---|---|---|---|
  | B-1 | `tools/tabs.ts` `authoriseAgentTab` | 判据里多一条 `\|\| tab.windowId === ctx.agentWindowId`。就地接管下 `agentWindowId` 就是**用户自己的窗口**，于是 agent 能关闭/选中用户在窗口里随手开的任意页面，后面的 `permission_denied/agent_window_scope` 成了死代码 | 只认 `isAgentControlledTab(ctx, tabId)`，其余一律落到拒绝分支 |
  | B-2 | `session-manager/task-popups.ts` `validSource` | 仍要求 `tab.windowId === task.agentWindowId`，adopt 后该值变成用户窗口，跨窗口的**嵌套**弹窗 sourceTab 不在其中，递归认领被拒 | 去掉窗口条件，只留 `live() && !invalid.has(id) && tab.id === id && isAgentControlledTab(task, id)` |
  | B-3 | `tools/tabs.ts` `returnBorrowedTabCore` | 就地归还判据用 `ctx.ownsWindow === false`，与 borrow 侧 `originalWindowId !== ctx.agentWindowId` 不等价：`ownsWindow === true` 的会话（回退建窗 / 无痕 / remote）明明就地借用，回滚却走 legacy move，对从未移动过的用户页真调一次 `chrome.tabs.move`，或提前 return 导致认领没释放（回执 `effect_state:"none"` 但 `borrowedTabs` 仍挂着） | 新增 `tabSitsAtOriginalPosition()`，比较「当前 windowId/index == 记录的原位」；条件改为 `BORROW_IN_PLACE && (ctx.ownsWindow === false \|\| stillInPlace)`，只让真正没动过的页跳过 move |

  C 类的两条：`tools/__tests__/file-transfer.test.ts:2019`（`timeoutMs: 15` 的拖放排队用例，
  真实负载下超时阶段对不上）与 `tools/vom/__tests__/visual-discovery.test.ts:516`
  （10 万节点聚合超过 vitest 默认 5000ms）。

- **`bsk` 会自动升级，而扩展不会**：`bsk` 默认开着自动更新（`BSK_AUTO_UPDATE` 不设为 `off`
  就每 30 分钟检查一次），扩展只随 npm 包更新。插件拉起的进程树已经默认补了
  `BSK_AUTO_UPDATE=off`，所以**常规路径不会再自己升级**；仍然破防的只有两种：用户显式设了
  `BSK_AUTO_UPDATE=on`，或者 daemon 是由终端里别的 `bsk` 调用拉起的（那条进程没有我们的环境）。
  这两种情况下，启动日志与工具失败回执会点明版本世代不符并给出修法，见上面「Host 侧护栏」。
- **两个 MCP 子进程**：插件自己列标签页的、dsh MCP client 给模型工具的各一条。进程还是两条，但
  两边默认带同一个 `BSK_SCOPE`（`dsh-host-<Host pid>`），落在同一个 caller scope、同一份会话上：
  菜单半边先用 `bsk_ledger status` 采纳模型那边已开的会话，探不到才自己 `bsk_session start`；
  会话被停掉时按回执丢掉缓存重试一次。以前两条进程各占一个一次性 `mcp:<pid>:<nonce>` scope、
  各开一个会话（菜单那个还常驻），多出来的会话会让扩展把「借用户窗口里的页」误判成抢别人的窗口。
  彻底合成一条进程仍需 dsh 侧把 MCP 客户端交给插件复用，但没有必要了。

## 上游同步

重新取上游：

```sh
git clone --depth 1 --branch dsh-plugin-v0.6.0 https://github.com/Tencent/BrowserSkill.git /tmp/bsk
```

把上面表格里的 fork 改动重新应用（改动处都写了 `fork` 或原因注释）。同步前先跑
`pnpm --filter @browser-skill/extension test`，确认失败清单还是那 27 条 A 类（分类见上），不要新增 B 类。

三方合并的做法（本轮就是这么做的）：

1. 导出基线全树：`git archive <旧 tag> apps/extension`、`git archive <新 tag> apps/extension`；
2. `git merge-file -p --diff3 -L upstream-新 -L base-旧 -L fork-旧 <新副本> <旧副本> <fork副本>`，
   退出码就是冲突数；
3. 冲突处按「fork 语义优先、其余取上游」裁定，提醒：`git archive` 导出的是 CRLF、仓库是 LF，
   比较前必须归一化；
4. 合并后先 `pnpm compile`（`tsc --noEmit`）再 `pnpm build`（wxt），最后全量测试对照失败清单。
