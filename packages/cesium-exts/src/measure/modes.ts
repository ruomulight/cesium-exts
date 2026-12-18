/**
 * 各测量模式允许的节点数量范围。
 *
 * 固定点数的模式在达到 `max` 时自动结束；
 * `max` 为 `Infinity` 的多点模式需要右键或 Enter 手动完成。
 */
export const measurementModes = {
  /** 单点坐标测量。 */
  coordinate: { min: 1, max: 1 },
  /** 两点空间直线距离。 */
  distance: { min: 2, max: 2 },
  /** 两点忽略高度的椭球测地距离。 */
  horizontal: { min: 2, max: 2 },
  /** 两点高差（终点减起点）。 */
  height: { min: 2, max: 2 },
  /** 两点空间直线、水平距离、高差及仰角。 */
  triangle: { min: 2, max: 2 },
  /** 三点以第二点为顶点的空间夹角。 */
  angle: { min: 3, max: 3 },
  /** 任意多点空间折线。 */
  polyline: { min: 2, max: Infinity },
  /** 至少三点组成的简单多边形区域。 */
  area: { min: 3, max: Infinity },
  /** 沿地形采样的剖面线。 */
  profile: { min: 2, max: Infinity }
} as const;
