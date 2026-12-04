# @free-lzj/dsh-decision

**库，不是插件。** 来源无关的工作流决策内核：`TaskEngine` 读取流程图、执行任务链、保存任务与延迟动作，并通过连接器契约接入触发器、条件、动作、分类、试跑和迁移。连接器（邮件、Jira、钉钉等）依赖它；工作台（`@free-lzj/dsh-workbench`）持有唯一一份实例。

因为它没有 `apply`、没有浏览器半边、没有 Loader 行，所以**不能 `dsh plugin add`**——它是被别的插件 `import` 的普通依赖。

## 现在有什么

| 模块 | 作用 |
|---|---|
| `TaskEngine` | **唯一的决策引擎**：注册连接器，加载事件流/子工作流/单规则图，执行任务链，维护 `tasks.json`（或 `tasks.db`）与 `deferred.json`，并提供任务撤销、关闭、重开、试跑与流程图编辑 |
| `TaskConnector` | 连接器契约：触发器、动作节点、条件词表、分类计划、端口、等待探针和旧任务迁移 |
| `parseFlowFile` / `executeFlow` / `FlowNodeRegistry` | v2 流程图的解析、执行与节点注册 |
| `migrateRulesFileToFlows` | 一次性迁移：把旧 `rules.yml` 规则列表转成 v2 流程图文本 |
| `ConditionRegistry` / `ActionRegistry` / `OwnedRegistry` | 按 `kind` 注册实现；工作台内置连接器和第三方连接器走同一条注册通路 |
| `ruleMatches` | 条件匹配：组间 AND、组内 OR，按需读取正文 |
| `normalizeDecisionConfig` / `RuleVocabulary` | 运行配置收窄与连接器词表契约 |
| `runHttp` / `runMcp` / `runNotify` / `runScript` / `runSession` | 与来源无关的通用动作实现；邮件、DSH 等连接器只负责投影与端口 |
| `writeTextFile` / `readJson` / `serialWriter` | 原子写、坏 JSON 回落与串行写链 |

## 最小用法

```ts
import { TaskEngine, type TaskConnector } from '@free-lzj/dsh-decision'

const engine = new TaskEngine({ home: rulesHome })
engine.register(connector)
await engine.start()

await engine.emit({ type: 'mail.received', source: 'mail', payload })
await engine.flush()

const state = engine.view()
```

规则文件、任务记录和延迟动作都按 `home` 下的路径保存；浏览器半边不直接读它们，只通过工作台路由访问引擎。

## 迁移与兼容

- `TaskEngine` 是唯一的运行时决策引擎。旧 `DecisionEngine`、`RunStore`、`PendingStore`、到期执行内核和列表式规则读写 API 已删除，不再从包根导出。
- 启动时若发现 v1 `rules.yml`，`TaskEngine` 会先备份原文件，再通过 `migrateRulesFileToFlows` 写成 v2 流程图，并落 `rules-migrated.json` 幂等标记；迁移后的读路径只认流程图。
- v1 解析器只是迁移实现的私有依赖，不构成新的公开兼容层。
- 历史任务结构由 `TaskEngine` 自己的迁移标记与迁移函数升级；不会用“文件非空”代替幂等判断。

## 边界

- 内核不认识任何具体来源：规则里没有写 `connector` 的旧条目会迁到“未归属”图并告警，而不是猜成某个连接器。
- 一个引擎可以注册多个连接器；条件与动作的 `kind` 冲突会在注册时报告，不再静默覆盖。
- 浏览器侧类型与纯计算放在可内联的模块里，不从 Host 半边导入运行时值。

## 为什么单独一个包

决策内核原来长在 `@free-lzj/dsh-mail` 里。把连接器契约、流程执行和任务存储独立出来之后，新连接器只依赖内核、不依赖工作台，邮件也不必成为“第二个连接器的样板”。背景见 [`docs/rules-orchestration-design.md`](../../docs/rules-orchestration-design.md) 与 [`docs/requirements/feat-workbench/workbench-redesign-analysis.md`](../../docs/requirements/feat-workbench/workbench-redesign-analysis.md)。
