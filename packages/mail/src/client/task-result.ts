/** A complete, standalone task result at the end of an assistant reply. */
export interface TaskResult {
  readonly before: string
  readonly result: string
}

/** Read the mail prompt's closing marker, leaving code examples and incomplete replies untouched. */
export function splitTaskResult(text: string): TaskResult | undefined {
  const match = /(?:^|\r?\n) {0,3}<task-result>((?:(?!<\/?task-result>)[\s\S])*)<\/task-result>\s*$/u.exec(text)
  if (match === null) return undefined
  const result = match[1]?.trim() ?? ''
  if (result === '') return undefined

  // An unclosed Markdown fence can contain a standalone marker too.
  let fence: string | undefined
  for (const line of text.slice(0, match.index).split(/\r?\n/u)) {
    if (fence === undefined && /^ {0,3}<task-result>/u.test(line)) return undefined
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(line)
    if (marker === null) continue
    const run = marker[1] ?? ''
    const info = marker[2] ?? ''
    if (fence === undefined) {
      if (!run.startsWith('`') || !info.includes('`')) fence = run
    } else if (run[0] === fence[0] && run.length >= fence.length && info.trim() === '') {
      fence = undefined
    }
  }
  if (fence !== undefined) return undefined
  return { before: text.slice(0, match.index), result }
}
