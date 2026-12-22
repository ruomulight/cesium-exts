// Distances are in kilometers and the coefficients are per kilometer.

/** 地球半径（千米）。 */
export const GROUND_RADIUS = 6360;
/** 太阳视半径（弧度）。 */
export const SUN_ANGULAR_RADIUS = 0.004675;
/** 大气层顶半径（千米）。 */
export const TOP_RADIUS = 6460;
/** 海平面处瑞利散射系数（RGB，单位 1/km）。 */
export const RAYLEIGH = [0.005802, 0.013558, 0.0331] as const;
/** 臭氧吸收系数（RGB，单位 1/km）。 */
export const OZONE = [0.00065, 0.001881, 0.000085] as const;
/** 海平面处米氏散射系数（单位 1/km）。 */
export const MIE_SCATTERING = 0.003996;
/** 海平面处米氏消光系数（单位 1/km）。 */
export const MIE_EXTINCTION = 0.00444;
/** 从海平面切线方向到大气层顶的距离（千米），用作 LUT 高度/距离归一化基准。 */
export const HORIZON_DISTANCE = Math.sqrt(TOP_RADIUS ** 2 - GROUND_RADIUS ** 2);

/**
 * 计算从给定半径处沿天顶角余弦方向到大气层顶的距离。
 *
 * @param radius - 采样点距地心的半径（千米）
 * @param cosine - 射线方向与当地天顶方向的夹角余弦
 * @returns 到大气层顶的距离（千米）
 */
export function distanceToTop(radius: number, cosine: number): number {
  const b = radius * cosine;
  return -b + Math.sqrt(Math.max(0, b * b + (TOP_RADIUS - radius) * (TOP_RADIUS + radius)));
}

/**
 * 计算给定海拔高度处三种大气成分的相对密度。
 *
 * @param height - 海拔高度（千米）
 * @returns `[瑞利密度, 米氏密度, 臭氧密度]`
 */
export function density(height: number): [number, number, number] {
  return [Math.exp(-height / 8), Math.exp(-height / 1.2), Math.max(0, 1 - Math.abs(height - 25) / 15)];
}
