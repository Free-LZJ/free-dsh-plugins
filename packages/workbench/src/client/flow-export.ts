/**
 * 导出画布：算「该截多大一块」和「文件叫什么」。
 *
 * 画布上看到的东西只能看不能带走——想把它贴进周报、发给同事、放进复盘文档，
 * 得先变成一张图。这一份只管两件不需要 DOM 的事：**取景框**（所有卡片的外接矩形，
 * 外加一圈留白）和**文件名**（图名 + 时间戳，同一个名字不会互相覆盖）。
 *
 * 真正的光栅化在画布组件里用 `html-to-image` 做：那是唯一能拿到真实渲染结果的地方。
 *
 * @module @free-dsh-plugins/dsh-workbench/client/flow-export
 */

/** 一块矩形，单位与画布坐标一致。 */
export interface ExportBox {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** 卡片尺寸；由调用方从画布那一份传进来，这里不重复定义。 */
export interface ExportSize {
  readonly width: number
  readonly height: number
}

/** 取景框外留的白：够放下分区带的标签，又不至于四周空空。 */
export const EXPORT_PADDING = 32

/**
 * 所有卡片的外接矩形，外加一圈留白。
 *
 * 只算卡片、不算分区带：带是按卡片算出来的，卡片装得下，带就装得下。
 * @param nodes - 画布上的卡片（只用到坐标）。
 * @param size - 卡片尺寸。
 * @param padding - 四边留白；不给就用 {@link EXPORT_PADDING}。
 * @returns 取景框；没有卡片时是 0×0 的框。
 */
export function exportBoxOf(
  nodes: readonly { readonly x: number; readonly y: number }[],
  size: ExportSize,
  padding: number = EXPORT_PADDING,
): ExportBox {
  if (nodes.length === 0) return { x: 0, y: 0, width: 0, height: 0 }
  let left = Number.POSITIVE_INFINITY
  let top = Number.POSITIVE_INFINITY
  let right = Number.NEGATIVE_INFINITY
  let bottom = Number.NEGATIVE_INFINITY
  for (const node of nodes) {
    left = Math.min(left, node.x)
    top = Math.min(top, node.y)
    right = Math.max(right, node.x + size.width)
    bottom = Math.max(bottom, node.y + size.height)
  }
  return {
    x: left - padding,
    y: top - padding,
    width: right - left + padding * 2,
    height: bottom - top + padding * 2,
  }
}

/**
 * 导出文件名。
 *
 * 用图名做主干，接上到秒的时间戳：同一张图导两次不会互相覆盖，翻聊天记录时也认得出
 * 哪张是新的。文件名里的路径分隔符、控制字符要先换掉——它们会让下载直接失败。
 * @param title - 图名；空的话退回 `workflow`。
 * @param at - 导出时刻。
 * @returns 形如 `邮件分诊-20261126-181530.png`。
 */
export function exportFileName(title: string, at: Date): string {
  const stem = safeStem(title)
  const pad = (value: number): string => String(value).padStart(2, '0')
  const stamp = `${String(at.getFullYear())}${pad(at.getMonth() + 1)}${pad(at.getDate())}`
    + `-${pad(at.getHours())}${pad(at.getMinutes())}${pad(at.getSeconds())}`
  return `${stem}-${stamp}.png`
}

/** 换掉文件名里不能出现的字符，并把空白收成短横。 */
function safeStem(title: string): string {
  const cleaned = title
    // 各平台的非法字符集；控制字符一并抹掉。
    .replaceAll(/[\\/:*?"<>|]/g, '')
    .replaceAll(/[\u0000-\u001f]/g, '')
    .trim()
    .replaceAll(/\s+/g, '-')
  return cleaned === '' ? 'workflow' : cleaned
}
