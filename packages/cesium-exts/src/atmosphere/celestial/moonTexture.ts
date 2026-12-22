// NASA Moon Kit surface and displacement maps.
import { type Context, Resource, Sampler, Texture, TextureWrap } from "cesium";

/** 对比度拉伸系数 K（demo 标定：s=1 默认摆幅约 ±0.2）。 */
const DISPLACEMENT_K = 4;
/** 调制倍率下限：低高程区（坑底/月海）最多压暗到 5%，不会爆负发黑。 */
const MOD_MIN = 0.05;
/** 调制倍率上限。 */
const MOD_MAX = 2;

const WARN_PREFIX = "[moon-surface]";

/**
 * 以位移图亮度均值为中心调制颜色像素（原地修改 `base` 的 RGB，alpha 不动）。
 *
 * `mod = clamp(1 + (dispLum − dispMean)·scale·K, 0.05, 2)`：正偏差（山脊/环形山轮缘）亮、
 * 负偏差（坑底/月海）暗、均值处不变。对比度拉伸（而非旧版线性 `1−s+s·dl`）在 scale>1 时
 * 不会把低高程区压成负值（旧版 moonDispScale=3 实测月亮消失）。
 *
 * @param base 颜色图 RGBA 像素（原地修改）
 * @param displacement 位移图 RGBA 像素，只用 R 通道且长度须与 `base` 一致
 * @param scale 环形山强度：0=跳过调制（只返回 base 均值），1=默认，>1 增强
 * @param K 对比度拉伸系数，缺省 4
 * @returns 合成后 base 的 RGB 均值（0–1）
 * @throws RangeError 位移图与颜色图像素长度不一致（避免逐像素读取越界产生 NaN）
 */
export function modulateMoonPixels(
  base: Uint8ClampedArray,
  displacement: Uint8ClampedArray,
  scale: number,
  K: number = DISPLACEMENT_K
): { mean: number } {
  if (scale !== 0) {
    if (displacement.length !== base.length) {
      throw new RangeError(`位移图像素长度（${displacement.length}）与颜色图（${base.length}）不一致`);
    }
    // 第一遍：位移图亮度均值（只取 R 通道，与 demo 内联合成一致）
    let dsum = 0;
    for (let i = 0; i < displacement.length; i += 4) dsum += displacement[i]!;
    const dmean = dsum / (displacement.length / 4) / 255;
    // 第二遍：以均值为中心做对比度拉伸
    for (let i = 0; i < base.length; i += 4) {
      const mod = Math.min(MOD_MAX, Math.max(MOD_MIN, 1 + (displacement[i]! / 255 - dmean) * scale * K));
      base[i] = Math.min(255, base[i]! * mod);
      base[i + 1] = Math.min(255, base[i + 1]! * mod);
      base[i + 2] = Math.min(255, base[i + 2]! * mod);
    }
  }
  // 合成后 RGB 均值（0–1，伽马域线性均值近似，与 demo 降采样口径同式）
  let sum = 0;
  for (let i = 0; i < base.length; i += 4) {
    sum += (base[i]! + base[i + 1]! + base[i + 2]!) / 3 / 255;
  }
  return { mean: base.length === 0 ? 0 : sum / (base.length / 4) };
}

/** 月面纹理 URL（完整 URL，由调用方按资产目录解析）。 */
export interface MoonTextureUrls {
  /** 颜色图（equirect webp）。 */
  surface: string;
  /** 位移图（等尺寸 webp，R 通道=高程）。 */
  displacement: string;
}

/**
 * {@link loadMoonTextures} 的加载选项。
 */
export interface LoadMoonTexturesOptions {
  signal?: AbortSignal;
  /**
   * 环形山强度：0=纯颜色图，缺省 1，>1 增强。
   */
  displacementScale?: number;
}

/**
 * 合成后的月面纹理及其统计信息。
 */
export interface MoonTextures {
  /** 合成后的月面纹理（`flipY: true` + `CLAMP_TO_EDGE`，v=1 对齐图像顶部=月北极）。 */
  texture: Texture;
  /**
   * 合成图 256×128 降采样均值（0–1）。调用方折入月盘辐射基准：
   * `moonRadianceScale = 基准 / albedoMean`，只加图案不让盘整体变暗。
   */
  albedoMean: number;
}

function drawToCanvas(image: CanvasImageSource, width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2D canvas 上下文不可用");
  ctx.drawImage(image, 0, 0, width, height);
  return ctx;
}

/** 采样缩小后的月面图，避免再次读取整张纹理。 */
function meanAlbedo(canvas: HTMLCanvasElement): number {
  const ctx = drawToCanvas(canvas, 256, 128);
  const { data } = ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height);
  let total = 0;
  for (let i = 0; i < data.length; i += 4) {
    total += data[i]! + data[i + 1]! + data[i + 2]!;
  }
  return total / ((data.length / 4) * 3 * 255);
}

/**
 * 加载月面颜色图 + 位移图并在 canvas 合成，产出 Cesium `Texture` 与合成均值。
 *
 * 任何失败（请求/解码/canvas 上下文/合成）都 `console.warn` 后返回 `undefined`，
 * 调用方退回均匀月面（白 dummy）——月面纹理是可选增强，不得阻断安装。
 *
 * @param context - Cesium `scene.context`（`Texture` 构造用）
 * @param urls - 两张 webp 的完整 URL
 * @param opts - 加载选项，`displacementScale` 缺省 `1`
 * @returns 合成后的月面纹理与平均反照率；失败时返回 `undefined`
 */
export async function loadMoonTextures(
  context: Context,
  urls: MoonTextureUrls,
  opts: LoadMoonTexturesOptions = {}
): Promise<MoonTextures | undefined> {
  const displacementScale = opts.displacementScale ?? 1;
  opts.signal?.throwIfAborted();
  try {
    const [moonImg, moonDispImg] = await Promise.all([
      Resource.fetchImage({ url: urls.surface }),
      displacementScale === 0 ? undefined : Resource.fetchImage({ url: urls.displacement })
    ]);
    opts.signal?.throwIfAborted();
    // fetchImage 在请求被调度器节流时返回 undefined；解码失败则 reject。
    if (moonImg == null || (displacementScale !== 0 && moonDispImg == null)) {
      throw new Error("Resource.fetchImage 返回空（请求被调度器节流）");
    }

    const image = moonImg as HTMLImageElement;
    const width = image.width || 2048;
    const height = image.height || 1024;
    const surface = drawToCanvas(image, width, height);
    if (moonDispImg != null) {
      const displacement = drawToCanvas(moonDispImg as CanvasImageSource, width, height);
      const base = surface.getImageData(0, 0, width, height);
      const disp = displacement.getImageData(0, 0, width, height);
      modulateMoonPixels(base.data, disp.data, displacementScale);
      surface.putImageData(base, 0, 0);
    }

    const albedoMean = meanAlbedo(surface.canvas);
    const texture = new Texture({
      context,
      source: surface.canvas,
      flipY: true,
      sampler: new Sampler({ wrapS: TextureWrap.CLAMP_TO_EDGE, wrapT: TextureWrap.CLAMP_TO_EDGE })
    });
    return { texture, albedoMean };
  } catch (e) {
    opts.signal?.throwIfAborted();
    console.warn(`${WARN_PREFIX} 月面纹理加载失败，退回均匀月面`, e);
    return undefined;
  }
}
