# 架构：双半边插件与共享运行时

> 本文描述当前实现，不是约束。强制规则见 [`rules/packages.md`](../rules/packages.md)、[`rules/build.md`](../rules/build.md)、[`rules/design-patterns.md`](../rules/design-patterns.md)。

## 当前架构总览

`free-dsh-plugins` 是 pnpm monorepo：每个用户可安装的插件都是一个「Host + 浏览器」双半边包；被多个插件复用的能力放在独立库包中，不注册 Loader 行。

**系统分层与包边界**（draw.io 源文件：[`current-system-architecture.xml`](images/src/current-system-architecture.xml)）

![当前系统架构](images/current-system-architecture.png)

这张图里最重要的三条线：

1. **页面只通过显式桥接访问 Host**：浏览器半边通过 Host 路由、SSE、设置命名空间或 `ctx.inject` 取得数据。
2. **共享契约是库，不是插件**：`workbench-contract` 和 `host-http` 没有 Loader 行，也不拥有运行时服务。
3. **任务链有唯一运行时**：[`TaskEngine`](../packages/decision/src/task/engine.ts) 负责触发器、分类、规则/流程图、动作、任务记录、迁移和撤销；工作台只是它的宿主、服务门面和界面。

## 包边界

### 插件包

| 包 | 主要职责 | 关键半边 |
|---|---|---|
| [`agent-import`](../packages/agent-import) | 导入 Codex / Claude Code 的 MCP 服务器和技能 | Host + 浏览器设置页 |
| [`backlog`](../packages/backlog) | 跨会话遗留项台账 | Host 工具 + 浏览器面板 |
| [`browser-use`](../packages/browser-use) | `@` 提及浏览器标签页，桥接 BrowserSkill MCP | Host 路由 + 浏览器菜单 |
| [`mail`](../packages/mail) | IMAP 邮箱、邮件 I/O、分诊连接器和任务结果卡片 | Host + 浏览器面板 |
| [`workbench`](../packages/workbench) | 首页、看板、执行体、通知、规则/流程图、内置 DSH 连接器 | Host + 浏览器面板 |
| [`workspace-sidebar`](../packages/workspace-sidebar) | 接管工作区/会话浏览区，隐藏工作台执行体 | Host health + 浏览器侧边栏 |
| [`worktree`](../packages/worktree) | Git 工作树创建、进入、删除和设置 | Host 路由 + 浏览器面板 |

### 库包

| 包 | 职责 | 不应该包含 |
|---|---|---|
| [`decision`](../packages/decision) | `TaskEngine`、任务/连接器/图/迁移契约 | Loader 行、浏览器 UI、具体邮件或会话实现 |
| [`workbench-contract`](../packages/workbench-contract) | 面板描述、`TaskJump`、`useWorkbenchPanel`、`workbenchService` | Host 路由、Node 依赖、Loader 行 |
| [`host-http`](../packages/host-http) | same-origin、mutation header、bounded JSON body、JSON 响应 | 浏览器半边、具体插件实现 |

消费库包一律使用普通 workspace 依赖；根构建由 pnpm 依赖拓扑排序，不再依赖 `link:../workbench`、特殊 `tsconfig` 或 CI 预构建。

### 套件：哪些包算「一套」

「必须插件」在 dsh 里**装不出来**：`dependencies` 只把代码放进 `node_modules`，不给 Loader 行。所以本仓库把它写成一份**清单**，并让测试守住，而不是靠一句约定：

| 角色 | 成员 | 判据 |
|---|---|---|
| 套件插件（随工作台成套安装） | `workbench`、`workspace-sidebar`、`backlog`、`mail`、`worktree`、`browser-use`、`agent-import` | 有 `cordis.patch.yml`（能 `dsh plugin add`），且在清单里 |
| 库（随消费方自动装，不是插件） | `decision`、`workbench-contract`、`host-http` | 没有 Loader 行、没有 `dsh.client` |

清单是 [`packages/workbench/src/abilities/inventory.ts`](../packages/workbench/src/abilities/inventory.ts)：同一份数据还提供能力总览的「来源」标签和每个工具的一句话中文介绍（工具注册表本身没有归属字段）。[`tests/abilities/inventory.spec.ts`](../packages/workbench/tests/abilities/inventory.spec.ts) 把它与磁盘上的 `packages/*` 对齐——少写一个插件包、或多塞一个库包进去，测试都会失败。新增插件包时顺带在清单里加一行即可。

## 一条 Loader 行，两个半边

dsh 从一条 Loader 行装载插件。Host 半边是 Node 进程里的 ESM 入口，浏览器半边由 package manifest 的 `dsh.client` 挂在同一条行上。

```text
profile patch
└── id: mail
    name: @free-lzj/dsh-mail
        ├── Host: lib/index.js       Node: 路由、长连接、设置、服务
        └── Browser: lib/client.js   Page: panel / sidebar / settings
```

两半不共享内存。浏览器需要的状态必须由 Host 显式提供；Host 侧的可选服务通过 `ctx.get()` 探测、通过 `ctx.inject()` 跟随出现和消失。工作台晚于 mail/backlog 加载时，面板仍必须能接入；工作台被禁用时，插件要恢复自己的侧边栏入口。

## 浏览器半边

### 轻入口与异步重页面

Workbench 浏览器的 `lib/client.js` 是自包含轻入口。规则页和看板依赖 React Flow、`html-to-image` 等重依赖，因此单独生成 `lib/client.flow-pages.js`，由 [`flow-loader.ts`](../packages/workbench/src/client/flow-loader.ts) 在切到对应页面时通过 `require.async` 加载。

```text
首页启动
  └── client.js                  轻入口，不加载流程图运行库
切换“看板”或“事件流”
  └── require.async → client.flow-pages.js
                       └── BoardPage / RulesView
```

这是当前 DSH module-table 约束下的实际做法：每个 browser face 必须自包含；静态共享 chunk 不能被入口自动预取。jsdom/vitest 没有 `.async` 时回退到普通动态 import。

### 面板接入与 owner

接入插件使用 [`workbench-contract`](../packages/workbench-contract/src/index.ts) 的 `useWorkbenchPanel`。同一面板的 `main`、`sidebar.panellist` 和 workbench service adoption 由一个页面级 owner 账本统一管理：

- 同 owner 重新加载时先释放上一代；
- 旧 fiber 晚卸载不能误删新注册；
- 没有 workbench 时继续提供 sidebar fallback；
- `ctx.inject` 跟随 workbench 晚挂载和卸载。

这样热重载不会靠递减 priority 或“等旧条目自己消失”来维持正确性。

## Host 半边

### HTTP 边界

所有插件路由先经过 [`host-http`](../packages/host-http/src/index.ts) 的共享守卫：

- 读取必须同源；
- 写请求必须带本包 mutation header 和 JSON content-type；
- 请求体有上限；
- JSON 响应统一 `no-store`，HEAD 可省略 body；
- 每个包仍拥有自己的 header 名、body 上限和错误文案。

业务 payload 不进入共享库；共享库只处理安全与 HTTP 机制。

### WorkbenchHost

[`WorkbenchHost`](../packages/workbench/src/workbench-host.ts) 是 `ctx.workbench` 的门面：

- `notify()` / `raise()`：通知与可处理条目；
- `onAction()`：把用户动作路由回举起条目的插件；
- `ChannelRegistry`：桌面通知、应用内、提示音和第三方渠道；
- `RunLedger`：执行体行、隐藏会话/工作区集合；
- preference 事务：偏好修改在 `ready` 后串行写盘，成功后更新内存；失败回滚并向调用方拒绝；
- `TaskEngine`：从 `ctx.workbench.tasks` 暴露给连接器。

WorkbenchHost 不知道邮件、会话或 HTTP 动作的领域含义；它只保存可处理条目的身份、状态和处理器。

### TaskEngine

[`TaskEngine`](../packages/decision/src/task/engine.ts) 是领域无关的任务内核：

```text
连接器 emit(TaskEvent)
  → 触发器（首个接手）
  → 可选分类（标签集为空则跳过）
  → 规则/流程图（按优先级路由）
  → 动作（session / llm / notify / http / script / mcp）
  → Task + TaskNode 记录
  → 工作台看板、执行体、通知或自动化日志
```

三条硬约束：

1. 一个事件至多建一个任务；重复事件由 `dedupeKey` 挡住。
2. 同一个任务只有一条链；后续事件追加节点，不另起一张卡。
3. 核心不认识任何领域字段；条件、动作、触发器、端口和分类由连接器提供。

内置 DSH 连接器也走同一个 `TaskConnector` 注册通路，不成为 TaskEngine 的特例。

## 功能地图

**当前功能域与依赖关系**（draw.io 源文件：[`current-functional-map.xml`](images/src/current-functional-map.xml)）

![当前功能地图](images/current-functional-map.png)

按使用者视角：

- **工作台**：看板、注意力队列、执行体、通知中心、事件流/规则、应用和能力目录。
- **邮件**：收件箱、搜索、邮件动作、条件/动作注册、试跑和任务结果卡片。
- **工作区**：独立侧边栏浏览、工作树生命周期、侧聊隐藏和会话状态。
- **Agent 工具**：MCP/技能导入、浏览器标签页接管、跨会话 backlog、能力盘点。
- **底座**：WorkbenchHost、TaskEngine、RunLedger、共享契约与共享 HTTP 边界。

## 一条事件的端到端执行

**任务执行链**（draw.io 源文件：[`current-task-execution-flow.xml`](images/src/current-task-execution-flow.xml)）

![任务执行链](images/current-task-execution-flow.png)

1. 邮件、Agent 工具或连接器把事实交给 `TaskConnector.emit()`。
2. `TaskEngine` 等初始化和迁移完成后，执行触发器、去重、可选分类和流程图路由。
3. 动作从宿主端口执行；会话、LLM、通知、HTTP、脚本和 MCP 都通过连接器/端口边界。
4. `Task` 和 `TaskNode` 落盘，工作台从中投影看板、执行体、规则/命中记录和自动化日志。
5. 用户动作回到 TaskEngine 执行 close/reopen/retry/cancel；失败保留断点，任务不会被伪装成已处理。

## 状态与迁移

工作台状态目录是 `$DSH_HOME/dsh-workbench`：

| 状态 | 位置 | 权威来源 |
|---|---|---|
| Workbench 偏好 | `prefs.json` | `WorkbenchHost` 串行偏好事务 |
| 通知、条目、自动化日志 | `records.json` | WorkbenchHost；逐次原子快照 |
| 执行体、隐藏集合 | `runs.json` / hidden 文件 | `RunLedger` |
| 任务 | `tasks.db`，兼容回退 `tasks.json` | `TaskEngine` 的 TaskStore |
| 事件流、子工作流 | `rules/events/`、`rules/workflows/` | `TaskEngine` |
| 旧规则迁移 | `rules.yml`、`rules.yml.bak-before-v2-*`、`rules-migrated.json` | `TaskEngine` 启动迁移 |
| 延迟动作 | `deferred.json` | `TaskEngine` |

旧 `rules.yml` 只允许在启动阶段被独立迁移函数转换。迁移先备份原文件，再写新结构和幂等标记；读路径之后只认新 flow，不再长期保留「旧形状可用」的兼容分支。

所有多包规则按一个事实一个权威来源处理：工作台页面不另存一份任务状态；浏览器侧边栏不另存会话真相；通知渠道实现不写进 dispatcher。

## 构建、测试与发布

每个包仍是 `tsc → tsdown`：

- `tsc` 产出 `.d.ts` 和类型处理后的中间产物；
- `tsdown` 产出 Host ESM 与浏览器 CJS module-table 面；
- 平台模块 external，浏览器入口不内联第二份 React；
- `workbench-contract` / `host-http` 是库包，没有 Loader 行或浏览器面。

根命令：

```sh
pnpm run typecheck
pnpm run build
pnpm run test
pnpm run version:check
git diff --check
```

`pnpm run build` 现在是 `pnpm -r run build`，由 workspace 依赖拓扑先构建库包。测试必须先构建，否则产物契约测试可能 skipped。

## 设计不变量

- 一条插件只能有一条 Loader 行；包 `id` 不能随意改名。
- 跨插件契约从独立库包导出，消费方不 import 实现模块。
- 可选插件缺失是正常状态；回退路径必须真的可用。
- 同一面板 slot 由一个稳定 owner 负责；重载先释放旧 owner。
- 一个事件至多一个任务；一个任务只有一条链。
- 持久化迁移必须有独立函数、幂等标记、旧夹具测试和原文件备份。
- 浏览器重模块只能通过可验证的异步 face 加载；不能声称静态 chunk 已被预取。

## 已知边界

- `workspace-sidebar` 是本仓库独立实现，只按当前验证过的 DSH 版本固定 slot/API；DSH 升级需要显式复核，不自动跟随上游。
- Workbench 的 `client.flow-pages.js` 首次打开仍需下载约 824 KB；换来的是首页入口约 254 KB。
- `/dsh-workbench/rules/state` 与 `/runs` 的真实实例数据验收仍需要单独排查宿主路由响应；不能把组件测试当成运行时验收。
- 通知渠道实现清单由注册表和运行时配置决定，不由 schema 硬编码。
