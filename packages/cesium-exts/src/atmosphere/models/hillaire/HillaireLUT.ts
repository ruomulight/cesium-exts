import {
  density,
  distanceToTop,
  GROUND_RADIUS,
  HORIZON_DISTANCE,
  MIE_EXTINCTION,
  MIE_SCATTERING,
  OZONE,
  RAYLEIGH,
  SUN_ANGULAR_RADIUS,
  TOP_RADIUS
} from "./atmosphereMedium";

/**
 * CPU 侧生成的查找表（LUT），以 RGBA8 像素数组表示。
 */
export interface AtmosphereLut {
  /** LUT 宽度（像素）。 */
  readonly width: number;
  /** LUT 高度（像素）。 */
  readonly height: number;
  /** 行优先 RGBA 像素数据，长度为 `width * height * 4`。 */
  readonly pixels: Uint8Array;
}

/**
 * Hillaire 大气模型预计算的查找表集合。
 */
export interface HillaireLUT {
  /** 透射率 LUT：编码 `sqrt(T)`，宽 256、高 64。 */
  readonly transmittance: AtmosphereLut;
  /** 多次散射 LUT：编码 `sqrt(L2 / (1 - f_ms))`，关闭多次散射时为 `undefined`。 */
  readonly multipleScattering?: AtmosphereLut | undefined;
}

const channels = [0, 1, 2] as const;

/**
 * 按给定宽高逐像素调用 `evaluate(u, v)` 生成 RGBA8 LUT。
 *
 * @param width - 纹理宽度
 * @param height - 纹理高度
 * @param evaluate - 归一化坐标 `u, v ∈ [0, 1]` 到线性 RGB 的求值函数
 * @returns 生成的 LUT
 */
function createLut(width: number, height: number, evaluate: (u: number, v: number) => number[]): AtmosphereLut {
  const pixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const rgb = evaluate(x / (width - 1), y / (height - 1));
      const offset = (y * width + x) * 4;
      for (const c of channels) pixels[offset + c] = Math.round(255 * Math.min(1, Math.max(0, rgb[c]!)));
      pixels[offset + 3] = 255;
    }
  }
  return { width, height, pixels };
}

/**
 * 构造采样分段边界，匹配视图着色器对上升/下降射线的采样密度。
 *
 * @param distance - 射线总长度
 * @param radialProjection - 射线起点位置在射线方向上的径向投影
 * @param steps - 分段数量
 * @returns 返回第 `index` 个分段边界距离的函数
 */
function segmentBoundaries(distance: number, radialProjection: number, steps: number) {
  const closest = Math.max(0, Math.min(distance, -radialProjection));
  const first = -Math.sqrt(closest);
  const span = Math.sqrt(distance - closest) - first;
  return (index: number) => {
    if (index === steps) return distance;
    const s = first + span * (index / steps);
    return closest + s * Math.abs(s);
  };
}

/**
 * 构建透射率 LUT。
 *
 * 对每个高度与太阳天顶角/距离组合，沿射线积分瑞利、米氏与臭氧光学厚度，
 * 并以 `sqrt(T)` 编码以在 RGBA8 中保留暮光时接近零的透射率。
 *
 * @returns 256×64 的透射率 LUT
 */
export function buildTransmittanceLut(): AtmosphereLut {
  return createLut(256, 64, (u, v) => {
    const rho = HORIZON_DISTANCE * v;
    const radius = Math.min(TOP_RADIUS, Math.hypot(rho, GROUND_RADIUS));
    const minimum = TOP_RADIUS - radius;
    const distance = minimum + u * (rho + HORIZON_DISTANCE - minimum);
    const cosine = distance === 0 ? 1 : (minimum * (TOP_RADIUS + radius) - distance ** 2) / (2 * radius * distance);
    const opticalDepth: [number, number, number] = [0, 0, 0];
    const boundary = segmentBoundaries(distance, radius * cosine, 48);
    let start = 0;
    for (let index = 0; index < 48; index++) {
      const end = boundary(index + 1);
      const step = end - start;
      const t = (start + end) * 0.5;
      start = end;
      const height = Math.max(0, Math.sqrt(radius ** 2 + t * (t + 2 * radius * cosine)) - GROUND_RADIUS);
      const [rayleigh, mie, ozone] = density(height);
      opticalDepth[0] += rayleigh * step;
      opticalDepth[1] += mie * step;
      opticalDepth[2] += ozone * step;
    }
    // Encode sqrt(T) to retain twilight transmittance near zero in RGBA8.
    return RAYLEIGH.map((coefficient, c) =>
      Math.exp(-0.5 * (coefficient * opticalDepth[0] + MIE_EXTINCTION * opticalDepth[1] + OZONE[c]! * opticalDepth[2]))
    );
  });
}

/**
 * 从透射率 LUT 采样指定高度与太阳方向余弦下的太阳辐射。
 *
 * 对太阳圆盘做半影平滑，并补偿 LUT 采样坐标到地平线的归一化。
 *
 * @param lut - 透射率 LUT
 * @param radius - 采样点距地心半径（千米）
 * @param cosine - 太阳方向与当地天顶的夹角余弦
 * @param rgb - 输出数组，原地写入线性 RGB 太阳辐照度
 */
function sampleSun(lut: AtmosphereLut, radius: number, cosine: number, rgb: number[]): void {
  const rho = Math.sqrt(Math.max(0, (radius - GROUND_RADIUS) * (radius + GROUND_RADIUS)));
  const horizon = -rho / radius;
  const halfWidth = (SUN_ANGULAR_RADIUS * GROUND_RADIUS) / radius;
  const fraction = Math.min(1, Math.max(0, (cosine - horizon + halfWidth) / (2 * halfWidth)));
  if (fraction === 0) {
    rgb.fill(0);
    return;
  }
  const minimum = TOP_RADIUS - radius;
  const visible = fraction * fraction * (3 - 2 * fraction);
  const u = (distanceToTop(radius, Math.max(cosine, horizon)) - minimum) / (rho + HORIZON_DISTANCE - minimum);
  const x = Math.min(1, Math.max(0, u)) * (lut.width - 1);
  const y = Math.min(1, rho / HORIZON_DISTANCE) * (lut.height - 1);
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const nextX = Math.min(ix + 1, lut.width - 1);
  const nextY = Math.min(iy + 1, lut.height - 1);
  const px = x - ix;
  const py = y - iy;
  for (const c of channels) {
    const lower =
      lut.pixels[(iy * lut.width + ix) * 4 + c]! * (1 - px) + lut.pixels[(iy * lut.width + nextX) * 4 + c]! * px;
    const upper =
      lut.pixels[(nextY * lut.width + ix) * 4 + c]! * (1 - px) + lut.pixels[(nextY * lut.width + nextX) * 4 + c]! * px;
    rgb[c] = visible * ((lower * (1 - py) + upper * py) / 255) ** 2;
  }
}

/**
 * 构建多次散射 LUT（Hillaire 2020, §5.5）。
 *
 * 在球面上对入射光与各向同性传递函数积分，再通过 `L2 / (1 - f_ms)` 级数求和近似任意次散射，
 * 并采用平方根编码保留 RGBA8 纹理中的小辐射值。
 *
 * @param transmittance - 预先构建的透射率 LUT
 * @returns 32×32 的多次散射 LUT
 */
export function buildMultipleScatteringLut(transmittance: AtmosphereLut): AtmosphereLut {
  const directionCount = 48;
  const stepCount = 24;
  const directions = Array.from({ length: directionCount }, (_, index) => {
    const z = 1 - (2 * (index + 0.5)) / directionCount;
    const x = Math.sqrt(1 - z * z) * Math.cos(index * Math.PI * (3 - Math.sqrt(5)));
    return { z, x };
  });

  return createLut(32, 32, (u, v) => {
    const sunZ = u * 2 - 1;
    const sunX = Math.sqrt(1 - sunZ * sunZ);
    const radius = GROUND_RADIUS + Math.max(0.001, v * (TOP_RADIUS - GROUND_RADIUS));
    const luminance: [number, number, number] = [0, 0, 0];
    const transfer: [number, number, number] = [0, 0, 0];
    const sunlight: [number, number, number] = [0, 0, 0];
    const throughput: [number, number, number] = [1, 1, 1];
    for (const direction of directions) {
      const b = radius * direction.z;
      const groundDisc = b * b - (radius - GROUND_RADIUS) * (radius + GROUND_RADIUS);
      const hitsGround = b < 0 && groundDisc >= 0;
      const distance = hitsGround ? -b - Math.sqrt(groundDisc) : distanceToTop(radius, direction.z);
      const raySunCosine = direction.z * sunZ + direction.x * sunX;
      const boundary = segmentBoundaries(distance, b, stepCount);
      let end = 0;
      throughput.fill(1);
      for (let index = 0; index < stepCount; index++) {
        const start = end;
        end = boundary(index + 1);
        const t = (start + end) * 0.5;
        const sampleRadius = Math.sqrt(radius ** 2 + t * (t + 2 * b));
        const [rayleigh, mie, ozone] = density(Math.max(0, sampleRadius - GROUND_RADIUS));
        sampleSun(transmittance, sampleRadius, (radius * sunZ + t * raySunCosine) / sampleRadius, sunlight);
        for (const c of channels) {
          const scattering = RAYLEIGH[c] * rayleigh + MIE_SCATTERING * mie;
          const extinction = RAYLEIGH[c] * rayleigh + MIE_EXTINCTION * mie + OZONE[c] * ozone;
          const depth = extinction * (end - start);
          const contribution = (throughput[c] * scattering * -Math.expm1(-depth)) / Math.max(1e-10, extinction);
          luminance[c] += (contribution * sunlight[c]) / (4 * Math.PI);
          transfer[c] += contribution;
          throughput[c] *= Math.exp(-depth);
        }
      }
      if (hitsGround) {
        const groundSunCosine = Math.max(0, (radius * sunZ + distance * raySunCosine) / GROUND_RADIUS);
        sampleSun(transmittance, GROUND_RADIUS, groundSunCosine, sunlight);
        for (const c of channels) luminance[c] += throughput[c] * sunlight[c] * (0.1 / Math.PI) * groundSunCosine;
      }
    }
    // Square-root encoding preserves small radiance values in a filterable RGBA8 texture.
    return luminance.map((value, c) =>
      Math.sqrt(value / Math.max(0.01 * directionCount, directionCount - transfer[c]!))
    );
  });
}
