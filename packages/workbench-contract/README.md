# @free-lzj/dsh-workbench-contract

**库，不是插件。** 工作台与接入面板的插件共同使用的浏览器契约：面板描述、`TaskJump` 身份、`useWorkbenchPanel` 注册 helper 与 `workbenchService` 查询 helper。工作台、邮件与遗留项台账都依赖它。

它没有 `apply`、没有浏览器半边、没有 Loader 行，所以**不能 `dsh plugin add`**。消费方把自己的 workspace 依赖指向它；构建时该模块被内联，运行时不需要工作台模块出现在页面的 module table 中。

## 安装与使用

```ts
import {
  useWorkbenchPanel,
  type WorkbenchPanelDescriptor,
} from '@free-lzj/dsh-workbench-contract'
```

`useWorkbenchPanel(ctx, descriptor, fallback)` 同时完成两件事：

- 把面板注册到布局的 `main` 槽，保证工作台卡片能打开它；
- 工作台服务存在时挂上工作台面板，不存在或卸载时恢复插件自己的侧边栏入口。

面板 `id` 同时是页面级 owner。同一插件热重载后再次 `apply` 时，新一代替换先释放旧一代的 `main`、侧边栏和工作台注册，再安装自己的条目；旧 fiber 的晚清理是幂等的，不会删掉新条目。注册也不再依赖递减 `priority` 猜测加载顺序。

契约包只包含类型、常量与纯运行时 helper。构建产物没有运行时 import；`react` 只用于类型声明，并声明为可选 peer dependency。DSH 客户端包只用于本包的测试接线。

## 已知限制

- 契约在消费方打包时内联，因此修改后必须重新构建消费方；各包版本仍需自行对齐。
- 这是库，不是插件，不会出现在插件市场或 profile 的 Loader 行中。
