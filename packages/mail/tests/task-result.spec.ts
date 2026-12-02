import { describe, expect, it } from 'vitest'
import { splitTaskResult } from '../src/client/task-result.ts'

describe('mail task result marker', () => {
  it('reads the reported conclusion without losing Markdown', () => {
    const result = '本地 main 已 merge 到 upstream/main（合并提交 c7c2283），`>=0.2.2-rc.1 <0.2.3-0`，565 通过、9 个失败；未推送 origin。'
    expect(splitTaskResult(`过程\r\n\r\n<task-result>${result}</task-result>  \r\n`))
      .toEqual({ before: '过程\r\n', result })
  })

  it('accepts a result-only reply and a multiline conclusion after a closed code example', () => {
    expect(splitTaskResult('<task-result>完成</task-result>')).toEqual({ before: '', result: '完成' })
    const before = '```xml\n<task-result>示例</task-result>\n```'
    expect(splitTaskResult(`${before}\n<task-result>**已处理**\n\n- [报告](https://example.com)\n</task-result>`))
      .toEqual({ before, result: '**已处理**\n\n- [报告](https://example.com)' })
  })

  it.each([
    '普通回复',
    '<task-result>尚未结束',
    '<task-result> </task-result>',
    '示例：<task-result>结论</task-result>',
    '`<task-result>示例</task-result>`',
    '> <task-result>引用</task-result>',
    '    <task-result>缩进代码</task-result>',
    '```xml\n<task-result>代码</task-result>',
    '~~~\n<task-result>代码</task-result>',
    '````xml\n```\n<task-result>仍在代码中</task-result>',
    '<task-result>前一条</task-result>\n<task-result>后一条</task-result>',
    '<task-result>结论</task-result>\n后面还有正文',
    '\\<task-result>转义标签</task-result>',
  ])('leaves incomplete, quoted or ambiguous content unchanged: %s', text => {
    expect(splitTaskResult(text)).toBeUndefined()
  })
})
