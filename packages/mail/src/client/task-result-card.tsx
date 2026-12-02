/** Decorate the shipped assistant renderer without replacing its Markdown or actions. */
import type { Context } from '@deepseek-ai/cordis'
import type { StoredEntry } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { AssistantChatData, ChatNodeViewProps } from '@deepseek-ai/dsh-client-ui-chat/client'
import { useId, type ComponentType } from 'react'
import { splitTaskResult } from './task-result.ts'

/** Only the assistant fields this decorator reads; all other props pass through unchanged. */
export interface TaskResultMessageProps extends Pick<ChatNodeViewProps<'assistant-step'>, 'groupPart'> {
  readonly node: {
    readonly data: Pick<AssistantChatData, 'status' | 'blocks'>
  }
}

/** Keep the host's reasoning, file links, Markdown and selection behavior inside both portions. */
export function taskResultRenderer(Original: ComponentType<TaskResultMessageProps>, title: () => string): ComponentType<TaskResultMessageProps> {
  return function TaskResultMessage(props) {
    const headingId = useId()
    const { node } = props
    const { blocks } = node.data
    let start = blocks.length
    while (start > 0 && blocks[start - 1]?.kind === 'text') start -= 1
    const result = node.data.status === 'settled' && props.groupPart !== 'reasoning'
      ? splitTaskResult(blocks.slice(start).map(block => block.kind === 'text' ? block.text : '').join(''))
      : undefined
    if (result === undefined) return <Original {...props} />
    const before = [...blocks.slice(0, start)]
    if (result.before.trim() !== '') before.push({ kind: 'text', text: result.before })
    return <>
      {before.length > 0 && <Original {...props} node={{ ...node, data: { ...node.data, blocks: before } }} />}
      <section className="dsh-mail-task-result" aria-labelledby={headingId}>
        <h3 className="dsh-mail-task-result-title" id={headingId}>{title()}</h3>
        <Original {...props} node={{ ...node, data: { ...node.data, blocks: [{ kind: 'text', text: result.result }] } }} />
      </section>
    </>
  }
}

/** Follow the host renderer's lifetime, including delayed loading, reload and plugin removal. */
export function registerTaskResultCard(ctx: Context, title: () => string): void {
  ctx.effect(() => {
    const style = document.createElement('style')
    style.textContent = css
    document.head.append(style)
    return () => { style.remove() }
  }, 'mail: task result styles')
  ctx.effect(() => ctx.slots.inject('conversation.chat.node', () => {
    let source: StoredEntry | undefined
    let unmount: (() => void) | undefined
    const refresh = (): void => {
      const shipped = ctx.slots.entries('conversation.chat.node').find(entry =>
        entry.options.key === 'assistant-step' && (entry.options.priority ?? 0) === 0)
      if (shipped === source) return
      unmount?.()
      unmount = undefined
      source = shipped
      if (shipped === undefined) return
      const Wrapped = taskResultRenderer(shipped.component as ComponentType<TaskResultMessageProps>, title)
      // StoredEntry erases the host's owner types; reuse its complete face and child-slot authorization.
      unmount = ctx.slots.register({
        name: 'conversation.chat.node', key: 'assistant-step', priority: -1,
        locale: shipped.locale, inject: shipped.inject, store: shipped.store,
      } as never, Wrapped as never)
    }
    const unsubscribe = ctx.slots.subscribe('conversation.chat.node', refresh)
    refresh()
    return () => {
      unsubscribe()
      unmount?.()
    }
  }), 'mail: task result renderer')
}

const css = `
.dsh-mail-task-result {
  min-width: 0;
  margin: 12px 0;
  padding: 16px 20px;
  border: 0.5px solid var(--dsw-alias-settings-card-stroke);
  border-radius: var(--dsw-radius-xl);
  background: var(--dsw-alias-settings-card-fill);
  color: var(--dsw-alias-label-primary);
}
.dsh-mail-task-result-title {
  margin: 0 0 8px;
  font-size: 13px;
  line-height: 20px;
  font-weight: 600;
  color: var(--dsw-alias-label-secondary);
}
`
