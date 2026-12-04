# 优化成果报告（2026-12）

> 本文记录本轮从“局部补丁”转向“结构收口”的结果。当前实现说明见 [`architecture.md`](architecture.md)。

## 摘要

本轮优化围绕四个问题展开：

1. 跨插件契约靠 `link`、特殊 tsconfig 和手工构建顺序维持；
2. Host HTTP 安全边界在每个插件重复实现；
3. `TaskEngine` 的旧规则兼容、停机生命周期和偏好写入存在隐性竞态；
4. 侧边栏 fork、Workbench 重 UI 和槽位热重载仍靠兼容补丁。

结果是：包边界被拆清，旧 API 被删除，任务和规则只保留一条权威路径，Workbench 首页入口与重页面解耦，侧边栏变成仓库独立实现。

## 优化对照

| 领域 | 优化前 | 优化后 |
|---|---|---|
| 浏览器面板契约 | 消费方通过 `link:../workbench`、源码路径映射和 CI 预构建取契约 | 独立 `@free-lzj/dsh-workbench-contract` 库包，消费方使用普通 workspace 依赖 |
| Host HTTP | 每个包复制 same-origin、mutation、body 和响应逻辑 | 独立 `@free-lzj/dsh-host-http` 库包；各包保留自己的 header、上限和文案 |
| 决策引擎 | 旧 `DecisionEngine` 与新 `TaskEngine` 并存，文档仍提旧 API | 删除旧引擎、旧 run/pending store 和列表式规则编辑 API；`TaskEngine` 是唯一运行时 |
| 旧规则迁移 | `rules.yml` 与 flow 双读，迁移函数没有接入生产启动路径 | 启动时一次性迁移；保留备份、幂等标记和旧夹具测试；日常读路径只认 flow |
| 任务引擎生命周期 | `stop()` 后未完成的启动仍可能安装 watcher/timer | 增加生命周期代际、await 后失效检查、规则防抖 timer 清理 |
| Workbench 偏好 | 多个设置修改各自覆盖整份 `prefs.json`，写失败仍返回成功 | `await ready` 后的串行事务；写盘成功才提交内存；失败回滚并拒绝 |
| 通知渠道配置 | schema 枚举内置实现，扩展渠道无法进入 Loader 配置 | schema 接受动态字符串 id；注册表过滤未知 id 并告警一次 |
| 工作树删除 | 所有路径无条件 lower-case，POSIX 上可能命中错误 checkout | 用真实路径比较，仅 Windows 折叠大小写；补平台回归测试 |
| 侧边栏 fork | 复制 DSH 的整包内部组件，并声明跟随整段上游版本 | 目录改为本仓库自有 `workspace/`；精确固定 DSH 契约版本；README 明确独立维护 |
| Workbench 客户端 | 入口直接打包规则/看板重依赖；槽位靠递减 priority 掩盖残留 | 轻入口 + 独立 `client.flow-pages.js`；稳定 owner + 显式 disposer |
| 测试与构建 | 特殊构建顺序、契约消费受产物存在性影响 | `pnpm -r run build` 按依赖拓扑执行；干净 `lib/` 状态下可验 |

## 当前架构图

**系统分层与包边界**

draw.io 源文件：[`images/src/current-system-architecture.xml`](images/src/current-system-architecture.xml)

![当前系统架构](images/current-system-architecture.png)

**功能地图**

draw.io 源文件：[`images/src/current-functional-map.xml`](images/src/current-functional-map.xml)

![当前功能地图](images/current-functional-map.png)

**任务执行链**

draw.io 源文件：[`images/src/current-task-execution-flow.xml`](images/src/current-task-execution-flow.xml)

![任务执行链](images/current-task-execution-flow.png)

## 关键结构变化

### 1. 三个共享库，三个不同边界

- `@free-lzj/dsh-decision`：领域无关的任务/流程图内核，Host 和连接器使用。
- `@free-lzj/dsh-workbench-contract`：浏览器面板适配契约，零运行时外部依赖。
- `@free-lzj/dsh-host-http`：Host 路由安全边界，只有 Node HTTP 类型和纯函数。

三者都没有 Loader 行，不进入 `dsh plugin add` 的插件清单。插件只依赖需要的库，不把工作台实现拖进自己的编译单元。

### 2. 一个事件，一条任务链

```text
connector.emit(event)
  → TaskEngine.emit
  → trigger + dedupe
  → optional classify
  → flow/rule
  → action ports
  → Task / TaskNode
  → Workbench board / runs / notifications
```

核心不保存领域条件，不直接调用 IMAP、会话或脚本；这些都由连接器和端口提供。工作台只负责组合服务、投影状态和让人处理结果。

### 3. 持久化只有一个方向

- Workbench 偏好走串行事务，成功写盘后才发布内存状态；
- 旧规则在启动阶段迁移，先备份再写 flow，并记录 `rules-migrated.json`；
- 删除 API 后同时清理旧 `lib/types`，避免发布包继续暴露旧声明；
- 执行体隐藏集合是侧边栏隐藏的唯一来源，不从台账行临时猜测。

### 4. 浏览器重页面与生命周期

Workbench 入口保持自包含轻量；规则/看板页面只在需要时通过 `require.async('./client.flow-pages.js')` 加载。Workbench 自己的 slot 以及 `workbench-contract` 为消费方提供的 slot 都使用稳定 owner，重载时先释放旧 disposer，旧 fiber 晚卸载不会误删新注册。

## 验证结果

本轮最终在当前工作区执行：

```sh
pnpm run typecheck
pnpm run build
pnpm run test
pnpm run version:check
git diff --check
```

结果：

- `typecheck`：通过；
- `build`：通过；
- `test`：179 个测试文件，2067 个测试通过，2 个既有跳过；
- `version:check`：10 个包与根 README 包表一致；
- `git diff --check`：通过，仅有既有 CRLF 提示；
- Workbench 真实第二实例：首页不请求 `client.flow-pages.js`，切到“事件流”后才请求，看板能显示真实任务数据，浏览器控制台 0 error / 0 warning；
- Workbench 入口产物约 254 KB，重页面产物约 825 KB。

## 仍要注意

- `workspace-sidebar` 现在是独立实现，DSH 升级时必须显式更新精确 peer 和契约测试；不要假设它会自动跟随上游。
- Workbench 的规则页真实数据验收仍受 `/dsh-workbench/rules/state`、`/dsh-workbench/rules/runs` 在本地实例中响应不稳定的影响；组件和路由测试通过不等于真实宿主路由已验收。
- `client.flow-pages.js` 首次打开仍有约 825 KB 下载成本；这是当前 module-table 不支持静态预取时的取舍。
- 根测试仍关闭文件级并行，主要受 React Flow 时序测试影响；这是后续独立测试架构优化项。
- 本轮没有提交 Git、没有修改版本号、没有发布 npm；发布前需要按破坏性变更处理旧 API 删除和包版本。

## 相关文档

- [当前架构](architecture.md)
- [本地开发](development.md)
- [故障排查](troubleshooting.md)
- [设计质量与数据演进](../rules/design-quality.md)
- [设计模式与扩展点](../rules/design-patterns.md)
