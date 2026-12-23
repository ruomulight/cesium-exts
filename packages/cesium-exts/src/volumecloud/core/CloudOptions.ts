import type { CloudWeatherMap } from "../weather/weatherMap";

import { GROUND_RADIUS, TOP_RADIUS } from "../../atmosphere/hillaire/atmosphereMedium";

/** 可通过 CloudPrimitive.setOptions 实时调整的参数。 */
export interface CloudSettings {
  /** 天气图的全局云量调节，0 到 1，默认 0.55。 */
  coverage: number;
  /** 消光系数倍率，非负，默认 1。 */
  density: number;
  /** 云底离椭球表面的高度（米），默认 1500。 */
  baseHeight: number;
  /** 云顶高度（米），默认 5200。 */
  topHeight: number;
  /** 初始相机下方的风速（米/秒），同时影响云顶剪切，默认 12，使用 Cesium 模拟时间。 */
  windSpeed: number;
  /** 风吹向的方位角，正北 0°，正东 90°。 */
  windDirection: number;
  /** 地面云影和云下大气遮蔽强度，0 到 1，默认 0.42。 */
  shadowStrength: number;
  /** 单段云壳的最大步数，整数 8 到 128，默认 64。 */
  maxSteps: number;
}

export interface CloudOptions extends Partial<CloudSettings> {
  /** 初始化时的可见性，默认 true。 */
  show?: boolean;
  /** 两个屏幕维度的缩放率，取值 (0, 1]，默认 0.5。 */
  resolutionScale?: number;
  /** 在云的运动坐标系重投影并累积上一帧，默认 true。 */
  temporal?: boolean;
  /** 天气和噪声的整数种子。 */
  seed?: number;
  /** 省略时由种子生成全球天气图。 */
  weatherMap?: CloudWeatherMap;
}

export function resolveCloudSettings(options: Partial<CloudSettings>): Readonly<CloudSettings> {
  const settings = {
    coverage: options.coverage ?? 0.55,
    density: options.density ?? 1,
    baseHeight: options.baseHeight ?? 1500,
    topHeight: options.topHeight ?? 5200,
    windSpeed: options.windSpeed ?? 12,
    windDirection: options.windDirection ?? 90,
    shadowStrength: options.shadowStrength ?? 0.42,
    maxSteps: options.maxSteps ?? 64
  };
  for (const [name, value] of Object.entries(settings)) {
    if (!Number.isFinite(value) || (name !== "windDirection" && value < 0)) {
      throw new RangeError(`Invalid cloud parameter: ${name}`);
    }
  }
  if (settings.coverage > 1 || settings.shadowStrength > 1) {
    throw new RangeError("Cloud coverage and shadowStrength must be in [0, 1]");
  }
  if (settings.topHeight - settings.baseHeight < 1 || settings.topHeight >= 1000 * (TOP_RADIUS - GROUND_RADIUS)) {
    throw new RangeError("Cloud topHeight must be at least one meter above baseHeight and below the atmosphere top");
  }
  if (!Number.isInteger(settings.maxSteps) || settings.maxSteps < 8 || settings.maxSteps > 128) {
    throw new RangeError("Cloud maxSteps must be an integer in [8, 128]");
  }
  return Object.freeze(settings);
}
