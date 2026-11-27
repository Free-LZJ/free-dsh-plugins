/**
 * 节点跑一次时能拿到的一切。
 *
 * 一个上下文，所有连接器共用——这是「一条链里混用不同连接器的动作」能成立的原因：
 * `markRead`（mail 提供）与 `session`（dsh 连接器提供）拿到的是**同一个** context，
 * 各自从 `ports` 里取自己那份端口，谁也不认识谁。
 *
 * `ports` 是唯一允许「核心不认识的东西」出现的地方。核心不 import 任何端口类型，
 * 连接器自己收窄（`context.ports.mail as MailPort`）。
 *
 * @module @free-lzj/dsh-decision/task/context
 */

import type { TaskEvent } from './event.ts'
import type { Task } from './record.ts'

/** 一次节点执行的环境。 */
export interface TaskContext {
  /** 这个任务（含它到这里为止的节点）。 */
  readonly task: Task
  /** 触发它的事件；重放时是同一份。 */
  readonly event: TaskEvent
  /** 动作模板里的变量（触发器给的，或规则里写死的）。 */
  readonly vars: Readonly<Record<string, string>>
  /**
   * 不落盘的那一层：邮件正文、HTML 这类大体积或敏感数据。
   *
   * 和图的 `memory` 是同一份——动作节点是图上的节点，它看到的正文必须与上游
   * `mail.fetch` 写进去的是同一个值。任务落盘时丢弃，所以挂起恢复后为空：
   * 动作**不得**把它当成可重放的输入（重放读不到，这是有意的）。
   */
  readonly memory?: Readonly<Record<string, unknown>>
  /** 正在跑的这格。 */
  readonly node: { readonly id: string; readonly kind: string }
  /** 各连接器挂上来的端口；按需取自己那份。 */
  readonly ports: Readonly<Record<string, unknown>>
  /** 现在；测试可以钉死。 */
  readonly now: Date
  /**
   * 唤醒这条链的信号；只有「刚从挂起处续跑」的那一次才有。
   *
   * 动作该拿它判断「这一格我是不是已经做过了」：会话动作就是靠它认出「会话我建过了，
   * 这次只是回来问一句它跑完没有」，否则续跑会把会话再建一遍。
   */
  readonly signal?: Readonly<Record<string, unknown>>
  log(line: string): void
}
