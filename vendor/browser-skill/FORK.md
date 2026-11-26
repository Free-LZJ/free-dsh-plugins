# 这是 fork，不是上游原文

本目录是 [Tencent/BrowserSkill](https://github.com/Tencent/BrowserSkill) 在
`dsh-plugin-v0.5.0`（提交 `361da1d`，protocol **1.9**）上的 fork，服务于
[`packages/browser-use`](../../packages/browser-use/README.md)。

**别把它当日志或上游快照读：** 这里的扩展行为与上游不同（会话就地接管用户窗口里的
标签页，不新建 Agent Window），`README.md` / `README.zh-CN.md` 仍是上游原文，描述的是
上游行为而不是这里的实际行为。

| 项 | 值 |
|---|---|
| 上游 | https://github.com/Tencent/BrowserSkill |
| 基线 tag | `dsh-plugin-v0.5.0` |
| 基线 commit | `361da1d` |
| 协议版本 | 1.9（`crates/` 一行未改，不需要 Rust 工具链） |
| 许可 | MIT，`Copyright (c) 2026 Tencent`，全文见本目录 `LICENSE` |

## 改了什么

- **fork 自有改动**（窗口模型、借用语义、测试）：11 个扩展文件 + `wxt.config.ts` +
  `apps/extension/package.json`（版本号 `0.5.6` 起是本 fork 的构建号）。逐文件说明见
  [docs/browser-skill-fork.md](../../docs/browser-skill-fork.md)。
- **从上游 main 移植的两个修复**（协议 1.9 内可用，未跟随 2.0 重构）：
  - `apps/extension/src/browser-driver/native-input-probe.ts` /
    `native-input-clock.ts`：Chrome 157+ 限制 `chrome.debugger` 后，原生输入时钟
    回退为未校准的 wall-clock（`offset: 0`），不再整条动作链报
    `Native input clock calibration failed: Cannot attach to this target.`
  - `apps/extension/src/cooperation/browser-bridge.ts` /
    `hidden-frames.ts`：帧回复预算 1200ms → 3000ms，慢渲染进程不再被误判为
    卡死并拖住 `session stop` / `navigate`。

改动清单是权威的、按文件列出的；本文件只做入口。

## 怎么同步上游

不要 `git pull` 覆盖这里——上游 main 是未发布的 2.0 大重构（protocol 2.0，与
1.9 扩展互斥，扩展源码几乎全树重写）。正确做法是按基线 tag 重新 clone 一份、
再把上面的改动重放过去，见 [docs/browser-skill-fork.md](../../docs/browser-skill-fork.md)。
