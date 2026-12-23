/**
 * 全球等距圆柱投影天气图，RGBA8，首行在南极，左边界为西经 180°。
 * R 为云量，G 为云型（层云到积云），B 为含水量，A 保留。
 */
export interface CloudWeatherMap {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array;
}

/** 在单位球上取样三维值噪声，使日期变更线和两极的天气连续。 */
function valueNoise(seed: number) {
  const grid = new Float32Array(64 ** 3);
  for (let i = 0; i < grid.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    grid[i] = seed / 2147483648 - 1;
  }
  const at = (x: number, y: number, z: number) => grid[(x & 63) + 64 * (y & 63) + 4096 * (z & 63)]!;
  const fade = (x: number) => x * x * (3 - 2 * x);
  const mix = (a: number, b: number, t: number) => a + t * (b - a);
  return (x: number, y: number, z: number) => {
    const i = Math.floor(x);
    const j = Math.floor(y);
    const k = Math.floor(z);
    const u = fade(x - i);
    const v = fade(y - j);
    const w = fade(z - k);
    return mix(
      mix(mix(at(i, j, k), at(i + 1, j, k), u), mix(at(i, j + 1, k), at(i + 1, j + 1, k), u), v),
      mix(mix(at(i, j, k + 1), at(i + 1, j, k + 1), u), mix(at(i, j + 1, k + 1), at(i + 1, j + 1, k + 1), u), v),
      w
    );
  };
}

/** 沿球面流场回溯天气图，模拟锋面卷曲。只在创建程序化天气时执行。 */
export function createWeatherMap(seed: number): CloudWeatherMap {
  const width = 512;
  const height = 256;
  const pixels = new Uint8Array(width * height * 4);
  const noise = valueNoise(seed);
  const phase = Math.PI * noise(3, 7, 12);
  const channel = (value: number) => Math.round(Math.min(1, Math.max(0, value)) * 255);
  for (let row = 0; row < height; row++) {
    const latitude = (row / (height - 1) - 0.5) * Math.PI;
    const cos = Math.cos(latitude);
    const sin = Math.sin(latitude);
    // 中纬度的水平输运较强，赤道附近以局地对流为主。
    const drift = 0.14 * sin * Math.sin(10 * latitude);
    const step = 0.043 * Math.min(1, 4 * Math.abs(sin));
    for (let col = 0; col < width; col++) {
      const longitude = ((col + 0.5) / width - 0.5) * 2 * Math.PI - drift;
      let x = cos * Math.cos(longitude);
      let y = cos * Math.sin(longitude);
      let z = sin;
      for (let i = 0; i < 4; i++) {
        // 流函数为三个正弦波之和。法线与其解析梯度的叉积给出沿等值线的切向速度。
        const dx = Math.cos(12 * x + phase);
        const dy = Math.cos(13 * y - phase);
        const dz = Math.cos(16 * z + phase);
        const px = x - step * (y * dz - z * dy);
        const py = y - step * (z * dx - x * dz);
        const pz = z - step * (x * dy - y * dx);
        const length = Math.sqrt(px * px + py * py + pz * pz);
        x = px / length;
        y = py / length;
        z = pz / length;
      }
      const u = x + 0.12 * noise(7 * x, 7 * y, 7 * z);
      const v = y + 0.12 * noise(7 * x, 7 * y, 7 * z + 11);
      const w = z + 0.08 * noise(9 * x, 9 * y, 9 * z + 22);
      const moisture = noise(u * 8, v * 8, w * 16);
      const front = noise(u * 19, v * 19, w * 32);
      const fine = noise(u * 50, v * 50, w * 60);
      const index = 4 * (row * width + col);
      pixels[index] = channel(0.44 + 0.4 * moisture + 0.28 * front + 0.19 * fine);
      pixels[index + 1] = channel(0.52 + 0.58 * noise(u * 15, v * 15, w * 15 + 8));
      pixels[index + 2] = channel(0.32 + 0.51 * moisture + 0.18 * front);
      pixels[index + 3] = 255;
    }
  }
  return { width, height, pixels };
}
