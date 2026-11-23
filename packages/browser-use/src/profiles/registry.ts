/**
 * 浏览器通道注册表：装配处注册实现，内核按 id 取，不认识 `if (id === …)`。
 *
 * @module @free-lzj/dsh-browser-use/profiles/registry
 */

import type { BrowserChannel } from './contract.ts'

/** 通道集合；注册顺序即缺省优先级。 */
export class BrowserChannelRegistry {
  private readonly channels = new Map<string, BrowserChannel>()

  /**
   * 登记一个通道。
   * @param channel - 通道实现。
   */
  register(channel: BrowserChannel): void {
    if (this.channels.has(channel.id)) {
      throw new Error(`通道 id 重复：${channel.id}`)
    }
    this.channels.set(channel.id, channel)
  }

  /**
   * 按 id 取通道。
   * @param id - 通道 id。
   * @returns 通道；没登记过时 undefined。
   */
  get(id: string): BrowserChannel | undefined {
    return this.channels.get(id)
  }

  /** 按注册顺序列出全部通道。 */
  list(): readonly BrowserChannel[] {
    return [...this.channels.values()]
  }
}
