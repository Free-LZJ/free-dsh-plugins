# BrowserSkill fork

本仓库 `vendor/browser-skill` 是 [Tencent/BrowserSkill](https://github.com/Tencent/BrowserSkill)
在 `dsh-plugin-v0.5.0`（提交 `361da1d`，protocol **1.9**）上的 fork。它服务于
[`packages/browser-use`](../packages/browser-use/README.md)。

## 为什么改

上游的模型是「一个会话一个 Agent Window」：`bsk session start` 新建窗口（默认最小化），
真正要页面时在**那个窗口**里建标签页，`tab borrow` 用 `chrome.tabs.move` 把用户标签页
搬进去。对「操作你已经开着的浏览器」这个用途，用户看到的是两个症状：

1. `@` 一下多一个窗口、任务栏多一个空壳；
2. 页面从自己窗口里消失，跑到另一个窗口去；新建会话还会先冒一个 `about:blank`。

fork 把会话和窗口解耦：**会话不再拥有窗口**，它锚定用户最近聚焦的那个普通窗口，需要页面时
就地建后台标签页。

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

| 文件 | 改动 |
|---|---|
| `apps/extension/src/session-manager/manager.ts` | `start()` 锚定用户窗口（`findAnchorWindow`），只在无痕/remote/找不到窗口时才走 `startWithAgentWindow()`；`adoptUserWindow()` 只记账、绝不建/关窗口；`stop()` 只关 `ownsWindow` 的窗口，关窗失败照样抛出（保留会话，daemon 可重试）；`release()` 只在登记确实属于本会话时清 `windowIndex` |
| `apps/extension/src/session-manager/agent-window.ts` | `AgentWindowApi.findAnchorWindow()`：取最近聚焦的普通窗口并校验 `incognito`，拿不到窗口列表时返回 `null`（退化成自建窗口） |
| `apps/extension/src/session-manager/event-handler.ts` | 就地接管后，标签页在用户窗口内移动只解绑该页，不结束会话 |
| `apps/extension/src/tools/shared.ts` | `ChromeTabsApi.create()`；`resolveVisibleTargetTab` 在「锚定用户窗口」时只回落到受控页、否则报 `not_found`（上游语义保持不变）；新增 `findControlledTaskTab` / `createControlledTaskTab`；`enforceAgentWindow` 的窗口门改成**控制权门**：本会话控制的标签页在哪个窗口都能写，未受控且不在 Agent 窗口才拒（不能用 `ctx.remote` 当开关——本机就地接管会话的 `remote` 恒为 `false`） |
| `apps/extension/src/tools/navigation.ts` | 首个 `navigate` 发现没有任务页时自己建一个后台标签页（`waitForOpenedTaskTab` 只观察加载结果，不再发 `Page.navigate`——共享标签页不允许 agent 发起导航） |
| `apps/extension/src/tools/background-execution.ts` | 预解析阶段不为「首次导航」提前判死：`tool.navigate` 且未指定 `tab_id` 时放行，其余工具照旧报「没有受控页」 |
| `apps/extension/src/cooperation/controller.ts` | guarded_action 阶段同上放行（`session.ownsWindow === false` + `tool.navigate` + 无 `tab_id`/`bound`），让补建页面的逻辑真正跑到 handler；写动作导致主文档换掉时按 `effect_state: committed` 回执（见下）；`observeTab` 与 `loadFailureRecoverable`/`recoverFailedLoad` 去掉窗口归属条件，只看控制权——被点击带到新窗口的页面、以及主文档加载失败的页面都能观察/脱困 |
| `apps/extension/src/session-manager/window-routing.ts` | 构造函数新增 `routeUnrelated`（默认 `true` 保住上游用例），background 接线传 `false`：就地接管模式下只登记标签页位置，不再把「无关标签页」搬回用户窗口 |
| `apps/extension/src/session-manager/task-popups.ts` | 认领点击派生的**跨窗口**弹窗（上游要求同窗口；浏览器里没有别的普通窗口时它只能开会话窗口）；来源页判定改成「本会话是否控制该页」而不是「是否留在任务窗口」，于是**在跨窗口页里再点出的弹窗**也能认领 |
| `apps/extension/src/tools/tabs.ts` | `BORROW_IN_PLACE`；借用跳过 `tabs.move`；成功后在流程**最后**改锚定；`tab_return` 只放开控制；`tab_create` 默认建在当前锚定窗口；`authoriseAgentTab`（close/select）与 `tab_list` 的 `scope` 同样按控制权判定，跨窗口的受控页不再被标成 `user` |
| `apps/extension/src/lib/interaction-preferences.ts` | `confirmTabBorrow` 默认 `false`，只有显式 `true` 才确认 |
| `apps/extension/wxt.config.ts` | manifest 描述改成 fork 语义（不再说 separate Agent Window） |
| `apps/extension/package.json` | 版本 **0.5.7**：fork 的构建号，用来和上游 `0.5.0` 区分（Host 靠它判断要不要刷新已解压的副本；每次改扩展都要 +1，否则已部署的副本不会更新）。0.5.6 是就地接管的构建，0.5.7 又带上下面「从上游移植的修复」两条 |
| `apps/extension/src/tools/__tests__/*`、`entrypoints/popup/App.test.tsx` | 跟随语义改断言（就地接管、默认不确认） |

`apps/extension/src/lib/` 与 `packages/ui/src/lib/` 是上游的手写源码目录（不是构建产物），
根 `.gitignore` 的 `lib/` 规则会误挡，已经在 `.gitignore` 里用 `!` 开洞。

`crates/`（CLI、daemon、protocol）一行未改：fork 只动扩展，因此不需要 Rust 工具链，
也不需要替换用户机器上的 `bsk.exe`。

目录识别与许可声明：`vendor/browser-skill/FORK.md` 是「这是 fork」的入口说明，
`vendor/browser-skill/README.md` / `README.zh-CN.md` 顶部有同样的提示（正文仍是上游原文）；
根 `NOTICE` 与 `packages/browser-use/THIRD-PARTY-NOTICES.md` 声明上游 MIT 与版权归属，
后者随 npm 包分发。

## 从上游移植的修复（未跟随 2.0）

上游 `main` 把 protocol 升到 2.0 并几乎重写了整个扩展，所以这里没有整体跟进，只挑了两个
**落在协议 1.9 内、且 fork 没碰过那些文件**的修复：

| 修复 | 文件 | 解决什么 |
|---|---|---|
| 上游 #742：Chrome 157+ 原生输入时钟回退 | `apps/extension/src/browser-driver/native-input-probe.ts`、`native-input-clock.ts` | 打包/策略安装的 Chrome 157+ 限制 `chrome.debugger`，`click`/`fill`/`press`/`wheel`/`drag` 会整条链报 `Native input clock calibration failed: Cannot attach to this target.`。现在探测返回 `null` 时回退到未校准的 wall-clock（`offset: 0`），并把受限的 debugger API 记进 `restrictedApis`，不再每次重试 |
| 上游 #766 / #761：帧回复预算 1200ms → 3000ms | `apps/extension/src/cooperation/browser-bridge.ts`、`hidden-frames.ts`（以及对应测试的 `advanceTimersByTimeAsync`） | 慢渲染进程（GC、大文档布局、忙的 Service Worker）被误判为「帧不响应」，进而让 `session stop` / `navigate` 挂住；MV3 的 `kRequestTimeout` 也会因此驱逐 Service Worker。现在与上游一样统一到 3000ms |

这两处是**逐文件取上游版本**，不是重放：fork 没有修改过它们（`native-input-probe.ts`
上游只比 fork 多 11 行）。上游其余修复（#762 SPA 路由、#725 跨 frame 上传、#692/#771 CLI 侧等）
依赖 2.0 的新基建或落在 `crates/` 里，这一轮没有引入。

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

扩展必须和已安装的 `bsk` CLI 协议对齐：daemon 1.9 会踢掉 2.0 的扩展（`daemon.log` 里是
`kicked: protocol major mismatch`）。上游 `main` 已经是 2.0，所以这里锁在 `dsh-plugin-v0.5.0`；
升级 `bsk` 时两者要一起升。

Host 侧因此有两层只读护栏，都在 `packages/browser-use/src/` 里，都不改任何配置：

1. **默认关掉 bsk 的自我升级**（`bsk-command.ts` 的 `bskEnv()`）。插件拉起 `bsk mcp` 和
   `bsk browsers --json` 时，若进程环境里没有 `BSK_AUTO_UPDATE`，就补上 `off`；用户显式设过
   （含 `on`）则原样传下去。`bsk` 是 `BSK_AUTO_UPDATE` 不设即开、每 30 分钟查一次，而扩展是
   固定构建——不补这一刀，下一次静默升级就会把整套浏览器工具换掉。
2. **协议预检**（`version.ts`）。启动时先读一次 `~/.bsk/daemon.json`（纯文件读，不起进程），
   运行中的 daemon 主版本越过 1.x 就在 Host 日志里直接说明；工具失败时再补一层：先看
   daemon 的真实协议（二进制被换但旧 daemon 还在服务时，这个才准），读不到才退回
   `bsk --version`。命中时回执里给两条修法（`BSK_AUTO_UPDATE=off` / `DSH_BSK_PATH` 指回 1.x，
   或升级插件），并点明是「整套工具不可用」而不是页面操作失败。

## 验证过的行为

在**全新 profile** 的独立 Edge 实例（`--user-data-dir` 每次新建、`--load-extension` 指本 fork 的
构建产物）上实测，扩展 0.5.6 构建、`bsk` 0.5.0（0.5.7 只多了上面两条上游修复，没有重跑这套实测）：

1. `bsk session start --browser <新实例>` → 返回的 `agent_window_id` 就是用户已有窗口；窗口里
   仍然只有原来那一个用户标签页 → **不建窗口、不建空白页**；
2. `bsk navigate --session <sid> '<url>'` → 输出 `reached=load`；`bsk tab list` 显示新标签页
   `window_id` 是用户窗口、`active=false`、`scope=agent`、`url` 直接是目标地址 → **首个导航就地
   建后台页，没有 `about:blank` 中间页**；
3. `bsk sync` 正常返回 VOM 与 `context_id`，`bsk step --action wheel`（带 `--context`/`--observation`）
   返回 `ok: true`、`settle.outcome: synchronized` → 写动作在共享标签页上可用；
4. `bsk tab borrow --session <sid> <tab>` → `original_window_id == agent_window_id`，之后该页
   `scope` 从 `user` 变 `agent`、`window_id` 不变 → **就地接管**；`bsk tab return` 回到 `scope=user`、
   原 index；
5. `bsk session stop` → 会话从 `session list` 消失，用户窗口仍然存在（再开会话拿到同一个
   `agent_window_id`），用户标签页还在，agent 建的后台页被清掉 → **不关用户窗口**。

6. 点 `window.open(url, '_blank', 'popup=yes,width=…')` → 浏览器真的开了**新窗口**，里面的页 `scope=agent`；
   在那个跨窗口页里再点 `target=_blank` → 新页落回锚定窗口、同样 `scope=agent`（控制权门 + 来源页按控制权判定，两处缺一不可）；
7. 点死链（`http://127.0.0.1:9/dead`）→ 回执 `permission_denied / reason: page_load_failed`、`effect_state: none`；
   `bsk sync` 仍如实拒绝（"The main page failed to load"），但 `bsk navigate --tab-id <失败页>` 与 `bsk reload`
   都能放行（`recoverFailedLoad`），会话不再永久卡死。

### 验证时必须知道的坑

- **必须用全新 `--user-data-dir`**。扩展是按 profile 缓存的：同一个 profile 重启后仍可能跑旧构建
  （`bsk browsers` 的 `EXT` 列会露馅，或者去 `Default\Service Worker\ScriptCache\` 里搜新构建才有的字符串）。
- CDP 不可靠：`--remote-debugging-port` 起来后 `/json/version` 可能 404，用 `bsk tab list` 比对
  `window_id` 更省事。
- CLI 的位置参数：`bsk tab borrow --session <sid> <TAB_ID>`、`bsk tab return ...`、`bsk navigate ... <URL>`、
  `bsk session stop <SESSION>` 都是位置参数，写成 `--tab-id`/`--session` 会报 unexpected argument。

## 已知问题

- **导致整页跳转的写动作回执不干净（已修）**：以前在共享标签页上点一个普通链接，动作生效、页面跳走，但回执是
  `permission_denied / reason: control_context_invalid`，`effect_state: unknown`，读起来像「没做成」。
  现在 `cooperation/controller.ts` 会比对动作前后的主文档引用：**输入确实派发过（`nativeInputStarted`）
  且主文档已经换掉**、协作权威未变、也没有被用户中断时，回执按 `effect_state: committed` 报，文案是
  `The action committed a navigation; synchronize to continue on the new page`。仍然**不要重放**，先 `sync`。
  故意不把 `evaluate`/`script` 的 timeout、exception 判成 committed：那类动作没有原生输入，「文档变了」
  不等于「脚本生效了」，维持 `unknown`。
- **已知失败用例 24 条**：fork 改成「就地接管」后，上游那些「标签页被 `move` 进 Agent Window」的
  断言与语义冲突，没有改（改了等于重写上游用例）。集中在
  `src/session-manager/__tests__/tab-moves.test.ts`、`src/tools/__tests__/tabs.test.ts`（borrow/return/move/group/pinned）、
  `src/tools/__tests__/dispatcher.test.ts`、`src/cooperation/controller.test.ts`。全量
  `pnpm --filter @browser-skill/extension test` 的结果是 **24 failed / 4048 passed / 230 skipped**，
  这 24 条就是它们；另有 `*.browser.test.ts` 两个文件在无 Chromium 的环境里跑不起来，与 fork 无关。
  全量并行跑时还可能多出一条偶发失败 `src/tools/__tests__/human-loop.test.ts >
  bounds dangerous URL regex checks in a child process`（它 fork 子进程做正则检查，CPU 打满时超时）；
  单跑该文件 54 passed / 1 skipped，属 flaky，不在 fork 的语义冲突里。移动 `browser-bridge.ts` /
  `hidden-frames.ts` 的 1200ms 预算不影响 `cooperation/browser-bridge.test.ts`（同步改了断言的计时）。
- **`bsk` 会自动升级，而扩展不会**：`bsk` 默认开着自动更新（`BSK_AUTO_UPDATE` 不设为 `off`
  就每 30 分钟检查一次），扩展只随 npm 包更新。上游一旦发布 2.0，用户机器上的 `bsk` 会在某个
  30 分钟窗口里自动换掉，握手被 `VersionTooOld` 拒绝，现象是「浏览器工具整套不工作」。
  插件拉起的进程树已经默认补了 `BSK_AUTO_UPDATE=off`，所以**常规路径不会再自己升级**；
  仍然破防的只有两种：用户显式设了 `BSK_AUTO_UPDATE=on`，或者 daemon 是由终端里别的 `bsk`
  调用拉起的（那条进程没有我们的环境）。这两种情况下，启动日志与工具失败回执会点明版本不匹配；
  根治只能等本仓库 rebase 到 protocol 2.0。
- **两个 MCP 子进程**：插件自己列标签页的、dsh MCP client 给模型工具的各一条，共用同一个 daemon 会话。
  合并它们需要 dsh 侧把 MCP 客户端交给插件复用。

## 上游同步

重新取上游：

```sh
git clone --depth 1 --branch dsh-plugin-v0.5.0 https://github.com/Tencent/BrowserSkill.git /tmp/bsk
```

把上面表格里的 fork 改动重新应用（改动处都写了 `fork` 或原因注释）。同步前先跑
`pnpm --filter @browser-skill/extension test`，确认失败清单还是那 24 条。
