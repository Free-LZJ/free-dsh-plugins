// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis'
import '@deepseek-ai/dsh-client-ui-renderer/client'
import { MarkdownText } from '@deepseek-ai/dsh-client-ui-primitives'
import { act, type ComponentType } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { registerTaskResultCard, taskResultRenderer, type TaskResultMessageProps } from '../src/client/task-result-card.tsx'

const contexts: Context[] = []
const roots: Root[] = []
const labels = { code: { copyLabel: '复制', copiedLabel: '已复制' }, footnotes: '注释' }

afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => { root.unmount() })
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

function original(props: TaskResultMessageProps) {
  return <>{props.node.data.blocks.map((block, index) => block.kind === 'text'
    ? <MarkdownText key={index} text={block.text ?? ''} labels={labels} />
    : <div key={index} data-kind={block.kind}>{block.kind === 'reasoning' ? block.text : ''}</div>)}</>
}

function message(text: string, status: TaskResultMessageProps['node']['data']['status'] = 'settled'): TaskResultMessageProps {
  return { node: { data: { status, blocks: [{ kind: 'text', text }] } } }
}

function mount() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  return { container, root }
}

describe('task result presentation', () => {
  it('renders history as one accessible card, preserving reasoning, Markdown and the recorded message', async () => {
    const { container, root } = mount()
    const Original = vi.fn(original)
    const Wrapped = taskResultRenderer(Original, () => '任务结果')
    const props = {
      ...message(''),
      node: { id: 'original-node', data: {
        status: 'settled' as const, finalNode: { messageId: 'original-message' },
        blocks: [
          { kind: 'reasoning', text: '过程' },
          { kind: 'text', text: '完成检查。\n<task-' },
          { kind: 'text', text: 'result>**已合并**，`>=0.2.2-rc.1 <0.2.3-0`；[报告](https://example.com)</task-result>' },
        ] satisfies TaskResultMessageProps['node']['data']['blocks'],
      } },
      openFile: vi.fn(), useDisclosure: vi.fn(), renderSlot: vi.fn(), t: vi.fn(),
    }
    const saved = JSON.stringify(props.node)
    await act(async () => { root.render(<Wrapped {...props} />) })
    const card = container.querySelector('section')!
    expect(card).not.toBeNull()
    expect(container.querySelectorAll('section')).toHaveLength(1)
    expect(document.getElementById(card.getAttribute('aria-labelledby')!)?.textContent).toBe('任务结果')
    expect(card.querySelector('strong')?.textContent).toBe('已合并')
    expect(card.querySelector('code')?.textContent).toBe('>=0.2.2-rc.1 <0.2.3-0')
    expect(card.querySelector('a')?.href).toBe('https://example.com/')
    expect(container.querySelectorAll('[data-kind="reasoning"]')).toHaveLength(1)
    expect(card.querySelector('[data-kind="reasoning"]')).toBeNull()
    expect(container.textContent).not.toContain('<task-result>')
    expect(container.textContent).toContain('完成检查。')
    expect(JSON.stringify(props.node)).toBe(saved)
    for (const [received] of Original.mock.calls) {
      expect(received).toMatchObject({ openFile: props.openFile, renderSlot: props.renderSlot, t: props.t })
      expect(received.node.data).toMatchObject({ finalNode: props.node.data.finalNode })
    }
  })

  it('leaves streaming and interrupted replies alone, then converts a settled reply and updates its locale', async () => {
    const { container, root } = mount()
    let title = '任务结果'
    const Wrapped = taskResultRenderer(original, () => title)
    for (const status of ['running', 'interrupted'] as const) {
      await act(async () => { root.render(<Wrapped {...message('<task-result>结论</task-result>', status)} />) })
      expect(container.querySelector('section')).toBeNull()
    }
    await act(async () => { root.render(<Wrapped {...message('<task-result>结论</task-result>')} />) })
    expect(container.querySelector('section')?.textContent).toBe('任务结果结论')
    title = 'Task result'
    await act(async () => { root.render(<Wrapped {...message('<task-result>结论</task-result>')} />) })
    expect(container.querySelector('h3')?.textContent).toBe('Task result')
    await act(async () => { root.render(<Wrapped {...message('<task-result>结论</task-result>')} groupPart="reasoning" />) })
    expect(container.querySelector('section')).toBeNull()
  })

  it('keeps ordinary messages and unsafe HTML on the host rendering path', async () => {
    const { container, root } = mount()
    const Original = vi.fn(original)
    const Wrapped = taskResultRenderer(Original, () => '任务结果')
    const props = message('普通回复')
    await act(async () => { root.render(<Wrapped {...props} />) })
    expect(Original.mock.calls[0]?.[0].node).toBe(props.node)
    await act(async () => {
      root.render(<Wrapped {...message('<task-result><script>alert(1)</script>\n[坏链接](javascript:alert)</task-result>')} />)
    })
    expect(container.querySelector('section')).not.toBeNull()
    expect(container.querySelector('script')).toBeNull()
    expect(container.querySelector('a[href^="javascript:"]')).toBeNull()
  })
})

describe('task result renderer registration', () => {
  it('follows late host loading and replacement, shares its injection and restores it on unload', async () => {
    const table = (globalThis as { __DSH_TEST_MODULES__?: { get(id: string): unknown } }).__DSH_TEST_MODULES__
    const renderer = table?.get('@deepseek-ai/dsh-client-ui-renderer') as typeof import('@deepseek-ai/dsh-client-ui-renderer/client')
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(renderer.SlotRegistry).await()
    const slots = ctx.slots
    const plugin = ctx.plugin({ inject: ['slots'], apply: (inner: Context) => registerTaskResultCard(inner, () => '任务结果') })
    await plugin.await()
    const declare = slots.register({
      name: 'root', children: { 'conversation.chat.node': { kind: 'keyed', scope: 'session' } },
    } as never, () => null)
    const face = { fileMentions: vi.fn(), hooks: { presentation: {} } }
    const inject = () => face
    const children = { 'conversation.chat.reasoning.body': { kind: 'single', scope: 'session' } } as const
    const register = (component: ComponentType<TaskResultMessageProps>) => slots.register({
      name: 'conversation.chat.node', key: 'assistant-step', locale: 'chat', inject, children,
    } as never, component as never)
    const first = register(original)
    await vi.waitFor(() => expect(slots.entries('conversation.chat.node')).toHaveLength(2))
    const wrapper = slots.entries('conversation.chat.node')[0]!
    expect(wrapper.component).not.toBe(original)
    expect(wrapper.inject).toBe(inject)
    expect(wrapper.locale).toBe('chat')
    first()
    await vi.waitFor(() => expect(slots.entries('conversation.chat.node')).toHaveLength(0))
    const next = () => <p>Replacement</p>
    register(next)
    await vi.waitFor(() => expect(slots.entries('conversation.chat.node')).toHaveLength(2))
    expect(slots.entries('conversation.chat.node')[0]?.component).not.toBe(wrapper.component)
    const stopChild = slots.register({ name: 'conversation.chat.reasoning.body' } as never, () => null)
    await plugin.dispose()
    expect(slots.entries('conversation.chat.node').map(entry => entry.component)).toEqual([next])
    expect(slots.entries('conversation.chat.reasoning.body')).toHaveLength(1)
    stopChild()
    declare()
  })
})
