/**
 * What the model is told when the browser tools cannot reach a browser at all.
 *
 * `bsk` answers a detached extension with a JSON error code and a one-line hint
 * ("open the browser-skill extension …"), which reaches the model as one opaque
 * tool failure with no way forward: the tool list it can see is complete, so
 * retrying is the only move it can invent on its own. The extension is not
 * something the person installed from a store — it ships with this plugin and
 * has to be loaded by hand once — so the receipt has to carry the loading steps.
 *
 * Only failures that mean "no browser is attached / the runtime is broken" get
 * this text. A page-level failure (a stale `@eN`, a timeout) belongs to the
 * model and is left untouched.
 *
 * @module @free-lzj/dsh-browser-use/guidance
 */

import { explainBsk, type DiagnosisKind } from './diagnose.ts'
import { extensionTargetDir } from './extension.ts'

/**
 * Where this plugin unpacks its fork of the extension.
 *
 * Resolved to an absolute path rather than a `%USERPROFILE%` template: the value
 * ends up pasted into a native file picker, which expands no variables. The Host
 * deploys the bundle here on start ({@link deployExtension}); a rebuild that bumps
 * the manifest version replaces it.
 */
export const EXTENSION_DIR = extensionTargetDir()

/** Loading steps, in order. Loaded once per browser profile, not once per call. */
const STEPS: readonly string[] = [
  '1. 在浏览器地址栏打开 edge://extensions（Chrome 则 chrome://extensions）。',
  '2. 打开「开发人员模式」开关。',
  `3. 点「加载解压缩的扩展」，选目录 ${EXTENSION_DIR}。`,
  '4. 装过商店版 BrowserSkill 扩展的，先停用或移除：两个同时启用会抢同一个连接。',
  '5. 扩展显示 connected 后，重试刚才那次工具调用。',
]

/** The failure is on the extension side, which the loading steps fix directly. */
const EXTENSION_ONSET = [
  '这次失败不是页面操作本身的问题：本插件自带的浏览器扩展（fork 版）没装好或没连上，',
  '整套 mcp__browser-skill__* 工具都会这样失败，重试不会变好。',
].join('')

/** The runtime is broken first; the extension may still be missing behind it. */
const RUNTIME_ONSET = [
  '这次失败不是页面操作本身的问题：本机的 bsk 运行时没跑起来，',
  '整套 mcp__browser-skill__* 工具都不可用。',
].join('')

/**
 * "not found" also matches a page-level "element not found", so the executable
 * branch only counts when the wording is about the process itself.
 */
const PROCESS_FAILURE = /enoent|could not start|spawn/

/** Repairs that need the loading steps at all. */
const INSTALLABLE: readonly DiagnosisKind[] = ['bsk-missing', 'daemon', 'extension']

/**
 * The guidance block to append to a failed browser-tool receipt.
 * @param failureText - the failure as the model would read it (JSON body, message, hint).
 * @returns the text to append, or undefined when the failure is not about the extension.
 */
export function unavailableToolGuidance(failureText: string): string | undefined {
  const diagnosis = explainBsk(failureText)
  if (!INSTALLABLE.includes(diagnosis.kind)) return undefined
  if (diagnosis.kind === 'bsk-missing' && !PROCESS_FAILURE.test(failureText.toLowerCase())) return undefined
  const lines =
    diagnosis.kind === 'extension'
      ? [EXTENSION_ONSET, '', '让用户按顺序做（不要把这几步压成"装一下扩展"）：', ...STEPS]
      : [
          RUNTIME_ONSET,
          `让用户先处理这一项：${diagnosis.action}`,
          '',
          '处理完之后，如果本插件的扩展还没加载过，再按顺序做：',
          ...STEPS,
        ]
  // `bsk` 的 reason 已经替人翻译过一遍，模型转述时不必自己解读 JSON。
  return [...lines, '', `判断依据：${diagnosis.reason}`].join('\n')
}
