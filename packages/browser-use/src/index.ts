/**
 * Browser use for DSH — Host half.
 *
 * Two halves of one idea, and they are deliberately different in kind:
 *
 * - **Mentioning** is ours. Nothing in the harness lists what a person has open,
 *   so this plugin contributes that: a provider registry, one read-only route,
 *   and a browser provider on top of `bsk tab list`.
 * - **Operating** is BrowserSkill's. Its CLI already ships an MCP server with the
 *   full action set, and the harness already knows how to give one MCP server to
 *   one Session — `mountSessionMcp` is what the official Chrome DevTools and
 *   Playwright providers use. Rebuilding those tools here would mean shipping a
 *   copy that drifts from upstream on every release.
 *
 * The skill body travels with the plugin for the same reason: installing this is
 * meant to be enough, so the separate `browser-skill` agent skill is not needed.
 *
 * @module @free-lzj/dsh-browser-use
 */

import { existsSync } from 'node:fs'
import type { Context } from '@deepseek-ai/cordis'
import * as McpClient from '@deepseek-ai/dsh-mcp-client'
// Type-only: the `ctx.skills` registry merge the bundled skill registers onto.
import type {} from '@deepseek-ai/dsh-skill'
import { BskMcpChannel } from './mcp-tabs.ts'
import { browserMentionProvider } from './browser-mention.ts'
import { bskCommand, bskScopeEnv } from './bsk-command.ts'
import { deployExtension, EXTENSION_BUNDLE, extensionTargetDir } from './extension.ts'
import { tabsListGuidance, unavailableToolGuidance } from './guidance.ts'
import { MentionRegistry } from './mention.ts'
import { registerRoutes } from './routes.ts'
import { chromeChannel, chromiumChannel, edgeChannel } from './profiles/channels.ts'
import { BrowserProfileHost } from './profiles/launch.ts'
import { BrowserChannelRegistry } from './profiles/registry.ts'
import { registerBrowserProfileTools } from './profiles/tools.ts'
import { BROWSER_SKILL } from './skill.ts'
import { daemonMismatchNotice, incompatibilityNotice, probeBskVersion, probeDaemonProtocol } from './version.ts'

export { BskMcpChannel, parseBrowsers, type BrowserInstance, type BrowserTabs } from './mcp-tabs.ts'
export { bskCommand, bskEnv, bskScopeEnv, bskScopeName } from './bsk-command.ts'
export { browserMentionProvider } from './browser-mention.ts'
export { MentionRegistry, type CollectedMentions, type MentionProvider } from './mention.ts'
export * from './protocol.ts'
export { isSameOrigin, registerRoutes, respond } from './routes.ts'
export { BROWSER_SKILL, SKILL_NAME } from './skill.ts'
export {
  EXTENSION_BUNDLE,
  deployExtension,
  extensionTargetDir,
  type ExtensionDeployOutcome,
  type ExtensionDeployResult,
} from './extension.ts'
export { EXTENSION_DIR, tabsListGuidance, unavailableToolGuidance } from './guidance.ts'
export {
  bskHome,
  daemonMismatchNotice,
  FORK_PROTOCOL_MAJOR,
  incompatibilityNotice,
  parseBskVersion,
  parseProtocolMajor,
  probeBskVersion,
  probeDaemonProtocol,
  type BskVersion,
  type DaemonProtocol,
} from './version.ts'

/**
 * MCP server name; every tool this plugin contributes is `mcp__<name>__*`.
 *
 * Not `bsk` and not `browser`: the name is a namespace the model reads on every
 * call, so it should say whose tools these are and never collide with a server
 * the person wired up themselves.
 */
export const MCP_SERVER_NAME = 'browser-skill'

/**
 * Mount BrowserSkill's MCP server once, for the whole Host.
 *
 * The harness's experimental browser-use runtime would mount one server per
 * Session, but it ships outside the dsh installation and needs a provider
 * registry (`ctx.browserUse`) that not every profile carries. This plugin mounts
 * one server instead: every Agent sees `mcp__browser-skill__*`, and the cost is
 * that two Sessions driving the browser at once share a single BrowserSkill
 * session — and therefore one anchored user window. For one person in one
 * conversation that is the honest trade; a per-Session server would need the
 * runtime package.
 * @param ctx - the Host plugin context.
 */
export function mountBrowserTools(ctx: Context): void {
  ctx.inject(['tools', 'systemPrompt'], (inner) => {
    try {
      inner.plugin(McpClient, McpClient.Config({
        transport: 'stdio',
        serverName: MCP_SERVER_NAME,
        command: bskCommand(),
        args: ['mcp'],
        // 和 `mcp-tabs` 那份子进程同 scope：两个 `bsk mcp` 落在同一 caller scope 上，
        // 模型手里的工具与 `@` 菜单才共用一个 BrowserSkill 会话（见 bskScopeName）。
        env: bskScopeEnv(),
        // A missing or broken `bsk` costs the browser tools, not the plugin:
        // mentioning, the bundled skill, and everything else keep working. The
        // MCP client logs the reason itself when startup fails.
        failOnStartupError: false,
        reconnect: { enabled: false },
      }))
      inner.logger.info(`browser-use: browser tools mounted as mcp__${MCP_SERVER_NAME}__*`)
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error)
      inner.logger.warn(`browser-use: could not mount the browser MCP server: ${message}`)
    }
  })
}

/**
 * Register the skill body that makes a separate `browser-skill` install unnecessary.
 * @param ctx - the Host plugin context.
 */
export function registerSkill(ctx: Context): void {
  ctx.inject(['skills'], (inner) => {
    inner.effect(() => inner.skills.register(BROWSER_SKILL), 'browser-use: bundled skill')
    inner.logger.info(`browser-use: skill "${BROWSER_SKILL.name}" registered`)
  })
}

/**
 * Append the loading steps to a failed browser-tool receipt.
 *
 * The MCP client turns a failed call into one JSON error block and the model has
 * no way to know the missing piece is an extension this plugin ships and the
 * person has to load by hand. `tools/post-execute` is the only extension point
 * that can rewrite a result for a tool this plugin did not register itself.
 * @param ctx - the Host plugin context.
 * @param versionNotice - resolves to the "your `bsk` is past this fork's protocol"
 *   block, or undefined; tested lazily so a healthy install never runs it.
 */
export function guideBrowserToolFailures(
  ctx: Context,
  versionNotice: () => Promise<string | undefined> = async () => undefined,
): void {
  const prefix = `mcp__${MCP_SERVER_NAME}__`
  const tabsListTool = `${prefix}bsk_tabs`
  ctx.on(
    'tools/post-execute',
    async (exec, result, next) => {
      const decision = await next()
      // Another listener may already own the outcome; never overrule it.
      if (decision.kind !== 'accept') return decision

      // The tab list is the call the model decides from: right after it, the
      // next call is either `borrow` (what we want) or `navigate` (a new tab in
      // the person's window). The tool description arguing for the wrong one is
      // compiled into `bsk.exe`, so the correction rides the receipt instead.
      if (!result.isError && exec.name === tabsListTool) {
        const hint = tabsListGuidance(exec.arguments)
        // `accept` has two exclusive shapes: a content override and a value
        // override. Adding content to the value shape would drop the value that
        // `run_code` programs read, so that shape is left alone.
        if (hint !== undefined && !('value' in decision)) {
          const content = decision.content ?? result.content
          return {
            kind: 'accept',
            content: [...content, { type: 'text' as const, text: hint }],
          }
        }
      }

      // Failures only, and only ours: every other tool's error is not ours to
      // word. A page-level failure (stale `@eN`, timeout) is left alone by
      // `unavailableToolGuidance`.
      if (!result.isError || !exec.name.startsWith(prefix)) return decision
      if (decision.kind !== 'accept') return decision
      const texts = result.content.map((block) => (block.type === 'text' ? block.text : ''))
      texts.push(result.error.message)
      const guidance = unavailableToolGuidance(texts.join('\n'))
      // A protocol mismatch explains every failure, including the ones
      // `explainBsk` files under "unknown": bsk is running and the page is fine,
      // the two halves simply cannot talk.
      const mismatch = await versionNotice()
      const extra = [guidance, mismatch].filter(
        (block): block is string => block !== undefined && block !== '',
      )
      if (extra.length === 0) return decision
      // Build on the decision's content, not the raw result's: another listener
      // may already have replaced it.
      const content = decision.content ?? result.content
      return {
        kind: 'accept',
        content: [...content, ...extra.map(text => ({ type: 'text' as const, text }))],
      }
    },
    // Outermost and unfiltered: the outermost listener owns the returned
    // decision (so an append here survives the rest of the chain), and the
    // dispatch target is the calling Agent's scope, which a plain listener on
    // this plugin fiber would be filtered out of.
    { prepend: true, global: true },
  )
}

/**
 * Report a protocol mismatch in the Host log as soon as the plugin mounts.
 *
 * This is a file read of `daemon.json`, not a subprocess, so it can run on every
 * start: the expensive `bsk --version` probe stays lazy. The point is timing —
 * noticing only at the first failed browser call turns a configuration mistake
 * into an unexplained outage.
 * @param ctx - the Host plugin context.
 */
export function warnAboutDaemonProtocol(ctx: Context): void {
  void probeDaemonProtocol().then((daemon) => {
    const notice = daemonMismatchNotice(daemon)
    if (notice !== undefined) ctx.logger.warn(`browser-use: ${notice}`)
  })
}

/**
 * Unpack the bundled extension where the browser can load it.
 *
 * Runs on every start and stops at the first outcome that needs no work, so the
 * cost is one `manifest.json` read. A rebuild that bumps the manifest version
 * replaces the copy; everything else is left alone so the browser does not
 * restart the extension for nothing.
 *
 * The person still has to load the directory once per browser profile — a
 * browser cannot be told to install an unpacked extension from here. The
 * failure guidance and the bundled skill carry those steps.
 * @param ctx - the Host plugin context.
 */
export function deployBundledExtension(ctx: Context): void {
  void deployExtension().then((result) => {
    if (result.outcome === 'deployed') {
      ctx.logger.info(
        `browser-use: extension ${result.version} unpacked to ${result.target} — load it once in edge://extensions`,
      )
    } else if (result.outcome === 'failed') {
      ctx.logger.warn(`browser-use: could not unpack the browser extension to ${result.target}: ${result.detail}`)
    }
  })
}

/**
 * Mount the two "open a separate browser profile" tools.
 *
 * The extension directory is chosen here, not in the tool: prefer the copy that
 * `deployExtension` already unpacked (that is the path the person is told to load
 * by hand, so a launched browser and a manually loaded one never diverge), and
 * fall back to the bundle inside this package when deployment has not run yet.
 * @param ctx - the Host plugin context.
 */
export function mountBrowserProfiles(ctx: Context): void {
  const channels = new BrowserChannelRegistry()
  channels.register(edgeChannel)
  channels.register(chromeChannel)
  channels.register(chromiumChannel)

  const deployed = extensionTargetDir()
  const host = new BrowserProfileHost({
    channels,
    extensionDir: existsSync(deployed) ? deployed : EXTENSION_BUNDLE,
  })
  ctx.effect(() => registerBrowserProfileTools(ctx, host), 'browser-use: browser profile tools')
  // A browser we started must not outlive the plugin: without this, reloading the
  // Host leaves stray browser processes and profile directories behind.
  ctx.effect(() => () => { host.disposeAll() }, 'browser-use: launched browser profiles')
}

/**
 * Mount the mention route, the provider, the bundled skill, and the browser tools.
 * @param ctx - the Host plugin context.
 */
export function apply(ctx: Context): void {
  // The mention path needs tab data, which only a live `bsk mcp` child can give
  // inside a desktop application (see mcp-tabs.ts). It is not the same child the
  // tool server runs on: that one belongs to the harness's MCP client.
  const tabs = new BskMcpChannel()
  const registry = new MentionRegistry()

  ctx.effect(() => registry.register(browserMentionProvider(tabs)), 'browser-use: browser provider')
  registerRoutes(ctx, registry)
  ctx.effect(() => () => { tabs.dispose() }, 'browser-use: bsk mcp channel')

  // Before the tools exist, so the first call that can fail already carries the
  // fix: without it a missing extension reaches the model as a bare JSON error.
  //
  // The version probe is lazy: a healthy machine should not spawn a CLI on every
  // Host start, and the only moment the answer matters is a failed receipt. It is
  // cached, so a machine that is genuinely out of protocol pays for it once.
  let probed: Promise<string | undefined> | undefined
  const versionNotice = (): Promise<string | undefined> => {
    probed ??= (async () => {
      // A live daemon is the best evidence, and reading it needs no subprocess:
      // the binary on disk may already be 2.x while the old daemon keeps serving
      // 1.9 until its idle timeout. Only when no daemon is running does the
      // binary's own version become the fallback.
      const fromDaemon = daemonMismatchNotice(await probeDaemonProtocol())
      return fromDaemon ?? incompatibilityNotice(await probeBskVersion())
    })()
    return probed
  }
  guideBrowserToolFailures(ctx, versionNotice)
  warnAboutDaemonProtocol(ctx)

  // The extension ships inside this package; put it where "load unpacked" points.
  deployBundledExtension(ctx)

  // The operating half: BrowserSkill's own MCP tools, one server for the Host.
  mountBrowserTools(ctx)
  registerSkill(ctx)
  mountBrowserProfiles(ctx)

  ctx.logger.info('browser-use: mounted')
}
