import type { Cartesian2, Cartesian3, Cartographic, Color, Ellipsoid } from "cesium";

import type { measurementModes } from "./modes";

/** 支持的测量模式名称。 */
export type MeasurementMode = keyof typeof measurementModes;

/**
 * 经纬度与椭球高表示的测量坐标。
 *
 * 经纬度为十进制度，高度为椭球高（米）。
 */
export interface MeasurementCoordinate {
  /** 经度（度）。 */
  longitude: number;
  /** 纬度（度）。 */
  latitude: number;
  /** 椭球高（米）。 */
  height: number;
}

/**
 * 地形剖面采样点：在测量坐标基础上增加累计水平距离。
 */
export interface ProfileSample extends MeasurementCoordinate {
  /** 从起点沿路径累计的水平距离（米）。 */
  distance: number;
}

/**
 * {@link calculateMeasurement} 的可选计算参数。
 */
export interface MeasurementCalculationOptions {
  /** 参考椭球，默认使用 `Ellipsoid.default`。 */
  ellipsoid?: Ellipsoid;
  /** 按路径顺序排列，包含所有原始节点的地形采样点；用于贴地距离与剖面计算。 */
  samples?: readonly Cartographic[];
}

/**
 * 测量计算得到的原始数值。
 *
 * 数值始终使用米、平方米和度；未达到对应模式所需点数时，相应字段为空。
 */
export interface MeasurementValues {
  /** 各原始节点对应的经纬度高程。 */
  coordinates: MeasurementCoordinate[];
  /** 空间直线或折线总长（米）。 */
  distance?: number;
  /** 忽略高度的椭球测地距离或剖面累计水平距离（米）。 */
  horizontalDistance?: number;
  /** 终点椭球高减去起点椭球高（米）。 */
  heightDifference?: number;
  /** 三点空间夹角或三角测量的仰角（度）。 */
  angle?: number;
  /** 简单多边形在椭球面上的投影面积近似值（平方米）。 */
  area?: number;
  /** 区域周长（米）。 */
  perimeter?: number;
  /** 折线各段长度（米），与原始节点一一对应。 */
  segments?: number[];
  /** 剖面采样点列表；仅 `profile` 模式生成。 */
  profile?: ProfileSample[];
}

/**
 * 已完成或预览中的测量结果，包含原始数值与展示状态。
 */
export interface MeasurementResult extends MeasurementValues {
  /** 结果唯一标识。 */
  id: string;
  /** 测量模式。 */
  mode: MeasurementMode;
  /** 节点世界坐标（`Cartesian3`）；贴地测量完成后会更新为采样后的坐标。 */
  positions: Cartesian3[];
  /** 是否启用贴地拾取及地形采样。 */
  clampToGround: boolean;
  /** 当前显示单位下的主标注文本。 */
  text: string;
  /**
   * 地形采样状态。
   *
   * - `"none"`：未使用地形；
   * - `"pending"`：正在异步采样；
   * - `"sampled"`：已从地形服务获取高程；
   * - `"fallback"`：服务失败或缺失数据，使用已加载地形或节点插值高程。
   */
  terrain: "none" | "pending" | "sampled" | "fallback";
}

/**
 * 测量结果的显示单位与精度设置。原始数值不受此配置影响。
 */
export interface MeasurementUnits {
  /** 长度单位。 */
  length: "m" | "km" | "ft" | "mi";
  /** 面积单位。 */
  area: "m²" | "km²" | "ha" | "ft²" | "acre";
  /** 角度单位。 */
  angle: "deg" | "rad";
  /** 长度、面积等数值的小数位数（0–12），默认 `2`。 */
  precision: number;
  /** 经纬度标注的小数位数（0–12），默认 `6`。 */
  coordinatePrecision: number;
}

/**
 * 测量图形的样式配置。
 */
export interface MeasurementStyle {
  /** 线条颜色。 */
  lineColor: Color;
  /** 线条宽度（像素）。 */
  lineWidth: number;
  /** 区域填充颜色。 */
  fillColor: Color;
  /** 节点颜色。 */
  pointColor: Color;
  /** 节点尺寸（像素）。 */
  pointSize: number;
  /** 标注文字颜色。 */
  labelColor: Color;
  /** 标注背景颜色。 */
  labelBackground: Color;
  /** 标注字体。 */
  font: string;
  /** 主标注相对节点的像素偏移。 */
  pixelOffset: Cartesian2;
  /** 是否显示折线各分段长度标注。 */
  showSegments: boolean;
  /** 是否显示节点及其拖动编辑能力。 */
  showPoints: boolean;
}

/**
 * 单项测量创建时的通用选项。
 */
export interface MeasurementOptions {
  /** 贴地拾取并在完成后采样地形；剖面模式始终贴地。 */
  clampToGround?: boolean;
}

/**
 * {@link MeasurementTool} 的初始化选项。
 */
export interface MeasurementToolOptions extends MeasurementOptions {
  /** 显示单位与精度覆盖项。 */
  units?: Partial<MeasurementUnits>;
  /** 图形样式覆盖项。 */
  style?: Partial<MeasurementStyle>;
  /** 地形采样间距（米），默认 `30`。 */
  sampleSpacing?: number;
  /** 每条路径的采样点数上限，默认 `512`；始终保留原始节点。 */
  maxSamples?: number;
  /** 无可用瓦片层级信息时使用的地形层级，默认 `12`。 */
  terrainLevel?: number;
  /** 是否允许鼠标拖动已完成测量的节点，默认开启。 */
  editable?: boolean;
}

/**
 * {@link MeasurementTool.changed} 事件携带的数据。
 */
export interface MeasurementEvent {
  /**
   * 事件类型：
   * `start` 开始绘制、`preview` 更新预览、`finish` 完成、`edit` 编辑、
   * `sample` 地形采样完成、`cancel` 取消、`clear` 清除、`update` 样式/单位或地形源更新。
   */
  type: "start" | "preview" | "finish" | "edit" | "sample" | "cancel" | "clear" | "update";
  /** 相关测量结果；部分事件（如 `start`、`cancel`、`clear`、`update`）可能不携带结果。 */
  result?: MeasurementResult;
}
