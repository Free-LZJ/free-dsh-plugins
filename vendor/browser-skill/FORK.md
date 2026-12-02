# 这是 fork，不是上游原文

本目录是 [Tencent/BrowserSkill](https://github.com/Tencent/BrowserSkill) 在
`dsh-plugin-v0.6.0`（提交 `84e3a24`，protocol **2.0**）上的 fork，服务于
[`packages/browser-use`](../../packages/browser-use/README.md)。

**别把它当日志或上游快照读：** 这里的扩展行为与上游不同（会话就地接管用户窗口里的
标签页，不新建 Agent Window），`README.md` / `README.zh-CN.md` 仍是上游原文，描述的是
上游行为而不是这里的实际行为。

| 项 | 值 |
|---|---|
| 上游 | https://github.com/Tencent/BrowserSkill |
| 基线 tag | `dsh-plugin-v0.6.0` |
| 基线 commit | `84e3a24` |
| 协议版本 | 2.0（`crates/` 是上游原文，未改；本仓库不构建 Rust，也不需要替换用户的 `bsk.exe`） |
| 扩展版本 | `apps/extension/package.json` 的 `0.6.0`（与上游 tag 一致；Host 靠 manifest 版本判断要不要刷新已部署的副本） |
| 许可 | MIT，`Copyright (c) 2026 Tencent`，全文见本目录 `LICENSE` |

## 改了什么

fork 自有改动集中在窗口模型、借用语义和对应的测试上：13 个扩展源码/配置文件，
外加 15 个测试文件跟随语义改断言。完整清单与逐文件说明见
[docs/browser-skill-fork.md](../../docs/browser-skill-fork.md)，要点：

- `session start` 不再新建 Agent Window，只锚定用户最近聚焦的普通窗口
  （`SessionManager.start` + `AgentWindowApi.findAnchorWindow`）；
- 第一个需要页面的动作才在用户窗口里建**后台**标签页（`createControlledTaskTab`）；
- `tab borrow` / `tab return` 就地生效，不 `chrome.tabs.move`
  （`BORROW_IN_PLACE`、`adoptUserWindow`）；
- 控制权是标签页级的，受控页可以跨窗口（点击派生弹窗），`session stop` 不关用户窗口；
- 借用确认默认关闭（`confirmTabBorrow: false`）。

上游 0.6.0 的两处扩展侧修复（Chrome 157+ 原生输入时钟回退、帧回复预算 3000ms）已经
在这份基座里，不再单独移植。

## 怎么同步上游

不要 `git pull` 覆盖这里。上游每次升 protocol 都会重写扩展，正确做法是按基线 tag 重新
clone 一份，再把上面这些改动重放过去（2005 行左右的补丁），见
[docs/browser-skill-fork.md](../../docs/browser-skill-fork.md)。
