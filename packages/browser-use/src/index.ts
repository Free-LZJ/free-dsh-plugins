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

import type { Context } from '@deepseek-ai/cordis'
import * as McpClient from '@deepseek-ai/dsh-mcp-client'
// Type-only: the `ctx.skills` registry merge the bundled skill registers onto.
import type {} from '@deepseek-ai/dsh-skill'
import { BskMcpChannel } from './mcp-tabs.ts'
import { browserMentionProvider } from './browser-mention.ts'
import { deployExtension } from './extension.ts'
import { unavailableToolGuidance } from './guidance.ts'
import { MentionRegistry } from './mention.ts'
import { registerRoutes } from './routes.ts'
import { BROWSER_SKILL } from './skill.ts'

export { BskMcpChannel } from './mcp-tabs.ts'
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
export { EXTENSION_DIR, unavailableToolGuidance } from './guidance.ts'

/**
 * MCP server name; every tool this plugin contributes is `mcp__<name>__*`.
 *
 * Not `bsk` and not `browser`: the name is a namespace the model reads on every
 * call, so it should say whose tools these are and never collide with a server
 * the person wired up themselves.
 */
export const MCP_SERVER_NAME = 'browser-skill'

/**
 * The `bsk` executable.
 *
 * An override exists because a machine can have a stale global install next to
 * the one the extension pairs with, and the wrong one fails as an opaque
 * transport error rather than as "wrong binary".
 */
function bskCommand(): string {
  return process.env['DSH_BSK_PATH'] ?? 'bsk'
}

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
 */
export function guideBrowserToolFailures(ctx: Context): void {
  const prefix = `mcp__${MCP_SERVER_NAME}__`
  ctx.on(
    'tools/post-execute',
    async (exec, result, next) => {
      const decision = await next()
      // Failures only, and only ours: every other tool's error is not ours to
      // word. A page-level failure (stale `@eN`, timeout) is left alone by
      // `unavailableToolGuidance`.
      if (!result.isError || !exec.name.startsWith(prefix)) return decision
      if (decision.kind !== 'accept') return decision
      const texts = result.content.map((block) => (block.type === 'text' ? block.text : ''))
      texts.push(result.error.message)
      const guidance = unavailableToolGuidance(texts.join('\n'))
      if (guidance === undefined) return decision
      // Build on the decision's content, not the raw result's: another listener
      // may already have replaced it.
      const content = decision.content ?? result.content
      return { kind: 'accept', content: [...content, { type: 'text', text: guidance }] }
    },
    // Outermost and unfiltered: the outermost listener owns the returned
    // decision (so an append here survives the rest of the chain), and the
    // dispatch target is the calling Agent's scope, which a plain listener on
    // this plugin fiber would be filtered out of.
    { prepend: true, global: true },
  )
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
  guideBrowserToolFailures(ctx)

  // The extension ships inside this package; put it where "load unpacked" points.
  deployBundledExtension(ctx)

  // The operating half: BrowserSkill's own MCP tools, one server for the Host.
  mountBrowserTools(ctx)
  registerSkill(ctx)

  ctx.logger.info('browser-use: mounted')
}
