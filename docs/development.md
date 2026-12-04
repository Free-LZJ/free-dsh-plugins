# 本地开发

> 指令与验收标准见 `rules/build.md`、`rules/testing.md`；本文只解释步骤背后的原因和常见弯路。

当前结构和本轮优化原因先看 [`architecture.md`](architecture.md) 与 [`optimization-report.md`](optimization-report.md)。三张图的 draw.io 源文件都在 `docs/images/src/`，PNG 在 `docs/images/`。

## 第一次上手

```sh
pnpm install
pnpm run typecheck
pnpm run build
pnpm run test
```

Node 版本按根 `package.json` 的 `engines`（`^22.19 || >=24`）；pnpm 版本由 `packageManager` 固定（`11.7.0`），CI 里显式 `npm i -g pnpm@11.7.0` 安装同版本。

## 改完怎么看到效果

包本身要装进 dsh 才能看到，有两种方式：

```sh
# 方式一：装进 profile（会插入 Loader 行）
dsh plugin --profile web add "<本仓库绝对路径>/packages/<包名>"

# 方式二：不改 profile，用 overlay 启动
dsh web --patch examples/agent-import.cordis.yml
```

- 跑了 `dsh web` 的，Host 半边改动**需要重启**（启动时一次性 `import()`）；浏览器半边刷新页面即可，但前提是产物已重建（`pnpm run build`）。
- 桌面端用 `--profile desktop`，它自带一份 dsh 运行时，profile 与 CLI 不通用。
- 开发 dsh 主仓库本身时可让本仓库产物被主仓库的 profile 启动夹具消费，此时改动 Host 半边需要重启 `dsh`。

## 常见弯路

**产物是旧的。** `lib/` 不会自动重建。所有行为异常先跑一次 `pnpm run build` 再判断。

**测试显示 skipped。** 那是产物契约测试找不到 `lib/`，不是通过。先 build 再 test。

**Windows 上过了、Linux 上不过（或反过来）。** adapter 类 spec 里有 `C:`、`D:` 形式的 home 夹具，在 Linux 会被当作相对路径。以 CI（windows-latest）结果为准。

**只改了包 README 但 npm 上没变。** npm 包页的 README 来自 tarball，改 README 需要重发版本。

**两个包都想提供同一个搜索 provider / 面板 id。** 先查 `docs/troubleshooting.md` 的重复 id 一节，再决定是否真的需要。

## 规则改动怎么验

工作台里的邮件分诊规则（`~/.dsh/dsh-workbench/rules/` 下的 `events/`、`workflows/`、`flows/*.yml`）在仓库里有一份脱敏副本 `packages/mail/tests/fixtures/rules/`，两个 spec 守着它：

- `packages/mail/tests/rules-golden.spec.ts` 用真引擎、真 mail 连接器、真规则解析跑主要路径（订阅、营销、GitHub 两种、Jira 两种、模型五类、兜底、挂起后唤醒），并检查四张图的**每条出边都至少被一个用例走到**——加分支却不加用例会红（当前 42 条边）。
- `packages/mail/tests/rules-drift.spec.ts` 拿本机生产目录和 fixture 比图骨架（节点、出边、条件的 kind、`enabled`）。生产目录只存在于装过工作台的机器上，CI 和新机器整组 skip，所以它是**本地防线**，不是 CI 门禁。

改规则时的顺序：先改 `~/.dsh/dsh-workbench/rules/` 里的 yml，再同步 `packages/mail/tests/fixtures/rules/`（取值可以脱敏，骨架必须一致），最后跑一遍这两个 spec。只改 fixture 里的文案或收件人不会被漂移检测判红——它只比结构，不比取值。

## 依赖策略

dsh 自家包一律走 peerDependencies（带范围）+ devDependencies（本地构建用）。新增第三方依赖前先看 `rules/build.md` 的取舍顺序：`node:*` 标准库 → 仓库内已有实现 → 已装的包 → 才新增。
