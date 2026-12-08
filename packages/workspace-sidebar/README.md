# @free-lzj/dsh-workspace-sidebar

**用本仓库独立实现的「工作区 / 会话」浏览区接管侧边栏，让工作台能决定哪些会话不在这里出现。**

装 [`@free-lzj/dsh-workbench`](https://github.com/Free-LZJ/free-dsh-plugins/tree/main/packages/workbench) 之后，工作台派出去的会话会在侧边栏里和工作台自己的「执行体」页各出现一次。这个包把侧边栏那一块换成自己的实现：仍然按工作区分组、可搜索、可折叠、能新建会话、能打开会话，但**工作台标记为隐藏的会话与工作区不再渲染**——它们只在工作台的执行体页里。

不装它时一切照旧：侧边栏由 DSH 内置组件渲染，工作台的隐藏标记没有人读。

## 为什么是「接管」而不是「过滤」

DSH 的内置浏览区由 `WorkspaceBrowser` 渲染，数据走渲染器的全局 hooks（`useSessions` / `useWorkspaces`），组件 props 里**没有**数据可过滤，`provideRoot` 也不允许覆盖同名 hook。所以本包在 `sidebar.workspaces` 槽里以 `priority: -1` 注册自己的组件，遮蔽内置那一个：

- DSH 的入口注册在默认优先级 0，同一 cell 里**优先级最低者渲染**，不同优先级不报错；
- 本包被禁用或卸载时，遮蔽消失，DSH 的组件自动回来，不会留下一个空的侧边栏。

组件源码在 `src/client/workspace/`，是**由本仓库维护的独立实现**，不把跟随 DSH 内置 `WorkspaceBrowser` 的版本作为设计目标。排序、拖拽（半区判定、末尾追加、同父约束、跨父冒泡）、水位线、pin、hover 卡片、右键菜单、行级插槽、「所有工作区」弹窗、工作区的重命名/删除都由本仓库自己负责。

它只消费 DSH 提供并经契约测试固定的 slot、store、hooks 与动作 API。工作台与 dsh-sidenote 的隐藏过滤、侧边对话三档开关、默认手动排序与工作区树分段排序、四档会话状态点（运行中呼吸/待确认/未读/已完成）与组头状态点、单列状态筛选铺满侧栏，以及独立持久化 key，都由本包实现和维护。

## DSH 契约与版本边界

本包当前按 DSH `0.2.2-rc.5` 的 `sidebar.workspaces` 与相关客户端 API 独立实现并验证。`peerDependencies` 中所有 `@deepseek-ai/dsh-*` 都精确钉在该版本，不声明跨预发布系列的隐含兼容。升级 DSH 时必须显式复核 slot/API 契约、更新实现和契约测试，而不是把本包当作可自动跟随上游的副本。

## 安装

```sh
# Web
dsh plugin --profile web add @free-lzj/dsh-workspace-sidebar

# 桌面端
dsh plugin --profile desktop add @free-lzj/dsh-workspace-sidebar
```

装完**重启一次 dsh**（Host 半边是启动时加载的 JS）。改浏览器半边刷新页面即可。

<details>
<summary>从本仓库安装（改本包时才需要）</summary>

```sh
pnpm install
pnpm --filter @free-lzj/dsh-workspace-sidebar run build

dsh plugin --profile desktop add "<本仓库绝对路径>/packages/workspace-sidebar"
```

</details>

本包自带 `dsh.bundle`，`dsh plugin add` 已经插入 `workspace-sidebar` 这一行，所以 profile 补丁里**不用也不要**再手写同 id 的 `- insert:`（同一个 id 两行 → 插件市场预检报 `duplicate loader entry id` 并回滚安装）。

## 隐藏是怎么传过来的

隐藏集合不是本包自己决定的，也不写本包自己的文件：

1. 工作台把「这一行要隐藏」记在自己的台账里（`$DSH_HOME/dsh-workbench/runs.json`）；
2. 工作台的 `/dsh-workbench/state` 会带上 `hiddenSessionIds` 与 `hiddenWorkspaceIds`；
3. 本包订阅 `/dsh-workbench/events`（SSE 的 `state` 事件），并每 30 秒轮询 `/dsh-workbench/state` 兜底；
4. 组件把两个集合从分组里剔掉——被隐藏**工作区**的成员也会一起剔掉，不会漏进「未分组」。

工作台没装、没起、或那条路由 404 时，本包按「没有任何隐藏」处理：侧边栏照常显示，不会因为一个可选依赖挂掉而变空。

## 侧边对话（dsh-sidenote）

侧聊是 dsh-sidenote 从主会话 fork 出来的**真实会话**，宿主的会话列表本身不区分它。DSH 内置侧边栏看不到它们，是因为 dsh-sidenote 在运行时把内置 `sidebar.workspaces` 组件的 `useSessions` 换成了过滤版；本包渲染的是自己的组件，那层改写落不到，所以本包自己读同一份记录：

- dsh-sidenote 把要藏的 id 写在 `localStorage['dsh-sidenote:side-sessions:v1']`（形如 `{ "ids": ["…"] }`），只在集合变大时写；
- 本包读这个 key，`storage` 事件负责其它标签页、1 秒轮询负责本标签页；
- 「展示方式 → 侧边对话」有三档：不显示（默认）、显示、只看侧边对话；切走再切回来仍然是同一份记录，不需要重新藏一遍；
- 这一组选项只在装了 dsh-sidenote 时出现：没装就没有侧聊可言，列表按普通会话显示，`localStorage` 里遗留的「只看」也不会把列表清空（判断依据是 dsh-sidenote 加载时注册的 `settings.section` 条目）。

「保存为正式会话」不受影响：dsh-sidenote 是另 fork 一个**新**会话 id 再打开它，新 id 从来不在那份记录里，所以本包照常显示它。

## 这一块里有什么

| 能力 | 说明 |
|---|---|
| 展示形式 | 右上角「展示方式」里三选一：按工作区、工作区树、单列；默认「按工作区」，选择记在 `localStorage`（`dsh.workspace-sidebar.view.v2`，和 DSH 的 key 分开，两边不互相盖） |
| 归档过滤 | 同一个菜单里三选一：不显示归档、显示归档、只看归档；默认不显示 |
| 排序 | 同一个菜单里二选一：手动排序（默认）、最近更新。手动排序按本包记住的手序显示（会话按工作区记在本包的视图账本里，随 `dsh.workspace-sidebar.view.v2` 落盘；工作区用宿主的 `workspaceIds`），拖拽改的就是这份手序；切到「最近更新」只是换一种排法，**不会清掉手序，切回「手动排序」还是拖过的顺序**。手序里还没出现过的会话（工作台 `open_session`、agent、别的窗口建出来的）按最近更新时间排在这份手序之前，不落到末尾；只有实际停在当前工作区的草稿会话会临时提到最前。最近更新按活动时间排 |
| 状态筛选 | 「单列」模式顶部有四档：全部（默认）/ 进行中 / 未读 / 已完成。四档等分侧栏宽度，侧栏变宽变窄都跟着铺满。归档行不参与筛选（它在原位灰显，筛掉会显得记录丢了）。选择随视图设置一起存在 `dsh.workspace-sidebar.view.v2` |
| 侧边对话 | 装了 dsh-sidenote 时同一菜单里三选一：不显示侧边对话（默认）、显示侧边对话、只看侧边对话；没装则不出现这一组。见下一节 |
| 按工作区分组 | 顺序取工作台自己的排列；没有归属的会话进「未分组」 |
| 工作区树 | 工作区目录互为祖先关系时按最长前缀挂到父目录下，逐层缩进；**子工作区嵌在父目录下面、不占根层的位置**，根层只列没有父的目录。每一层都按宿主 `workspaceIds` 的顺序排列，不把文件夹行单独提到前面；同一父下可以拖动换到这一层的任意位置 |
| 水位线 | 每个工作区默认显示 5 行，「再显示 10 个」往上加；搜索时不折叠 |
| 组头指示 | 组名前的圆点汇总组内状态：有会话在等你输入（审批 / 计划待审 / 等待回答）就琥珀色呼吸（优先于其余两态），否则有会话在跑就主色呼吸，否则有未读就亮绿点；组折叠着也看得见 |
| 置顶 | 行菜单可置顶 / 取消置顶，置顶行排在同组最前；状态取宿主的 `pinnedSessionIds` |
| 拖拽排序 | 会话在工作区内拖动改手序（写本包的视图账本，随 `dsh.workspace-sidebar.view.v2` 落盘），工作区拖动改排列（调宿主的 `insertSessionBefore` / `insertWorkspaceBefore`）。落点按被悬停行的上下半区决定插到它前面还是后面，拖到末尾就是追加；工作区只能在与自己同父的工作区之间换位，落在别的仓库内部时交给外层祖先接收；同一层里拖到哪就落在哪，文件夹行（有下级的目录）与普通目录一视同仁，不会被渲染顺序盖回去；会话归属由它所在目录决定，跨工作区拖会话会被拦下并提示。在「最近更新」下拖会话会自动切回「手动排序」并应用这次拖动，工作区组顺序始终按宿主的 `workspaceIds`，所以两种排序下拖工作区都立即生效。单列没有全局会话顺序可写，在这一列拖动会提示切到「按工作区」 |
| 搜索 | 输入即本地过滤（标题与目录）；同时以 250ms 防抖问宿主全文搜索，命中带片段、点开即打开会话，还会有「还有更多命中」提示 |
| 折叠 | 每个工作区可折叠，折叠状态记在 `localStorage`（`dsh.workspace-sidebar.collapsed.v1`） |
| 空会话（草稿） | 只在你正停在那条草稿上时出现，切走就隐藏；草稿本身留在会话里，在该工作区点「新建会话」会复用同一个 blank，未发送的输入还在。搜索也不把草稿翻出来 |
| 打开 / 新建 | 点行打开会话；组头与页头各有「新建会话」 |
| 行菜单 | 打开、复制会话 id、置顶 / 取消置顶、归档 / 取消归档（都走宿主的 `uiWorkspace`，不是本包自己的状态） |
| 行级插槽 | 转发 `sidebar.session.row.leading` / `trailing` / `hover` 与 `sidebar.workspaces.session.row.action`，其它插件在这些位置注册的东西照常出现 |
| 右键菜单 | 会话行与工作区行都带宿主的右键菜单触发器（`contextMenu`），菜单项由声明它的插件提供 |
| hover 卡片 | 悬停 800ms 展开：标题、目录、相对时间、宿主的 hover 插槽、运行状态；带复制 id |
| 工作区管理 | 组头菜单：新建会话、打开工作区、重命名、上移一位、删除；弹窗走宿主的 `Modal`/`Input` |
| 所有工作区 | 页头按钮打开全量工作区弹窗，点行打开该工作区或它的第一行会话 |
| 状态 | 行上的状态点分四档：运行中=主色呼吸、待确认=琥珀、未读=成功绿、已完成=中性灰半透明；所在工作区的组头也亮一颗（组内有会话在等你输入就琥珀呼吸，否则在跑就主色呼吸，否则有未读就亮绿点，折叠着也看得见）。草稿行显示「继续输入…」；相对时间每 60 秒刷新一次。已读水位记在 `localStorage`（`dsh.workspace-sidebar.read.v1`），打开会话即推进 |
| 仍然遵守宿主规则 | `origin === 'subagent'` 的会话不显示 |

## 数据边界

- **不写任何文件**：本包的 Host 半边只有一条 `GET /dsh-workspace-sidebar/health`（`{ ok: true, id: 'workspace-sidebar' }`），用来确认插件起来了；没有配置项、没有状态目录。
- **只读工作台**：`/dsh-workbench/state` 与 `/dsh-workbench/events` 都是读；要改隐藏状态去工作台的执行体页点「隐藏 / 显示」，本包不提供写入口。
- 会话与工作区的真实状态仍归宿主（`uiWorkspace` / `sessions` / `workspaces` 服务），本包不缓存它们的副本。

## 已知限制

- **侧边对话依赖 dsh-sidenote 的私有记录**：取的是 `localStorage['dsh-sidenote:side-sessions:v1']`，它换 key 或改形状时本包会退化为「不隐藏」（功能仍在，只是侧聊重新出现）；另外 dsh-sidenote 是 fork 返回后才写记录，理论上新侧聊会闪一帧。插件在场与否靠它注册的 `settings.section` 条目判断，若它哪天不再注册设置页，这一组会误判为「没装」而隐藏（过滤逻辑也随之停用，不会把会话藏错）。
- **添加工作区的内联流程取决于占位者**：页头「添加工作区」优先渲染 `sidebar.workspaces.directoryFlow` 里别人注册的目录选择流程；没人占位时退回宿主的系统目录选择器（`uiWorkspace.pickDirectory`）。
- **单列模式不看「排序」选择**：那一列没有工作区归属，宿主也没有「全局会话顺序」可写，所以单列固定按最近更新排；在这一列拖动会提示切到「按工作区」。
- **和 DSH 内置浏览器抢同一块槽**：如果另一个插件也想接管 `sidebar.workspaces`，只有优先级最低的那个会渲染；两个都写 `-1` 时槽位会报冲突，需要其中一方让位。

## License

MIT
