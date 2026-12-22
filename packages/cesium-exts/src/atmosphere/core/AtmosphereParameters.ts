import type { CloudPrimitive } from "../../volumecloud";
import type { AtmosphereQuality, AtmosphereResolution } from "./AtmosphereQuality";

/**
 * Hillaire 大气模型中的月球外观与光照参数。角度单位为弧度。
 */
export interface HillaireMoonOptions {
  /**
   * 月相周期进度，0 和 1 为新月，0.25 上弦，0.5 满月，0.75 下弦。
   * 省略或回调返回 undefined 时按真实日月位置计算。回调在渲染时读取。
   */
  phase?: number | (() => number | undefined);
  /** 月盘视半径（弧度），默认 `0.014`。 */
  angularRadius?: number;
  /** 月盘辐射亮度缩放系数；省略时按视半径与月面平均反照率自动推导。 */
  radianceScale?: number;
  /** 月面线性 RGB 色调，默认偏冷色 `[0.72, 1, 1.32]`。 */
  tint?: readonly [number, number, number];
  /** 月夜天空散射辉光强度缩放，默认 `200000`；设为 `0` 可关闭。 */
  skyGlowScale?: number;
  /** 月面位移图（环形山）对比度强度，默认 `1`。 */
  displacementScale?: number;
  /** 省略时使用仓库内置的 NASA 月面贴图；设为 `false` 则使用均匀反照率。 */
  textures?: false | { surface: string; displacement: string };
}

/**
 * {@link AtmosphereSystem} 的初始化选项。
 */
export interface AtmosphereOptions {
  /** 可选的体积云层，与内置 Hillaire 渲染器共享大气查找表和色调映射。 */
  clouds?: CloudPrimitive;
  /** 月球外观与光照配置。 */
  moon?: HillaireMoonOptions;
  /** 大气模型标识，默认 `"hillaire"`。 */
  model?: string;
  /** 渲染器标识，默认 `"post-process"`。 */
  renderer?: string;
  /** 渲染质量模式，默认 `"fixed"`。 */
  quality?: AtmosphereQuality;
  /** 视域 LUT 缓存开关。 */
  cache?: {
    /** 是否缓存天空视域 LUT，默认 `true`。 */
    skyView?: boolean;
    /** 是否缓存空气透视 LUT，默认 `true`。 */
    aerialPerspective?: boolean;
    /** 是否启用时序累积，默认 `false`（当前 Hillaire 渲染器不支持）。 */
    temporal?: boolean;
  };
  /** 视域 LUT 分辨率缩放，默认全分辨率。 */
  resolution?: Partial<AtmosphereResolution>;
  /** 太阳、月球与地表的照明控制。 */
  lighting?: {
    /** 当 Cesium 地球未启用现有光照或材质时，使用 Hillaire 太阳方向着色地表，默认 `true`。 */
    ground?: boolean;
    /** 是否显示场景已有的 Cesium 天空盒，默认关闭。 */
    skyBox?: boolean;
    /** 星空线性亮度倍率，默认 1。 */
    starBrightness?: number;
    /** 是否绘制太阳圆盘，默认 `true`。 */
    sun?: boolean;
    /** 是否绘制月球与月夜辉光，默认 `true`。 */
    moon?: boolean;
    /** 是否计算多次散射贡献，默认 `true`。 */
    multipleScattering?: boolean;
  };
  /** 输出色调映射曲线，默认 `"agx"`。 */
  toneMapping?: "agx" | "aces";
}

/**
 * 经过校验、填充默认值并冻结的大气参数。
 */
export interface AtmosphereParameters {
  /** 由大气渲染器挂载的体积云层。 */
  readonly clouds?: CloudPrimitive;
  /** 冻结后的月球配置。 */
  readonly moon: Readonly<HillaireMoonOptions>;
  /** 模型标识。 */
  readonly model: string;
  /** 渲染器标识。 */
  readonly renderer: string;
  /** 质量模式。 */
  readonly quality: AtmosphereQuality;
  /** 填充默认值后的缓存开关。 */
  readonly cache: Readonly<Required<NonNullable<AtmosphereOptions["cache"]>>>;
  /** 填充默认值后的视域 LUT 分辨率。 */
  readonly resolution: AtmosphereResolution;
  /** 填充默认值后的照明开关。 */
  readonly lighting: Readonly<Required<NonNullable<AtmosphereOptions["lighting"]>>>;
  /** 色调映射模式。 */
  readonly toneMapping: NonNullable<AtmosphereOptions["toneMapping"]>;
}

/**
 * 校验用户选项并填充所有默认值，返回不可变的大气参数对象。
 *
 * @param options - 用户传入的初始化选项
 * @returns 冻结后的大气参数
 * @throws RangeError 分辨率比例不在 `(0, 1]` 内，或月球角度/亮度/位移参数非法时抛出
 */
export function resolveAtmosphereParameters(options: AtmosphereOptions): AtmosphereParameters {
  const resolution = Object.freeze({
    sky: options.resolution?.sky ?? 1,
    aerialPerspective: options.resolution?.aerialPerspective ?? 1
  });

  for (const [name, scale] of Object.entries(resolution)) {
    if (!Number.isFinite(scale) || scale <= 0 || scale > 1) {
      throw new RangeError(`Atmosphere resolution.${name} must be greater than 0 and at most 1`);
    }
  }

  const starBrightness = options.lighting?.starBrightness ?? 1;
  if (!Number.isFinite(starBrightness) || starBrightness < 0) {
    throw new RangeError("lighting.starBrightness must be finite and nonnegative");
  }

  const moon = options.moon ?? {};
  if (typeof moon.phase === "number" && (!Number.isFinite(moon.phase) || moon.phase < 0 || moon.phase > 1)) {
    throw new RangeError("moon.phase must be between 0 and 1");
  }
  const radius = moon.angularRadius ?? 0.014;
  if (!Number.isFinite(radius) || radius <= 0 || radius >= Math.PI / 2) {
    throw new RangeError("moon.angularRadius must be between 0 and π/2 radians");
  }
  for (const value of [moon.radianceScale, moon.skyGlowScale, moon.displacementScale, ...(moon.tint ?? [])]) {
    if (value != null && (!Number.isFinite(value) || value < 0)) {
      throw new RangeError("Moon brightness, tint and displacement must be finite and nonnegative");
    }
  }

  return Object.freeze({
    ...(options.clouds && { clouds: options.clouds }),
    moon: Object.freeze({ ...moon }),
    model: options.model ?? "hillaire",
    renderer: options.renderer ?? "post-process",
    quality: options.quality ?? "fixed",
    cache: Object.freeze({
      skyView: options.cache?.skyView ?? true,
      aerialPerspective: options.cache?.aerialPerspective ?? true,
      temporal: options.cache?.temporal ?? false
    }),
    resolution,
    lighting: Object.freeze({
      ground: options.lighting?.ground ?? true,
      skyBox: options.lighting?.skyBox ?? false,
      starBrightness,
      sun: options.lighting?.sun ?? true,
      moon: options.lighting?.moon ?? true,
      multipleScattering: options.lighting?.multipleScattering ?? true
    }),
    toneMapping: options.toneMapping ?? "agx"
  });
}
