<div align="center">

# free-dsh-plugins

**A set of [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (dsh) plugins and supporting libraries: every plugin package is a dual-face one — a Host half plus a browser half — so one install and one Loader row add one feature to dsh.**

[![CI](https://github.com/Free-LZJ/free-dsh-plugins/actions/workflows/ci.yml/badge.svg)](https://github.com/Free-LZJ/free-dsh-plugins/actions/workflows/ci.yml)
[![npm: agent-import](https://img.shields.io/npm/v/@free-lzj/dsh-agent-import.svg?label=agent-import)](https://www.npmjs.com/package/@free-lzj/dsh-agent-import)
[![npm: workbench](https://img.shields.io/npm/v/@free-lzj/dsh-workbench.svg?label=workbench)](https://www.npmjs.com/package/@free-lzj/dsh-workbench)
[![npm: mail](https://img.shields.io/npm/v/@free-lzj/dsh-mail.svg?label=mail)](https://www.npmjs.com/package/@free-lzj/dsh-mail)
[![License: MIT](https://img.shields.io/badge/license-MIT-2ea44f.svg)](LICENSE)

[中文](README.md) · [Packages](#packages) · [Development](#development-in-this-repository) · [Example overlay](examples/agent-import.cordis.yml)

</div>

---

## Packages

| Package | Version | What it adds to dsh |
|---|---|---|
| [`@free-lzj/dsh-agent-import`](packages/agent-import/README.md) | `0.3.4` | Mounts the MCP servers Codex / Claude Code already declare, and manages every agent tool's skills by **linking** them into dsh's own skills directory; the same package ships the Settings page that configures both |
| [`@free-lzj/dsh-workbench`](packages/workbench/README.md) | `0.4.0` | The workbench: dsh's home surface. Its first block is the **attention queue** — what needs a decision right now, each item carrying its own buttons and state (apply / dismiss / later) — followed by the plugins that **adopt its panel contract**, and the **sessions working right now** so you can see what is being done on your behalf. It is also the notice *and item* hub: `ctx.workbench.notify()` is a plain notice, while `ctx.workbench.raise()` is an **item that can be handled** (a plugin registers its action handler under a `kind`, and a click is routed back to it). Delivery goes through **interchangeable, multi-select channels** (desktop notification / in-app / sound). It also hosts the **rule engine**: the rule file, hit records and undo live here, and connectors feed it events and register the conditions and actions they know. Its UI stays entirely inside DSH's design system (`ui-primitives` controls and `--dsw-*` tokens) instead of a look of its own. It also gives agents five tools: `workbench_notify` to reach you, `open_session` to mount a workspace and start a session in a given directory, `session_list` to check whether someone is already on the same job, `session_interject` to steer a running session, and `session_relay` to pass one session's conclusion to another  It also **ships in-package** the DSH host action connector (`dsh`: session / follow-up / notify / script / MCP / HTTP / LLM, plus interject into a session `session.interject`, relay between sessions `session.relay`, wait for one `session.wait`), the wait probe for those actions, and a **read-only capability catalog** page (which tools, host services and custom capabilities this deployment has) |
| [`@free-lzj/dsh-workbench-contract`](packages/workbench-contract/README.md) | `0.1.0` | **A library, not a plugin** (no `dsh plugin add`): the browser contract shared by the workbench and panel adopters — `WorkbenchPanelDescriptor`, `TaskJump`, `useWorkbenchPanel` and `workbenchService`. It contains only types, constants and pure helpers; its build has no runtime imports and no Loader row |
| [`@free-lzj/dsh-host-http`](packages/host-http/README.md) | `0.1.0` | **A library, not a plugin** (no `dsh plugin add`): the Host route boundary shared by plugins — same-origin checks, mutation-header plus JSON-content-type checks, bounded JSON-body reads and JSON responses. Host-only: no browser half and no Loader row; each package keeps its own header, limit and error wording |
| [`@free-lzj/dsh-decision`](packages/decision/README.md) | `0.2.2` | **A library, not a plugin** (no `dsh plugin add`): the source-agnostic workflow decision core — `TaskEngine` executes flow graphs, owns task and deferred stores, and receives conditions, actions, triggers and trial runs through connector contracts. |
| [`@free-lzj/dsh-mail`](packages/mail/README.md) | `0.5.0` | A mail panel: read / search / flag / move / delete (**no sending**). It is also the **mail I/O provider** (`ctx.mail`). It brings **rule-based triage**: each new message is routed by headers / regex / attachments / model judgement into mark read, move, open a session, run a script, call MCP or send HTTP, with a **run history and undo** — the rule state and the page live in the workbench; this package is a connector that registers its own conditions and actions. With the workbench installed it lists there instead of taking a sidebar row of its own |
| [`@free-lzj/dsh-worktree`](packages/worktree/README.md) | `0.5.1` | **Worktree manager**: every checkout, grouped **by repository**, with the checkout directory configurable (default `<repo>/.agents/worktrees`) and a "fetch upstream before creating" switch; a control in the Session title bar and the New Session row opens a session inside a fresh checkout, and existing ones can be entered or removed (**any** checkout Git has registered, not only the ones this plugin made). The original checkout stays untouched; the layout matches the official "Git Worktrees" bundle |
| [`@free-lzj/dsh-browser-use`](packages/browser-use/README.md) | `0.1.3` | @-mention a **tab you already have open in your own browser**, then let the agent read it, click it, fill it, upload/download, and watch its workbench and network — not a fresh clean window: BrowserSkill's extension carries your existing login. The package embeds the full BrowserSkill toolset (`bsk_session` / `bsk_page` / `bsk_inspect` / `bsk_interact` / `bsk_tabs` / `bsk_assist`, exposed as `mcp__browser-skill__*`) and a `browser-use` skill, so you do not also need the `browser-skill` skill; "add a new kind of @-mentionable thing" is just another provider on the Host side |
| [`@free-lzj/dsh-backlog`](packages/backlog/README.md) | `0.1.0` | **A cross-session backlog of loose ends**: when a session ends with work only a person can finish — temp files to delete, changes to accept, defects noticed but not fixed — the agent records it with `backlog_add` / `backlog_list` / `backlog_close`, and you close it in the panel (done or dropped). It overlaps none of the existing mechanisms: not a notice (its state axis is "done or not", not "seen or not"), not a decision task (there is often no action to run), and not `todo_write` (which dies with the session). A policy section in the system prompt is what makes the agent remember to use it |
| [`@free-lzj/dsh-workspace-sidebar`](packages/workspace-sidebar/README.md) | `0.2.0` | **Takes over the sidebar's session browser**: registers at `priority: -1` to shadow the shipped `sidebar.workspaces`, keeping workspace grouping, search, collapse, new-session and row menus, but **never rendering sessions or workspaces the workbench marked hidden** — so workbench dispatches stay in the workbench's own Executions view. Without it the sidebar is the shipped one again |

Each package's install steps, configuration fields, panel details and known limitations live in its own README (linked above). What follows is what the packages share, and how this repository itself is developed.

## Droppable plugins: a contract, not a hard dependency

`workbench-contract` defines the browser interfaces, `workbench` implements them, and other packages adopt them; nothing becomes a hard requirement of anything else.

| Interface | Consumer calls | When the workbench is absent |
|---|---|---|
| **Panel contract** | the browser half imports `useWorkbenchPanel` from `@free-lzj/dsh-workbench-contract` | the panel keeps its own sidebar row and its own `main` key — exactly as before |
| **Notification contract** | the Host half calls `ctx.workbench?.notify({ title, body, tone, source })` | the call is a no-op (`?.`), the plugin still works |
| **Channel registry** | this package registers each delivery channel as a strategy (`id`, `plan`, `deliver`); the configuration selects which run | n/a (internal extension point) |

The contract is **inlined at build time**, so an adopting package has no runtime dependency on `workbench`: installing mail without the workbench still works. Adoption is a *runtime* decision (the Loader's row order is the user's profile, not ours), so the contract follows the service with `ctx.inject`: the workbench may mount after the plugin, and disabling it hands the sidebar row back.

`rules/design-patterns.md` states this as a repository constraint — contract, implementations, registry, configuration as four separate layers, with the checks that make it verifiable.

## Every plugin package is a dual-face one

Both halves come out of **one build** and ride **one Loader row**, attached by the package's own `dsh.client` declaration:

| Half | Artifact | Where it runs |
|---|---|---|
| **Host** | `lib/index.js` (ESM) | The Node process: the plugin body the Loader row mounts — long-lived connections, routes, and the settings namespace |
| **Browser** | `lib/client.js` | The page: a sidebar panel or a Settings section, appearing with the Host's namespace |

Every package declares `dsh.bundle` (its patch file is the `cordis.patch.yml` beside it), so `dsh plugin add` — or listing the package in the profile's `dsh.profile.bundles` — **inserts that row for you**.

**Once it has been installed that way, do not hand-write an `- insert:` row with the same id**: the bundle layer already inserted one, and a second row with the same id makes the plugin market's preflight fail with `duplicate loader entry id "agent-import" (2 rows)` and roll the whole install or update back. To configure that row, write a same-id **override** (no `insert`):

```yaml
- id: agent-import                # the mail package is id: mail
  config:
    sources: [codex, claude-code]
```

**The `id` is fixed** — dsh names a row's settings namespace after the row's own entry id, and the page follows that namespace. Write `- insert:` only when the package is *not* in `dsh.profile.bundles` and you are assembling the profile by hand, or in a `dsh web --patch` overlay (see [`examples/agent-import.cordis.yml`](examples/agent-import.cordis.yml)).

## Install

```sh
dsh plugin --profile web add @free-lzj/dsh-agent-import
dsh plugin --profile web add @free-lzj/dsh-workbench
dsh plugin --profile web add @free-lzj/dsh-mail
dsh plugin --profile web add @free-lzj/dsh-worktree
```

**Pick the profile you actually run**: `dsh web` uses `web`. The Electron Desktop app uses `desktop` — it is not a different client but the same `dsh-web-app` composition plus a **bundled** dsh runtime of its own, serving the page through the Host's own `ctx.webServer` on a local port, so both halves work there too; only the profile and the global CLI do not carry over:

```sh
dsh plugin --profile desktop add @free-lzj/dsh-mail
```

> **When a change takes effect**: Host code is JS loaded at boot, so a change to it needs a **`dsh web` restart** (the Desktop preview too); the browser half needs a page refresh.

> **Compatibility preflight**: both packages' peer ranges cover the 0.1.x runtimes from 0.1.7 on and the 0.2.x runtimes including their prereleases (the one the Desktop bundles among them). When the running version falls outside that range, dsh's startup preflight **disables the row outright** (stderr prints `dsh: disabling profile plugin row "…": …`) and neither the plugin nor its page appears, which reads as "the install did nothing". Grant the exact-version exemption to admit it: `dsh plugin --profile <profile> allow-version <package@version> --dsh-version <runtime version> --accept-risk`.

### From this checkout (only when working on a plugin itself)

<details>
<summary>Expand</summary>

```sh
pnpm install
pnpm run build

dsh plugin --profile web add "<absolute path>/packages/agent-import"
dsh plugin --profile web add "<absolute path>/packages/mail"
dsh plugin --profile web add "<absolute path>/packages/worktree"
# or run pnpm pack first and install the .tgz file
```

Booting with an overlay works too, without touching a profile (see [`examples/agent-import.cordis.yml`](examples/agent-import.cordis.yml)):

```sh
dsh web --patch examples/agent-import.cordis.yml
```

</details>

### Upgrading from 0.2.x

`agent-import`'s 0.2.x was two packages and two Loader rows (`@free-lzj/dsh-agent-import` plus `@free-lzj/dsh-client-ui-settings-agent-import`). 0.3.0 merges them into one package and stops publishing the companion:

```sh
dsh plugin --profile web remove @free-lzj/dsh-client-ui-settings-agent-import
dsh plugin --profile web add @free-lzj/dsh-agent-import
```

Then drop the `ui-settings-agent-import` row from the profile, leaving only `id: agent-import` (as in the example above), and restart `dsh web`. The page comes from the package's own `dsh.client` declaration and needs no row of its own.

## Development in this repository

A pnpm monorepo: one directory under `packages/*` is one package.

Current architecture and optimization record: [Architecture](docs/architecture.md) · [Optimization report](docs/optimization-report.md). Editable diagram sources live in `docs/images/src/`; PNGs live in `docs/images/`.

| Directory | Package |
|---|---|
| [`packages/agent-import`](packages/agent-import) | `@free-lzj/dsh-agent-import` (MCP servers + skill import) |
| [`packages/workbench-contract`](packages/workbench-contract) | `@free-lzj/dsh-workbench-contract` (panel contract library: types, constants and pure helpers) |
| [`packages/host-http`](packages/host-http) | `@free-lzj/dsh-host-http` (Host-only shared HTTP boundary library) |
| [`packages/workbench`](packages/workbench) | `@free-lzj/dsh-workbench` (workbench home + notification hub + built-in DSH connector and capability catalog) |
| [`packages/mail`](packages/mail) | `@free-lzj/dsh-mail` (mail panel, the mail I/O service, and rule-based triage) |
| [`packages/worktree`](packages/worktree) | `@free-lzj/dsh-worktree` (worktree manager: settings, per-repository groups, create, enter, remove) |
| [`packages/browser-use`](packages/browser-use) | `@free-lzj/dsh-browser-use` (@-mention an open tab + the embedded BrowserSkill toolset and skill) |
| [`packages/workspace-sidebar`](packages/workspace-sidebar) | `@free-lzj/dsh-workspace-sidebar` (sidebar session browser: workspace grouping + hiding the workbench's executions) |
| [`packages/backlog`](packages/backlog) | `@free-lzj/dsh-backlog` (cross-session backlog: the agent records, a person closes) |

```sh
pnpm install
pnpm run typecheck   # every package, both halves
pnpm run build       # tsc for types, tsdown for lib/index.js (Node half) and lib/client.js (browser half)
pnpm run test        # vitest: 179 spec files / 2067 tests (two skipped on Windows)
```

Build before testing: the artifacts have contract specs of their own (registration id, the `dsh.client` declaration, `exports["./client"]`, that nothing in the browser entry takes a value from the Host half, and that the standalone contract package stays a zero-runtime-import module), and one of them reports as skipped without `lib/`.

**Build order matters between packages**: `workbench`, `mail` and `backlog` list `@free-lzj/dsh-workbench-contract` as a normal workspace dependency, so `pnpm run build` builds the contract package before its consumers through pnpm's dependency topology. No two-phase script or CI pre-build step is needed.

CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs on `windows-latest`: the adapter specs assert Windows drive-letter path handling (`C:`, `D:` fixtures for Codex and Claude Code homes), which Linux reads as relative paths.

The browser-half specs need the dsh client packages' Node halves and their module table; [`vitest.config.ts`](vitest.config.ts) and [`packages/agent-import/tests/support/`](packages/agent-import/tests/support) document those two seams (see ["How the specs get dsh's client code"](packages/agent-import/README.md#测试如何拿到-dsh-的客户端代码) in the agent-import README).

The real-composition end-to-end test (boot a shipped profile, assert the imported tools and skills are model-visible) runs in the dsh monorepo, because it depends on that repository's own profile-boot fixture. This repository's CI runs typecheck, build, and the unit/component suites.

### Releasing

```sh
cd packages/agent-import   # or packages/workbench, packages/mail
npm publish               # prepublishOnly builds first; publishConfig carries access: public
```

- The version lives in each package's `package.json`; a version npm already has cannot be published again.
- With auth-and-writes 2FA on the account, `npm publish` needs an OTP — or a **granular access token with "Bypass 2FA" enabled**; an ordinary token fails with `403 … bypass 2fa enabled is required`.
- The npm package page renders the README from the tarball, so a README edit after a release reaches npm only with a new version.

## License

[MIT](LICENSE)

## Third party

Two kinds of third-party material ship with this repository; each is declared in [`NOTICE`](NOTICE):

- [`vendor/browser-skill`](vendor/browser-skill) is a fork of [Tencent/BrowserSkill](https://github.com/Tencent/BrowserSkill) at `dsh-plugin-v0.6.0` (commit `84e3a24`, protocol 2.0). It keeps upstream's MIT licence and copyright notice (`Copyright (c) 2026 Tencent`); what this repository changed and why is in [`vendor/browser-skill/FORK.md`](vendor/browser-skill/FORK.md) and [`docs/browser-skill-fork.md`](docs/browser-skill-fork.md).
- `packages/browser-use/extension/` is that fork's build output, shipped inside the npm package with upstream's licence text in [`packages/browser-use/THIRD-PARTY-NOTICES.md`](packages/browser-use/THIRD-PARTY-NOTICES.md).
- The `bsk` CLI is not distributed here; each user installs it themselves.
