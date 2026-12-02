/**
 * 拉起 `bsk` 时交给它的环境。
 *
 * 钉住三条默认值：「关掉 bsk 自我升级」——扩展是固定构建，daemon 一旦自我升到下一个
 * 协议世代，整套浏览器工具会在握手阶段静默失效；「拉长 daemon 空闲窗口」——默认 10 分钟
 * 就退场，关掉浏览器开个会回来 daemon 已经不在，下一次调用只能等冷启动，在拉不起子进程
 * 的宿主里则直接失败；「两个 bsk mcp 子进程共用一个 caller scope」——否则菜单和工具各自
 * 开会话，多出一个常驻会话，扩展里的借用校验还会把「借用户窗口的页」判成抢别人的窗口。
 * 三条都只在用户没表态时补。
 */

import { describe, expect, it } from 'vitest'
import { bskEnv, bskScopeEnv, bskScopeName } from '../src/index.ts'

/** 没设 `BSK_SCOPE` 时应当补上的那个名字。 */
const hostScope = `dsh-host-${process.pid}`

describe('bskEnv', () => {
  it('fills every default when the person never said anything', () => {
    expect(bskEnv({ PATH: '/usr/bin' })).toEqual({
      PATH: '/usr/bin',
      BSK_AUTO_UPDATE: 'off',
      BSK_DAEMON_IDLE: '12h',
      BSK_SCOPE: hostScope,
    })
  })

  it('does not mutate the environment it was handed', () => {
    const env: NodeJS.ProcessEnv = { PATH: '/usr/bin' }
    bskEnv(env)
    expect(env['BSK_AUTO_UPDATE']).toBeUndefined()
    expect(env['BSK_DAEMON_IDLE']).toBeUndefined()
    expect(env['BSK_SCOPE']).toBeUndefined()
  })

  it('passes an explicit auto-update choice through, still filling the rest', () => {
    for (const value of ['off', 'on', '0', '']) {
      const env: NodeJS.ProcessEnv = { BSK_AUTO_UPDATE: value }
      expect(bskEnv(env)).toEqual({
        BSK_AUTO_UPDATE: value,
        BSK_DAEMON_IDLE: '12h',
        BSK_SCOPE: hostScope,
      })
    }
  })

  it('passes an explicit daemon idle window through, still turning auto-update off', () => {
    for (const value of ['10m', '2h', 'off', '']) {
      const env: NodeJS.ProcessEnv = { BSK_DAEMON_IDLE: value }
      expect(bskEnv(env)).toEqual({
        BSK_DAEMON_IDLE: value,
        BSK_AUTO_UPDATE: 'off',
        BSK_SCOPE: hostScope,
      })
    }
  })

  it('leaves an explicit caller scope alone', () => {
    const env: NodeJS.ProcessEnv = { BSK_SCOPE: 'team-a' }
    expect(bskEnv(env)).toEqual({
      BSK_SCOPE: 'team-a',
      BSK_AUTO_UPDATE: 'off',
      BSK_DAEMON_IDLE: '12h',
    })
  })

  it('treats a blank caller scope as unset', () => {
    for (const value of ['', '   ']) {
      const env: NodeJS.ProcessEnv = { BSK_SCOPE: value }
      expect(bskEnv(env)['BSK_SCOPE']).toBe(hostScope)
    }
  })

  it('returns the environment untouched when the person set every one', () => {
    const env: NodeJS.ProcessEnv = { BSK_AUTO_UPDATE: 'on', BSK_DAEMON_IDLE: '10m', BSK_SCOPE: 'team-a' }
    expect(bskEnv(env)).toBe(env)
  })
})

describe('bskScopeName', () => {
  it('names the scope after the Host process by default', () => {
    expect(bskScopeName({})).toBe(hostScope)
  })

  it('prefers the name the person set', () => {
    expect(bskScopeName({ BSK_SCOPE: '  team-a  ' })).toBe('team-a')
  })

  it('ignores a blank name', () => {
    expect(bskScopeName({ BSK_SCOPE: '   ' })).toBe(hostScope)
  })
})

describe('bskScopeEnv', () => {
  it('carries the one variable the MCP client may merge in', () => {
    expect(bskScopeEnv({ PATH: '/usr/bin' })).toEqual({ BSK_SCOPE: hostScope })
  })

  it('agrees with the name bskEnv fills in', () => {
    const env: NodeJS.ProcessEnv = { PATH: '/usr/bin' }
    expect(bskScopeEnv(env)['BSK_SCOPE']).toBe(bskEnv(env)['BSK_SCOPE'])
  })
})
