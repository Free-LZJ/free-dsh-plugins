/**
 * 内置的三个浏览器通道。新增一个浏览器只加一个文件，然后到 `index.ts` 的装配处
 * 登记一行——这就是「实现」层唯一的改动点。
 *
 * @module @free-lzj/dsh-browser-use/profiles/channels
 */

import type { BrowserChannel } from './contract.ts'

/** Edge（Windows 上用户多半用的就是它，所以排第一位）。 */
export const edgeChannel: BrowserChannel = {
  id: 'edge',
  label: 'Microsoft Edge',
  candidates: platform => {
    if (platform === 'win32') {
      return [
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      ]
    }
    if (platform === 'darwin') {
      return ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']
    }
    return ['/usr/bin/microsoft-edge', '/opt/microsoft/msedge/msedge', '/usr/bin/microsoft-edge-stable']
  },
}

/** Google Chrome。 */
export const chromeChannel: BrowserChannel = {
  id: 'chrome',
  label: 'Google Chrome',
  candidates: platform => {
    if (platform === 'win32') {
      return [
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      ]
    }
    if (platform === 'darwin') {
      return ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
    }
    return ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable']
  },
}

/** Chromium 本体（Linux 上常见；Windows 没有官方安装位置，靠 env 覆盖）。 */
export const chromiumChannel: BrowserChannel = {
  id: 'chromium',
  label: 'Chromium',
  candidates: platform => {
    if (platform === 'win32') return []
    if (platform === 'darwin') return ['/Applications/Chromium.app/Contents/MacOS/Chromium']
    return ['/usr/bin/chromium', '/usr/bin/chromium-browser']
  },
}
