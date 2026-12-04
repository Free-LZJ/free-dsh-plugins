# @free-lzj/dsh-host-http

**库，不是插件。** DSH 插件在 `webServer` 旁自行注册 Host 路由时共用的一组 HTTP 边界：same-origin 判断、mutation header + JSON content-type 检查、有上限的 JSON body 读取与 JSON 响应。`agent-import`、`backlog`、`browser-use`、`mail`、`workbench` 与 `worktree` 依赖它。

它没有 `apply`、没有浏览器半边、没有 Loader 行，所以**不能 `dsh plugin add`**。消费方把它写成普通 workspace 依赖；各包继续拥有自己的 mutation header、body 上限与错误文案。

## 安装与使用

```ts
import {
  isMutationRequest,
  isSameOrigin,
  readJsonBody,
  respondJson,
} from '@free-lzj/dsh-host-http'

if (!isSameOrigin(req) || !isMutationRequest(req, 'x-dsh-example')) {
  respondJson(res, 403, { error: 'forbidden' })
  return
}

const body = await readJsonBody(req, { maxBytes: 16 * 1024 })
```

`readJsonBody` 支持两种既有仓库约定：空 body 作为 `undefined`，或作为 400 `request body must be JSON`；也支持保留各包自己的 invalid/too-large/read-error 文案。`respondJson` 固定 `application/json; charset=utf-8`、`cache-control: no-store` 与 content length。

## 已知限制

- 这是库，不是插件，不会出现在插件市场或 profile 的 Loader 行中。
- 它不注册路由、不读 DSH 服务，也不提供浏览器半边；路由生命周期仍归各插件。
- Node `IncomingMessage`/`ServerResponse` 是唯一运行时边界，不适用于浏览器侧代码。
