# @free-lzj/dsh-backlog

**跨会话的遗留项台账：让 agent 把「这件事还没完」记下来，人下次打开面板就能看到。**

一次会话跑完，往往剩下几件**必须有人动手**的事：跑完的临时目录要删、改完的页面要人验收、发现但没修的缺陷要跟进、要决定用哪个方案。这些事既不属于「现在要你看的通知」，也不该变成一条自动执行的任务——它们只是**没闭合的环**。

本包给这类事一个落盘位置、三个 agent 工具和一块面板。不装它时一切照旧：没有面板，没有工具，工作台不受影响。

## 为什么不复用工作台的通知或决策任务

| 已有的东西 | 它管的是 | 为什么不够 |
|---|---|---|
| 工作台 `raise(notice)` | **现在要你看**的事 | 状态轴是「看没看过」（new / seen / resolved）。遗留项的状态轴是「做没做完」，混在一起两边都会错 |
| `@free-lzj/dsh-decision` 的 TaskNode | 可重放的执行链（触发 → 分类 → 规则 → 动作） | 遗留项常常没有可自动执行的动作，只有一句「人来做」，硬写成任务会要求它跑通 |
| DSH 原生 `todo_write` | 当前会话的步骤清单 | 会话结束就失效，正是遗留项要跨过去的那条线 |

所以它是第四个东西：**有完成判据、跨会话存活、默认只给人看**。

## 安装

```sh
# Web
dsh plugin --profile web add @free-lzj/dsh-backlog

# 桌面端
dsh plugin --profile desktop add @free-lzj/dsh-backlog
```

装完**重启一次 dsh**（Host 半边是启动时加载的 JS）。改浏览器半边刷新页面即可。

<details>
<summary>从本仓库安装（改本包时才需要）</summary>

```sh
pnpm install
pnpm --filter @free-lzj/dsh-backlog run build

dsh plugin --profile desktop add "<本仓库绝对路径>/packages/backlog"
```

</details>

本包自带 `dsh.bundle`，`dsh plugin add` 已经插入 `backlog` 这一行，所以 profile 补丁里**不用也不要**再手写同 id 的 `- insert:`（同一个 id 两行 → 插件市场预检报 `duplicate loader entry id` 并回滚安装）。

装完工作台首页的「应用」区会多一行「遗留项」，侧边栏也会多一行（没装工作台时只有侧边栏那一行）。

## agent 怎么把事记下来

三条路，agent 走前两条：

1. **工具**（推荐）：本包注册 `backlog_add` / `backlog_list` / `backlog_close`。会话结束前 agent 自己点名要人接手的事，直接调 `backlog_add`。
2. **守则注入**：本包往系统提示里加一段 `backlog:policy`（order = `TEAM_POLICY` + 100，紧跟团队守则之后），说明什么时候该记、必须写验收判据、不要拿它替代 `todo_write` 与 `workbench_notify`、收尾前用 `backlog_list` 自查。工具和守则两条渠道都要，是因为光有工具 agent 不会想起来用，光有守则它没有地方写。
3. **面板 / 接口**：人可以在面板里手加一条；外部脚本可以打 `POST /dsh-backlog/item`（见下）。

```ts
// agent 侧的样子（参数名照工具定义）
backlog_add({
  title: '删除 .tmp/ 下的临时脚本',
  kind: 'cleanup',                       // cleanup | verify | fix | followup | decision
  acceptance: '目录里没有 .mts 文件',      // 怎么算做完；缺了这条，三个月后没人知道能不能关
  paths: '.tmp/',
  commands: 'rm -rf .tmp',               // 只展示，不执行
})
```

同一个 `dedupeKey` 再加一次会直接返回**已经存在的那一条**，不会堆两份——适合「每个会话结束时都提醒一次」这种重复触发。

## 面板里能做什么

| 操作 | 说明 |
|---|---|
| 看 | 未完成 / 已完成 / 全部三个页签；Host 给出的规范顺序是未完成按记录时间正序、已完成按关闭时间倒序 |
| 排序 | 等待最久（默认，即 Host 顺序）/ 最新创建 / 最近更新。未完成永远排在已完成之前：`全部` 页签是为了核对台账，把做完的条目混进未完成的中间反而挡住要看的东西 |
| 分组 | 不分组（默认）/ 按工作区 / 按来源会话 / 按类型。组按组内等待最久的那条排，组内沿用所选排序 |
| 加 | 选类型、写标题、写验收判据（回车加入，Shift+回车换行） |
| 勾完成 / 丢弃 | 勾上 = 记完（`done`），丢弃 = 决定不做（`dropped`）；两者都算闭合，区别在 `closedBy` 与备注 |
| 重开 | 关掉的可以再打开，重新回到未完成列表 |
| 复制路径与命令 | 路径、命令是**按钮**，点一下复制到剪贴板——本包不执行任何命令 |

## 数据边界

- **一个文件**：`$DSH_HOME/dsh-backlog/backlog.json`，模式 `0600`，临时文件 + rename 落盘，形状 `{ "version": 1, "items": [...] }`。
- **两条路由**：`GET /dsh-backlog/state`（读）与 `POST /dsh-backlog/item`（写，`op` = `add` / `close` / `reopen` / `update`）。写要带 `x-dsh-backlog: 1` 与 `content-type: application/json`，且必须是同源请求；跨源读也会被拒。body 上限 16 KB。
- **一处串行**：所有编辑在同一个队列里「读最新文档 → 算下一条 → 写盘 → 换内存快照」。两个写同时到达（一个工具、一个点击）不会互相覆盖。
- **上限**：500 条。超了只淘汰**最老的已完成项**，未完成的一条都不丢。
- **工作区是读活的**：分组与详情里显示的工作区来自宿主的 `workspaceRegistry`（当前进程的实时状态），不写进 `backlog.json`。工作区改名或移动后，刷新面板即生效，台账不用迁移。
- **排序与分组是本页的偏好**：两者都存在浏览器 `localStorage`（`dsh-backlog.view`），换浏览器或清掉站点数据就回到默认。Host 只提供一种规范顺序，写响应用它、`GET` 也用它，所以面板先画的写响应和随后的轮询不会互相翻转。
- **不做的事**：不执行命令、不删文件、不调宿主的会话服务。它只记「要做」，做仍然是人的事。

## 已知限制

- **面板每 15 秒轮询一次** `/dsh-backlog/state`（没人看的时候不轮询）。agent 刚记下的一条，最坏要等一个轮询周期才出现在面板上；本页自己写的立刻可见。
- **没有通知**：记下来不会弹窗。要「现在就得看」请用工作台的通知（`workbench_notify`）；本包管的是「以后要记得」。
- **没有指派与截止时间**：单机单人的台账，不区分谁来做。要多人的分工，那是任务系统的事。
- **工作台缺席时只有侧边栏一行**：面板仍是完整功能，只是不在工作台的「应用」区里。

## License

MIT
