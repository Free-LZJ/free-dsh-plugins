# AGENTS.md

本文件只说明**项目结构**与**规则 / 文档索引**，不承载任何具体约束。约束一律在 [`rules/`](rules/)，背景资料在 [`docs/`](docs/)。

## 项目结构

pnpm monorepo。`packages/*` 一个目录就是一个 npm 包，包名统一 `@free-lzj/dsh-<目录名>`。插件包是「Host + 浏览器」双面包（只提供 Host 能力的插件无 `src/client/`）；**全部插件包都是工作台套件成员**——成套安装的清单与各工具的一句话介绍在 [`packages/workbench/src/abilities/inventory.ts`](packages/workbench/src/abilities/inventory.ts)，由 `tests/abilities/inventory.spec.ts` 与磁盘对齐；被插件依赖的库包没有 Loader 行，不在套件里。

```text
packages/
  agent-import/        # @free-lzj/dsh-agent-import  导入 Codex / Claude Code 的 MCP 服务器与技能
    src/index.ts       #   Host 半边 → lib/index.js
    src/client/        #   浏览器半边 → lib/client.js
    tests/             #   *.spec.ts（Host）/ *.client.spec.tsx（浏览器）
    cordis.patch.yml   #   dsh.bundle 补丁：dsh plugin add 时插入的唯一 Loader 行
    tsdown.config.ts   #   两半的打包形态（平台模块表在这）
  decision/            # @free-lzj/dsh-decision      工作台核心（库，不是插件：没有 Loader 行、没有浏览器半边）：TaskNode/触发器/连接器契约、任务链执行器（触发→分类→规则→动作）、tasks.json、撤销窗口与到期执行
  mail/                # @free-lzj/dsh-mail          邮箱面板（接入工作台后从工作台进入）+ 邮件 I/O 服务 + 规则分诊（作为连接器：发货默认规则、邮件自己的条件/动作实现、试跑；规则状态与界面都在工作台）
  workbench-contract/  # @free-lzj/dsh-workbench-contract 工作台浏览器跨插件契约（库，不是插件：只含类型、常量与纯 helper；没有 Loader 行）
    src/index.ts       #   面板描述、TaskJump、useWorkbenchPanel / workbenchService
  host-http/           # @free-lzj/dsh-host-http 插件 Host 路由共享边界（库，不是插件：same-origin、mutation header、bounded JSON body、JSON 响应；只提供 Host 能力）
    src/index.ts       #   安全守卫、请求体读取与响应 helper
  workbench/             # @free-lzj/dsh-workbench       工作台首页（注意力队列 + 正在跑的会话 + 自动化日志）+ 通知/条目接口 + 任务核心宿主（ctx.workbench.tasks）+ 任务看板与规则页 + **内置**的 DSH 宿主动作连接器与只读「能力总览」页；对外导出 panel 契约
    src/index.ts       #   Host 半边：ctx.workbench 服务（notify 通知 / raise 条目 / log 自动化日志）、通知渠道注册表、内置连接器与等待探针的注册（src/abilities/）
    src/abilities/     #   内置 DSH 连接器（id 'dsh'：会话/投递/通知/脚本/MCP/HTTP/大模型 + 插话/会话间转述/等会话）+ 等待探针（session: 令牌，含非本连接器触发的任务）+ 能力目录路由
    src/client/        #   浏览器半边：注意力队列、插件列表、正在跑的会话、自动化日志、通知中心、设置行
    src/client/abilities/  # 只读「能力总览」面板（工具 / 宿主服务 / 自定义能力）
    src/protocol.ts    #   两半共用的类型（Host 与浏览器都 import）
  worktree/            # @free-lzj/dsh-worktree         新会话时从当前仓库建 Git 工作树、在其中打开会话
  browser-use/         # @free-lzj/dsh-browser-use     @ 提及已打开的浏览器标签页 + 内嵌 BrowserSkill 全套 MCP 工具与技能
    src/index.ts       #   Host 半边：git worktree 创建 + 一条 HTTP 路由
    src/client/        #   浏览器半边：首屏「新建工作树会话」控件
  workspace-sidebar/   # @free-lzj/dsh-workspace-sidebar 以 priority: -1 接管侧边栏 sidebar.workspaces：按工作区分组/搜索/折叠 + 隐藏工作台标记为隐藏的会话与工作区（隐藏集合只读工作台的 /dsh-workbench/state）
    src/index.ts       #   Host 半边：只有一条 GET /dsh-workspace-sidebar/health，不落盘
    src/client/        #   浏览器半边：SidebarBrowser（分组/搜索/折叠/行菜单）+ WorkbenchHiddenSource（SSE + 轮询）
  backlog/             # @free-lzj/dsh-backlog         跨会话遗留项台账：agent 用 backlog_add / backlog_list / backlog_close 记下「要人做完的事」，人在面板里勾完成 / 丢弃 / 重开；只展示路径与命令，不执行任何命令
    src/index.ts       #   Host 半边：注册三个工具 + 系统提示守则（backlog:policy）+ 两条路由
    src/policy.ts      #   守则文本与 systemPrompt.section 注入（宿主没有 systemPrompt 服务时静默跳过）
    src/store.ts       #   backlog.json 的读写与纯函数编辑（上限 500 条，只淘汰最老的已完成项）
    src/host.ts        #   串行编辑队列：读最新文档 → 算下一条 → 写盘 → 换内存快照
    src/client/        #   浏览器半边：BacklogPanel（未完成 / 已完成 / 全部）+ 侧栏行，经 useWorkbenchPanel 接入工作台
vendor/
  browser-skill/       # BrowserSkill 的 fork（v0.5.0）：扩展侧改成就地接管用户标签页，给 browser-use 用
examples/              # dsh web --patch 用的 overlay 示例
docs/                  # 项目级文档（不是约束）
rules/                 # 开发规则（约束的唯一权威位置）
.github/workflows/     # CI：typecheck → build → test，见 ci.yml
```

根目录文件：`package.json`（脚本与 engines）、`pnpm-workspace.yaml`、`vitest.config.ts`（全部包的测试接线）、`tsconfig.base.json`、`README.md` / `README.en.md`（对外门面）。

单包结构（以 `agent-import` 为准）：`src/`（Host）、`src/client/`（浏览器）、`tests/`、`lib/`（构建产物，gitignore）、`package.json`、`tsconfig.json`、`tsconfig.build.json`、`tsdown.config.ts`、`cordis.patch.yml`、`README.md`。

## 规则索引（`rules/`）

**规则是强制约束。** 动手前先按每份规则头部的 `**何时加载**` 判断是否适用；适用就必须完整读完再行动。

| 规则 | 何时加载 |
|---|---|
| [`rules/rule-maintenance.md`](rules/rule-maintenance.md) | 新增 / 修改 / 删除 / 拆分规则或本文件时；某条规则被绕过、需要补检查时 |
| [`rules/documentation.md`](rules/documentation.md) | 改 README、`docs/**`、`examples/**` 里的说明文字时 |
| [`rules/packages.md`](rules/packages.md) | 新增包，或改任一包的 `src/`、`package.json`、`tsdown.config.ts`、`cordis.patch.yml` 时 |
| [`rules/build.md`](rules/build.md) | 改 `package.json`、`tsconfig*.json`、`tsdown.config.ts`，或新增 import / 依赖时 |
| [`rules/design-patterns.md`](rules/design-patterns.md) | 新增/修改「可替换实现」「多选配置」「跨插件接口」时——通知渠道、导入源、面板接入、存储后端、provider；以及评审这类代码时 |
| [`rules/design-quality.md`](rules/design-quality.md) | 设计或评审任何方案、给用户出选择题时；改动持久化结构（字段增删改名、语义变化、落盘形状、存储介质）时 |
| [`rules/plugin-ui.md`](rules/plugin-ui.md) | 改任何插件的浏览器半边界面（`src/client/**` 的组件、样式、文案）时；排查 DSH 自身的渲染或布局行为时 |
| [`rules/testing.md`](rules/testing.md) | 改 `src/` 之后、新增路由 / 组件 / 产物契约时；需要在真实运行的 DSH 里验证插件行为时 |
| [`rules/git-release.md`](rules/git-release.md) | **执行 Git 写操作之前**；`npm publish` 或改版本号之前（只读 `status`/`diff`/`log` 不需要） |
| [`rules/secrets.md`](rules/secrets.md) | 往仓库里加真实业务产物（邮件、工单、会话记录、日志、截图、导出、fixture 样本）时；改 `.gitignore` 时 |
| [`rules/personal-data.md`](rules/personal-data.md) | 往插件包里加默认配置、默认规则、工作流示例、agent 预设、提示词时；把 `~/.dsh` 里的东西往仓库搬时 |
| [`rules/workspace.md`](rules/workspace.md) | 需要写脚本、抓数据、截图、存调研产物时 |

## 文档索引（`docs/`）

文档是背景与参考，不构成约束；与 `rules/` 冲突时以 `rules/` 为准。

| 文档 | 内容 |
|---|---|
| [`docs/architecture.md`](docs/architecture.md) | 当前包边界、双半边、任务链、依赖拓扑、持久化与架构图索引 |
| [`docs/optimization-report.md`](docs/optimization-report.md) | 2026-12 结构与运行时优化成果、前后对照、当前架构图和剩余风险 |
| [`docs/development.md`](docs/development.md) | 本地上手、改完如何看效果、常见弯路 |
| [`docs/troubleshooting.md`](docs/troubleshooting.md) | 插件不出现、`duplicate loader entry id`、面板不出现等的排查路径 |
| [`docs/browser-skill-fork.md`](docs/browser-skill-fork.md) | `vendor/browser-skill` 为什么 fork、改了哪些文件、怎么构建加载、已知问题 |

其他文档的归属：根 `README.md` / `README.en.md` 是对外门面（是什么、怎么装、怎么发版）；`packages/*/README.md` 是单包的安装、配置与已知限制；dsh 插件机制细节归 `docs/`，不塞进 README。
