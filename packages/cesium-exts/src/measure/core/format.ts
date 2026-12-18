import { Cartesian2, Color } from "cesium";

import type { MeasurementMode, MeasurementStyle, MeasurementUnits, MeasurementValues } from "../types";

/** 各长度单位换算为米的系数。 */
const meters = { m: 1, km: 1000, ft: 0.3048, mi: 1609.344 };
/** 各面积单位换算为平方米的系数。 */
const squareMeters = { "m²": 1, "km²": 1e6, ha: 1e4, "ft²": 0.3048 ** 2, acre: 4046.8564224 };

/**
 * 合并默认单位配置并校验单位与精度是否合法。
 *
 * @param options - 需要覆盖的单位与精度字段
 * @returns 填充默认值后的完整单位配置
 * @throws RangeError 单位不在支持列表，或精度不是 `0–12` 的整数时抛出
 */
export function resolveUnits(options: Partial<MeasurementUnits> = {}): MeasurementUnits {
  const units: MeasurementUnits = {
    length: "m",
    area: "m²",
    angle: "deg",
    precision: 2,
    coordinatePrecision: 6,
    ...options
  };
  if (
    !Object.hasOwn(meters, units.length) ||
    !Object.hasOwn(squareMeters, units.area) ||
    (units.angle !== "deg" && units.angle !== "rad")
  ) {
    throw new RangeError("Invalid measurement unit");
  }
  for (const digits of [units.precision, units.coordinatePrecision]) {
    if (!Number.isInteger(digits) || digits < 0 || digits > 12) {
      throw new RangeError("Measurement precision must be an integer from 0 to 12");
    }
  }
  return units;
}

/**
 * 合并默认样式配置并校验尺寸参数。
 *
 * @param options - 需要覆盖的样式字段
 * @returns 填充默认值后的完整样式配置
 * @throws RangeError 线宽或节点尺寸不是正数时抛出
 */
export function resolveStyle(options: Partial<MeasurementStyle> = {}): MeasurementStyle {
  const style = {
    lineColor: Color.CYAN,
    lineWidth: 3,
    fillColor: Color.CYAN.withAlpha(0.2),
    pointColor: Color.WHITE,
    pointSize: 10,
    labelColor: Color.WHITE,
    labelBackground: new Color(0.03, 0.07, 0.13, 0.85),
    font: "14px sans-serif",
    pixelOffset: new Cartesian2(0, -20),
    showPoints: true,
    showSegments: true,
    ...options
  };
  if (![style.lineWidth, style.pointSize].every(value => Number.isFinite(value) && value > 0)) {
    throw new RangeError("Measurement line width and point size must be positive");
  }
  return style;
}

/**
 * 将米制长度按显示单位格式化。
 *
 * @param value - 长度（米）
 * @param units - 显示单位与精度
 * @returns 带单位后缀的格式化文本
 */
export function formatLength(value: number, units: MeasurementUnits): string {
  return `${(value / meters[units.length]).toFixed(units.precision)} ${units.length}`;
}

/**
 * 将角度按显示单位格式化。
 *
 * @param value - 角度（度）
 * @param units - 显示单位与精度
 * @returns 度（`°`）或弧度（`rad`）格式的文本
 */
export function formatAngle(value: number, units: MeasurementUnits): string {
  return units.angle === "deg"
    ? `${value.toFixed(units.precision)}°`
    : `${((value * Math.PI) / 180).toFixed(units.precision)} rad`;
}

/**
 * 根据测量类型和显示单位生成主标注文本，支持未完成的预览数据。
 *
 * 高度使用长度单位，面积使用面积单位，角度按 `angle` 单位显示；
 * 缺少对应测量值（例如预览节点不足）时返回空字符串。
 *
 * @param mode - 测量模式
 * @param values - 计算得到的原始测量值
 * @param options - 显示单位与精度覆盖项
 * @returns 可直接显示在标签上的多行文本
 */
export function formatMeasurement(
  mode: MeasurementMode,
  values: MeasurementValues,
  options?: Partial<MeasurementUnits>
): string {
  const units = resolveUnits(options);
  const { coordinates, distance, horizontalDistance, heightDifference, angle, area, perimeter } = values;
  const length = (value: number) => formatLength(value, units);
  switch (mode) {
    case "coordinate": {
      const point = coordinates[0];
      if (!point) return "";
      const lon = point.longitude.toFixed(units.coordinatePrecision);
      const lat = point.latitude.toFixed(units.coordinatePrecision);
      return `经度 ${lon}°\n纬度 ${lat}°\n高度 ${length(point.height)}`;
    }
    case "angle":
      return angle === undefined ? "" : `夹角 ${formatAngle(angle, units)}`;
    case "area": {
      if (area === undefined || perimeter === undefined) return "";
      const value = (area / squareMeters[units.area]).toFixed(units.precision);
      return `面积 ${value} ${units.area}\n周长 ${length(perimeter)}`;
    }
    case "horizontal":
      return horizontalDistance === undefined ? "" : `水平距离 ${length(horizontalDistance)}`;
    case "height":
      return heightDifference === undefined ? "" : `高差 ${length(heightDifference)}`;
    case "triangle": {
      if (distance === undefined || horizontalDistance === undefined || heightDifference === undefined) return "";
      const elevation = angle === undefined ? "" : `\n仰角 ${formatAngle(angle, units)}`;
      return `直线 ${length(distance)}\n水平 ${length(horizontalDistance)}\n高差 ${length(heightDifference)}${elevation}`;
    }
    default:
      return distance === undefined ? "" : `${mode === "distance" ? "距离" : "总长"} ${length(distance)}`;
  }
}
