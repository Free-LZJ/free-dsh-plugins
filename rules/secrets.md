# 敏感数据与仓库卫生

**何时加载**：往仓库里加入任何来自真实业务的产物（邮件正文、工单、会话记录、日志、截图、导出数据、配置样本）时；新增或修改 `tests/fixtures/**`、`docs/**` 里的示例数据时；改 `.gitignore` 时。

## 不得进仓库

真实业务数据一律脱敏后才能进 `tests/fixtures/**` 或 `docs/**`：

| 真值 | 占位 |
|---|---|
| 邮箱 | `user@example.com` / `user@example.org` |
| 人名、账号 | `user`、`alice`、`octocat` |
| 工单号 | `PROJ-123456` |
| 内网仓库名 | `repo-a`、`repo-b` |
| 企业域名 | `example.org` |
| URL 令牌 | `REDACTED` |

- 会话/派单转储（`*-dump.jsonl`）、日志（`*.log`）、抓包（`*.har` / `*.saz`）、原始邮件（`*.eml` 真实件）、截图一律放 `/.tmp/`，不进仓库（见 [`workspace.md`](workspace.md)）。
- 邮件正文里的令牌参数（`stoken`、`sparams`、`check`、`ndid`、`account_id`、`ticket`、`creationid`、`emailAddress`）整体换成 `REDACTED`，不要只换一部分——只换一半等于没换。
- 脱敏是**整份**的：把人名换成「某甲」却留着内网路径、工单号、企业域名，仍然算泄露。
- 提交前 `git status --short` 逐条看过；禁止 `git add -A` / `git add .`（见 [`git-release.md`](git-release.md)）。

## 检查

`pnpm run check:leaks` 扫描已跟踪的文本文件（跳过 `vendor/` 与二进制），命中内部标识就失败；CI 在 `typecheck` 之后跑这一步。

**规则文件与检查脚本自身在豁免清单里**——它们必须写出这些模式才能工作，不是泄露。

## 历史

2026-12 用 `git filter-repo --replace-text` 重写过一次历史，抹掉真实工单号、内网仓库名与企业邮箱域。
重写会改所有提交 hash、让别人的 clone 失效；再发生泄露时先修 HEAD，是否重写历史由人决定。
