# @free-lzj/dsh-browser-use

用 `@` 提一个**你自己浏览器里已经开着的标签页**，然后让 agent 读它、点它、填它、上传下载、看控制台和网络。

不是新开一个干净窗口，也不是截图：BrowserSkill 的扩展跑在你原来的浏览器配置里，带着你已有的登录态和 cookie。

会话只锚定你最近聚焦的那个普通窗口：**不新开窗口**、不抢焦点、也不会先弹一个空白页。真正需要页面时，工具才在这个窗口里新建一个**后台**标签页——没有「agent 自己的窗口」这种东西。

装这一个插件就够了——**不需要再装 `browser-skill` 技能**，它的能力、工具和操作规范都在包里。

## 它给 dsh 添三样东西

**一、`@` 菜单里的「浏览器」组（排在最前）**

列出你窗口里的所有标签页（当前激活的排前面，每行带站点与路径），选中插入原子提及。

Chrome 和 Edge 同时开着也一起列：**每个浏览器一段**，按浏览器连上来的先后排序（标题就是 `Chrome`、`Edge`）。BrowserSkill 一个会话只能驱动一个浏览器，所以插件给每个浏览器各起一个会话，`@` 出来的引用各自带对的那个。某个浏览器没有普通标签页时那一段不出现。

```text
@[AI场景设置](dsh-browser:299872373#owfy)
```

`#` 前面是标签页 id，`#` 后面是插件已经起好的 BrowserSkill 会话。agent 拿到它就
`borrow` 这一页，**不会再起一个会话、开一个新窗口**。

**二、BrowserSkill 的全部工具**

以 `mcp__browser-skill__*` 前缀注册，六个工具覆盖它的完整动作集：

| 工具 | 能干什么 |
|---|---|
| `bsk_session` | 起 / 停会话，`sync` 拿当前页面的语义结构和 `context_id` |
| `bsk_page` | 导航、刷新、前进后退、等待导航或元素 |
| `bsk_inspect` | `observe` / `snapshot` / `get-html` / `console` / `network` / `extract` |
| `bsk_interact` | 点击、填表、按键、下拉、悬停、拖拽、滚轮、焦点、上传 |
| `bsk_tabs` | 列出 / 新建 / 选中 / 关闭 / 借用 / 归还标签页 |
| `bsk_assist` | 请求用户帮忙（登录、验证码、支付确认）、处理原生对话框 |

还随包注册一个 `browser-use` 技能，讲清观察层次、引用失效、借用边界、换人接手的时机——这些原本是单独的 `browser-skill` 技能在教模型的事。

**三、两个「另开一个浏览器」的宿主工具**

| 工具 | 能干什么 |
|---|---|
| `browser_profile_open` | 拉起一个独立的浏览器实例：自己的 `--user-data-dir`、自动带本插件自带的扩展。默认临时（关掉即删），也可 `profile: "persistent"` + `name` 长期复用 |
| `browser_profile_close` | 按 `instance_id` 或 `pid` 关掉它，临时目录一并删掉（删不掉会如实报 `profile_removed: false`） |

它们只负责「起/停浏览器」，把会话挂上去仍然走 `bsk_session` 的 `start`（`browser: <instance_id>`）。

## 装之前

两样东西：`bsk` 运行时，和**本插件自带的浏览器扩展**。

```sh
bsk status      # 要能看到 browsers connected 1
```

扩展是 `vendor/browser-skill` 那份 fork 的构建产物（`packages/browser-use/extension/`），**随插件一起发布**，Host 每次启动检查一次：目录里缺失或版本对不上，就把它解压到 `~/.bsk/extension-fork`（Windows 上是 `C:\Users\<你>\.bsk\extension-fork`）；已经是最新版本则一个字节都不动。

但「装了插件」对浏览器不成立：解压出来的目录得在浏览器里手动加载一次（之后一直在）。

1. 地址栏打开 `edge://extensions`（Chrome 用 `chrome://extensions`）；
2. 打开「开发人员模式」；
3. 点「加载解压缩的扩展」，选目录 `~/.bsk/extension-fork`；
4. 装过商店版 BrowserSkill 扩展的先停用或移除——两个同时启用会抢同一个连接。

插件升级后如果扩展版本变了，Host 会把新构建写进同一个目录；在扩展列表里点一下「重新加载」，或者重启浏览器。

`bsk` 是这个插件的运行时（见文末声明）。缺了 `bsk`、或者扩展没加载，插件照常加载，只是没有浏览器工具——`@` 提及和技能仍在。

**缺什么，失败会自己说清**：`@` 菜单会显示一行「浏览器不可用」加 `bsk` 给出的原因；模型调浏览器工具失败时，工具回执里会追加同一套加载步骤（不再只是一段看不懂的 JSON），agent 可以直接把它转述给你，落点就是上面那个已经解压好的目录。

`bsk` 本身不随包分发，也不由插件安装——它不是独立分发的可执行文件，是 BrowserSkill 那套东西的一部分，装法跟着它走。插件只负责把关的就是这份自带扩展放到你机器上。

## 安装

```sh
dsh plugin --profile web add @free-lzj/dsh-browser-use
```

或者从本仓库用 overlay 起一个第二实例看效果（不写进用户的 profile）：

```sh
pnpm run build
dsh --profile web --patch examples/browser-use.cordis.yml --port 0 --no-open
```

## 配置

没有配置页，只有五个环境变量：

| 名字 | 默认 | 说明 |
|---|---|---|
| `DSH_BSK_PATH` | `bsk` | `bsk` 可执行文件。机器上有多个 `bsk`（旧的全局安装）时用它点明是哪一个 |
| `DSH_BROWSER_USE_EXTENSION_DIR` | `~/.bsk/extension-fork` | 自带扩展解压到哪。机器上已经有别处的一份时用它指过去，插件不会另建一份 |
| `BSK_AUTO_UPDATE` | 未设置时由插件补 `off` | `bsk` 自己的自动更新开关。插件拉起 `bsk` 时若你没设过它会补上 `off`，免得它悄悄升到与扩展不兼容的协议世代；想恢复自动更新就设 `on` |
| `BSK_SCOPE` | 未设置时由插件补 `dsh-host-<Host pid>` | 这个 Host 的 `bsk mcp` 子进程共用的 caller scope 名。`@` 菜单和模型的浏览器工具是两个子进程，靠同一个 scope 落在同一个 BrowserSkill 会话上；不设就按 Host 进程 pid 生成，同一台机器上多开 Host 互不干扰。要自己隔离（比如同样几个窗口分给两拨 agent）就显式设一个名字 |
| `BSK_DAEMON_IDLE` | 未设置时由插件补 `12h` | daemon 在「没有浏览器、也没有会话」时能空转多久才退场。`bsk` 自己默认 `10m`——关掉浏览器去开个会，回来 daemon 已经不在，下一次工具调用只能等冷启动，在对子进程有约束的宿主里则会直接失败。插件拉起 `bsk` 时补成 `12h`（够一个工作日）；要保持上游的短窗口就显式设，例如 `10m` |

## 怎么用

1. 输入框打 `@`，在「浏览器」里挑一行（打字同时过滤标题和 URL）。
2. 回车插入提及，然后说要干什么。
3. agent 直接 `bsk_tabs` 用 `borrow` 接管这一页，然后 `bsk_session` 的 `sync` 观察、
   `bsk_interact` 操作。

**borrow 是就地接管，不是搬运。** 页面留在你原来的窗口和标签位置，不复制、不换页；
agent 和自己的会话共享这个标签页，你能同时看见和操作。会话结束只放开控制，页面留在原处。

没 `@` 也能用：直接说「看看我浏览器里那个 Jira 页面」，它会 `bsk_tabs` 列出来再挑；要打开新页面时，它在你那个窗口里开后台标签页，不会另起窗口。

## 另开一个独立浏览器（临时 profile）

上面说的都是「在你正在用的那个窗口里干活」。有时候正相反：需要一个**干净**的浏览器——没有你的登录态、没有你的扩展、跑废了直接扔掉。这时用两个宿主工具：

1. `browser_profile_open` 拉起一个独立实例（默认 Edge，可传 `channel` 选 `chrome` / `chromium`、`url` 定初始页），拿到 `instance_id`；
2. `bsk_session` 的 `start` 带 `browser: <instance_id>` 把会话挂到这个实例；
3. 之后的 `bsk_page` / `bsk_inspect` / `bsk_interact` / `bsk_tabs` 全控制这个实例，你自己的窗口和登录态一点都不受影响；
4. 结束先 `bsk_session` 的 `stop`，再 `browser_profile_close`（传 `instance_id` 或 `pid`）。

默认是**临时 profile**：目录在系统临时目录下，关掉浏览器时连目录一起删。要长期复用的（比如登录一次以后一直用），传 `profile: "persistent"` 和 `name`，目录固定在 `~/.bsk/profiles/<name>`，`browser_profile_close` 也不会删。

拉起时用的扩展就是本插件自带那份（`--load-extension` 指过去），所以**不需要在新 profile 里再装一次**。

**Chrome 137 起这条路径走不通**：品牌版 Chrome 已移除 `--load-extension`（实测 Chrome 157 会静默忽略它，扩展永远不会连上 daemon，30 秒后报超时），所以 `channel: "chrome"` 只对 Chrome ≤136 或 Chrome for Testing 有效；本机要用请走默认的 Edge 通道。

## 为什么不用官方的 browser-use provider

dsh 有一套 `ctx.browserUse` 单槽 provider 机制，官方两个实现（Chrome DevTools MCP、Playwright MCP）都走 `@deepseek-ai/dsh-experimental-browser-use-runtime` 的 `mountSessionMcp`。

那个运行时包**不随 dsh 分发**，而且它的 `dsh-scope` / `dsh-mcp-client` 依赖一旦被装进 profile 就会和 dsh 自带的那份并存，作用域标记对不上，第二个 Agent 创建会失败。所以这里直接挂 `@deepseek-ai/dsh-mcp-client`（dsh 自带），代价是**整个 Host 一个 MCP 服务器**而不是每 Session 一个：

- 好处：任何会话都能用浏览器，资源也只有一份；
- 代价：两个会话同时驱动浏览器时共用同一个 BrowserSkill 会话（同一个用户窗口锚点）。一个人在一个对话里干活时没有区别。

## 加一类新的可 @ 的东西

`@` 本身属于 dsh：`dsh-client-ui-input-trigger` 拥有菜单，`dsh-client-ui-reference` 往里注册了文件与对话。本包注册第二个 source，所以「加一类东西」在 Host 侧只意味着写一个 provider：

```ts
export interface MentionProvider {
  readonly id: string
  readonly label: string
  candidates(query: string, signal: AbortSignal): Promise<readonly MentionItem[]>
}
```

`src/browser-mention.ts` 是唯一的实现，`src/index.ts` 里一行 `registry.register(...)`。路由、工具、浏览器半边都不认识「浏览器」这三个字。

## 已知限制

- **`@` 分组标题只有中英两份**：将来的新 provider 没配翻译时用它在 Host 侧给的 `label`，不会空着，但也不跟界面语言切换。
- **图标借用 `session` 字形**：`ui-primitives` 里还没有专门的窗口图标。
- **不做上下文注入**：选中的标签页不会自动把内容塞进上下文，agent 得自己 `observe` 一次。
- **`bsk` 会话归 BrowserSkill 管**：插件的 `@` 侧按浏览器维持常驻 bsk 会话用来列标签页（两个浏览器就是两个会话，`bsk session list` 里形如 `dsh-mention:chrome`、`dsh-mention:edge`），dsh 正常退出会停掉；进程被强杀时会留在 `bsk session list` 里，需要手动 `bsk session stop <id>`。
- **要装本仓库 fork 过的扩展**：就地接管、不新开窗口、不在用户窗口里留空白页这些行为都在 `vendor/browser-skill` 的 fork 里，商店版装上仍是老行为。随包分发的是 fork 的构建产物，加载步骤见上面「装之前」，构建细节与已知问题见 [docs/browser-skill-fork.md](../../docs/browser-skill-fork.md)。
- **扩展只认 `bsk` 的 2.x 世代**：随包分发的扩展是上游 protocol 2.0（`dsh-plugin-v0.6.0`）的 fork，与 1.x / 3.x 的 `bsk` 都不握手。插件拉起 `bsk` 时会替你补上 `BSK_AUTO_UPDATE=off`（显式设过就尊重你的设置），常规路径不会被自动更新换掉；真出现跨世代（你手动设为 `on`，或 daemon 由终端里别的 `bsk` 拉起），启动日志与工具失败回执会说明版本世代不符并给出修法（升级 `bsk` 到 2.x，或用 `DSH_BSK_PATH` 指回 2.x 的可执行文件）。
- **写动作导致整页跳转时回执是 `committed`**：点一个普通链接把页面跳走，回执是 `permission_denied / reason: control_context_invalid` 加 `effect_state: committed`——意思是**动作已经生效、页面已经换掉**，旧的 `@eN` 作废。不重放，先 `sync` 拿新页面的引用再继续。导航还在路上（比如服务端 5 秒才响应）时仍会是 `effect_state: unknown`：那一刻确实不知道，等页面落定后 `sync` 即可。
- **只列用户窗口**：没有独立的 Agent 窗口，会话锚定你最近聚焦的那个普通窗口；`scope: agent` 只表示「这条会话在控制」，不是另一个窗口。要独立环境请用 `browser_profile_open` 另开一个实例（见上）。
- **临时 profile 会占用磁盘**：临时目录在浏览器被关掉时才删；Host 被强杀时可能留下 `dsh-bsk-profile-*` 目录，`browser_profile_close` 传 `pid` 可以补关掉。

## 第三方声明

**`src/` 与 `tests/` 下的代码都是为这个插件新写的**；dsh 那些 `@deepseek-ai/dsh-*` 包是 peer dependency（运行时提供，未复制）。

随包分发的还有一样**第三方构建产物**：`extension/` 是本仓库 [vendor/browser-skill](../../vendor/browser-skill) fork（上游 [Tencent/BrowserSkill](https://github.com/Tencent/BrowserSkill)，tag `dsh-plugin-v0.6.0`，commit `84e3a24`，protocol 2.0）的 wxt 构建结果（未压缩的 MV3 扩展，约 5 MB），进包是为了「装一个插件就够」。它不是本仓库的源码：上游以 MIT 发布（`Copyright (c) 2026 Tencent`），许可全文随包附在 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)；本仓库对它做过修改（会话就地接管用户窗口里的标签页，不新建 Agent Window），被改文件清单见 [vendor/browser-skill/FORK.md](../../vendor/browser-skill/FORK.md) 与 [docs/browser-skill-fork.md](../../docs/browser-skill-fork.md)。

它依赖和参考的外部东西是这些：

| 名称 | 关系 | 说明 |
|---|---|---|
| **BrowserSkill / `bsk`** | 运行时依赖，**未随包分发** | 用户本机自行安装的第三方 CLI（与扩展同属上游 Tencent/BrowserSkill 仓库，MIT）。本包通过 `bsk mcp`（stdio）调用它，工具定义与工具描述都由它运行时提供，本包只转发 |
| `browser-skill` 技能 | 能力与操作规范的参考 | 本包的 `src/skill.ts` 是按 `bsk` 的公开 CLI 契约与这套技能的**行为规范**重写的说明文，不是其原文的复制；不随包含其文件 |
| `extension/`（随包分发） | 第三方构建产物 | `vendor/browser-skill` fork 的构建输出，见上方说明 |
| MCP 协议 / Model Context Protocol | 协议 | 工具以标准 MCP 暴露，无代码内嵌 |
