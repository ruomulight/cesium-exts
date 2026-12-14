/**
 * 大气渲染质量模式。
 *
 * - `"fixed"`：使用固定采样数，帧率与画质稳定。
 * - `"adaptive"`：根据 GPU 计时动态调整视域 LUT 的采样数。
 */
export type AtmosphereQuality = "fixed" | "adaptive";

/**
 * 视域 LUT 相对默认分辨率（1 表示全分辨率）的缩放比例。
 */
export interface AtmosphereResolution {
  /** 天空视域 LUT 的分辨率缩放比例，范围 `(0, 1]`。 */
  readonly sky: number;
  /** 空气透视（aerial perspective）LUT 的分辨率缩放比例，范围 `(0, 1]`。 */
  readonly aerialPerspective: number;
}
