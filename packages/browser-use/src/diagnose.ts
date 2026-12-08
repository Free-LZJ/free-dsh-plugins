/**
 * Turning `bsk`'s own failure text into something a person can act on.
 *
 * The menu is the only place this appears, and it appears exactly when the
 * browser group is missing — so the sentence has to answer "why is this empty"
 * rather than describe an internal transport. `bsk` already writes a precise
 * diagnosis; what it does not do is say what to do about it in this context.
 *
 * @module @free-lzj/dsh-browser-use/diagnose
 */

/** One repair, so a caller can tell "load this plugin's extension" from "repair bsk". */
export type DiagnosisKind = 'bsk-missing' | 'daemon' | 'extension' | 'multiple-browsers' | 'unknown'

/** One explanation: what went wrong, and the shortest thing that would fix it. */
export interface Diagnosis {
  /** The cause, in the user's terms. */
  readonly reason: string
  /** One concrete check or repair step. */
  readonly action: string
  /**
   * Which repair the reason points at.
   *
   * The menu only prints `reason`/`action`, but a tool receipt also has to tell
   * the model whether the fix is loading the extension this plugin ships or
   * repairing the `bsk` install — the two instructions have nothing in common.
   */
  readonly kind: DiagnosisKind
}

/** Probes worth trying for any of these failures, cheapest first. */
const CHECK_COMMAND = 'bsk --version'
const STATUS_COMMAND = 'bsk status'

/**
 * Wording only a detached extension produces.
 *
 * `bsk` answers a missing extension with "no browser is connected to the daemon",
 * which also contains "daemon" — so these are tested before the daemon branch, or
 * a person with a perfectly healthy daemon gets sent to restart dsh.
 */
const DETACHED: readonly string[] = [
  'no browser',
  'not connected to a browser',
  'extension is not responding',
  'extension disconnected',
  'extension_unresponsive',
  'extension_disconnected',
]

/** Both "nothing is attached" wordings resolve to the same repair. */
const NO_BROWSER: Diagnosis = {
  kind: 'extension',
  reason: 'bsk 在跑，但没有浏览器连上来（本插件自带的扩展没装或没启用）',
  action: `打开浏览器确认本插件的 BrowserSkill 扩展已启用，再用 ${STATUS_COMMAND} 看 browsers connected`,
}

/**
 * Several browsers online at once.
 *
 * `bsk` refuses a bare session start in that state (`multiple_browsers_online`),
 * and its wording contains both "browser" and "session" — which is why it used
 * to fall through to {@link NO_BROWSER} and send the person to check a
 * perfectly healthy extension. Tested before the detached branch for that reason.
 */
const MULTIPLE_BROWSERS: readonly string[] = ['more than one browser', 'multiple_browsers_online']

/** The named repair: the person has to say which browser, not reinstall anything. */
const SAY_WHICH_BROWSER: Diagnosis = {
  kind: 'multiple-browsers',
  reason: 'Chrome、Edge 等多个浏览器同时在线，BrowserSkill 不知道这次该用哪个',
  action: '先用 bsk_session browsers 看在线实例，再在会话里带上 browser=<instance_id>；或关掉其余浏览器再试',
}

/**
 * Explain one provider failure.
 * @param message - the failure text, already prefixed with the provider id.
 * @returns the cause, one next step, and which repair it belongs to.
 */
export function explainBsk(message: string): Diagnosis {
  const text = message.toLowerCase()
  // Not installed, or installed somewhere this process cannot see. Both are the
  // same question for the user: "is it there at all?"
  if (text.includes('enoent') || text.includes('could not start') || text.includes('not found')) {
    return {
      kind: 'bsk-missing',
      reason: '找不到 BrowserSkill 的 bsk 命令（没装，或不在这个进程的 PATH 里）',
      action: `在终端跑 ${CHECK_COMMAND} 确认；有多个 bsk 时用 DSH_BSK_PATH 指到对的那个`,
    }
  }
  // Several browsers online is not a missing extension: `bsk` is healthy and so
  // are they, it just refuses to guess which one. Must precede the detached and
  // loose branches, whose wording this sentence contains by accident.
  if (MULTIPLE_BROWSERS.some((wording) => text.includes(wording))) return SAY_WHICH_BROWSER
  // No browser attached: the CLI is fine, the extension is not. Checked before
  // the daemon branch because this wording mentions the daemon too.
  if (DETACHED.some((wording) => text.includes(wording))) return NO_BROWSER
  // Installed, but it cannot own a daemon in this process tree. This is the
  // Electron Job Object case, and no amount of PATH fixing helps.
  if (text.includes('daemon') || text.includes('job object') || text.includes('breakaway')) {
    return {
      kind: 'daemon',
      reason: 'bsk 装好了，但它起不来或连不上后台 daemon',
      action: `在终端跑 ${STATUS_COMMAND}：能连上说明是本进程受限，重启 dsh 桌面端；连不上就按 bsk 的提示处理`,
    }
  }
  if (text.includes('browser') && (text.includes('connect') || text.includes('session'))) return NO_BROWSER
  return {
    kind: 'unknown',
    reason: 'BrowserSkill 没能列出标签页',
    action: `在终端跑 ${STATUS_COMMAND} 看它的原话`,
  }
}
