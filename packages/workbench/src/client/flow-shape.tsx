/**
 * 节点形状：用轮廓本身表示「这是什么类型的节点」。
 *
 * **为什么还要形状**：分组已经有颜色，但整张图缩到 0.2 倍看全貌时，颜色只剩几团
 * 分不清的色块；轮廓在同样的缩放下仍然可辨（菱形、矩形、胶囊一眼不同）。形状是给
 * 「远处看结构」用的，颜色是给「近处看分组」用的，两者不互相替代。
 *
 * **所有形状共用一个包围盒**（{@link NODE_WIDTH} × {@link NODE_HEIGHT}）：布局算间距、
 * 连线走廊算避让、拖拽命中区都按那个盒子，换形状不换盒子，才不会连带改一遍布局。
 * 代价是菱形里能放字的宽度只有中间一段，长标题会挤——所以卡片里给每种形状留了不同的
 * 文字安全区（{@link insetOf}）。
 *
 * @module @free-dsh-plugins/dsh-workbench/client/flow-shape
 */

/** 五种轮廓。 */
export type NodeShape = 'rect' | 'capsule' | 'diamond' | 'hexagon' | 'double'

/** 矩形圆角：对应主题里的 `--dsw-radius-lg`（R16），形状与卡片其它圆角同源。 */
const RECT_RADIUS = 16

/** 双框的内框圆角：对应 `--dsw-radius-md`（R12）。 */
const INNER_RADIUS = 12

/** 双框内外圈的距离。 */
const INNER_GAP = 6

/**
 * 类型 → 形状。没列到的按分组兜底。
 *
 * 只认内置控制节点的类型名（`start` / `end` / `if` / `switch` / `loop` /
 * `workflow`）：连接器注册的动作节点类型名是它自己的，这里不该认识。
 */
const SHAPE_BY_TYPE: Readonly<Record<string, NodeShape>> = {
  start: 'capsule',
  end: 'capsule',
  if: 'diamond',
  switch: 'diamond',
  loop: 'hexagon',
  workflow: 'double',
}

/**
 * 这一格该画成什么形状。
 * @param group - 节点分组（`trigger` / `control` / `action`）。
 * @param type - 节点类型名。
 * @returns 轮廓。
 */
export function shapeOf(group: string, type: string): NodeShape {
  const byType = SHAPE_BY_TYPE[type]
  if (byType !== undefined) return byType
  // 触发器就是「事件从这里进来」，跟开始/结束同一个轮廓语义：一头一尾。
  return group === 'trigger' ? 'capsule' : 'rect'
}

/** 描边宽度；`preserveAspectRatio` 关掉了，所以这里写的就是屏幕像素。 */
export const OUTLINE_STROKE = 1

/**
 * 轮廓路径。返回多条是因为「双框」本质上就是两个矩形。
 * @param shape - 轮廓。
 * @param width - 包围盒宽。
 * @param height - 包围盒高。
 * @returns 一到两条 `d`；第一条是主轮廓，发光与选中都作用在它上面。
 */
export function outlinePaths(shape: NodeShape, width: number, height: number): readonly string[] {
  const w = round(width)
  const h = round(height)
  if (shape === 'capsule') {
    const r = round(Math.min(height / 2, width / 2))
    return [`M${r} 0 H${round(width - r)} A${r} ${r} 0 0 1 ${round(width - r)} ${h} H${r} A${r} ${r} 0 0 1 ${r} 0 Z`]
  }
  if (shape === 'diamond') {
    // 顶点内缩一像素：尖角压在包围盒边上时，描边有一半会被裁掉。
    return [`M${round(width / 2)} 1 L${round(width - 1)} ${round(height / 2)} L${round(width / 2)} ${round(height - 1)} L1 ${round(height / 2)} Z`]
  }
  if (shape === 'hexagon') {
    const cut = round(height / 2)
    return [`M${cut} 0 H${round(width - cut)} L${w} ${round(height / 2)} L${round(width - cut)} ${h} H${cut} L0 ${round(height / 2)} Z`]
  }
  if (shape === 'double') {
    return [
      roundedRect(0, 0, width, height, RECT_RADIUS),
      roundedRect(INNER_GAP, INNER_GAP, width - INNER_GAP * 2, height - INNER_GAP * 2, INNER_RADIUS),
    ]
  }
  return [roundedRect(0, 0, width, height, RECT_RADIUS)]
}

/**
 * 文字安全区：形状里能放字的那一段离包围盒左右边各多远。
 *
 * 菱形最吃亏：它在垂直中央最宽、往上下各收一截，两行字的高度处只剩约六成宽，
 * 所以左右各让掉一截，宁可窄一点也不能让字压到斜边上。
 * @param shape - 轮廓。
 * @returns 左右内缩的像素数。
 */
export function insetOf(shape: NodeShape): number {
  if (shape === 'capsule') return 56
  if (shape === 'diamond') return 60
  if (shape === 'hexagon') return 48
  if (shape === 'double') return INNER_GAP + 12
  return 14
}

/** 图例上的条目：形状，以及它代表什么。 */
export const SHAPE_LEGEND: readonly { readonly shape: NodeShape; readonly label: string }[] = [
  { shape: 'capsule', label: '入口' },
  { shape: 'diamond', label: '分支' },
  { shape: 'hexagon', label: '循环' },
  { shape: 'double', label: '子流程' },
  { shape: 'rect', label: '动作' },
]

/** 圆角矩形的 `d`。 */
function roundedRect(x: number, y: number, width: number, height: number, radius: number): string {
  const r = round(Math.min(radius, width / 2, height / 2))
  const l = round(x)
  const t = round(y)
  const rr = round(x + width)
  const bb = round(y + height)
  return [
    `M${round(l + r)} ${t}`,
    `H${round(rr - r)}`,
    `A${r} ${r} 0 0 1 ${rr} ${round(t + r)}`,
    `V${round(bb - r)}`,
    `A${r} ${r} 0 0 1 ${round(rr - r)} ${bb}`,
    `H${round(l + r)}`,
    `A${r} ${r} 0 0 1 ${l} ${round(bb - r)}`,
    `V${round(t + r)}`,
    `A${r} ${r} 0 0 1 ${round(l + r)} ${t}`,
    'Z',
  ].join(' ')
}

/** 保留一位小数：路径字符串短一点，DPR 缩放下的差异肉眼看不出来。 */
function round(value: number): number {
  return Math.round(value * 10) / 10
}
