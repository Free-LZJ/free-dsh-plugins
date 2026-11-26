/**
 * 拉起 `bsk` 时交给它的环境。
 *
 * 钉住的是「默认关掉 bsk 自我升级、用户表态就照做」这一条：扩展是固定构建，
 * daemon 一旦自我升到下一个协议世代，整套浏览器工具会在握手阶段静默失效。
 */

import { describe, expect, it } from 'vitest'
import { bskEnv } from '../src/index.ts'

describe('bskEnv', () => {
  it('turns auto-update off when the person never said anything', () => {
    expect(bskEnv({ PATH: '/usr/bin' })).toEqual({ PATH: '/usr/bin', BSK_AUTO_UPDATE: 'off' })
  })

  it('does not mutate the environment it was handed', () => {
    const env: NodeJS.ProcessEnv = { PATH: '/usr/bin' }
    bskEnv(env)
    expect(env['BSK_AUTO_UPDATE']).toBeUndefined()
  })

  it('passes an explicit choice through untouched', () => {
    for (const value of ['off', 'on', '0', '']) {
      const env: NodeJS.ProcessEnv = { BSK_AUTO_UPDATE: value }
      expect(bskEnv(env)).toBe(env)
    }
  })
})
