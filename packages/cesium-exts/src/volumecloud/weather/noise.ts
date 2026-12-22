type Random = () => number;

function forEachCell(size: number, step: number, visit: (x: number, y: number, z: number) => void): void {
  for (let z = 0; z < size; z += step) {
    for (let y = 0; y < size; y += step) {
      for (let x = 0; x < size; x += step) {
        visit(x, y, z);
      }
    }
  }
}

/** 把每个晶格点的梯度贡献累加到相邻八个单元。按位环绕令三轴都可无缝重复。 */
function addPerlin(field: Float32Array, size: number, cells: number, amplitude: number, random: Random): void {
  const mask = size - 1;
  const step = size / cells;
  const weights = new Float32Array(2 * step);
  for (let i = -step; i < step; i++) {
    const t = Math.abs(i) / step;
    weights[i + step] = 1 - t ** 3 * (t * (6 * t - 15) + 10);
  }

  forEachCell(size, step, (x, y, z) => {
    const gz = random() * 2 - 1;
    const angle = random() * 2 * Math.PI;
    const radius = Math.sqrt(1 - gz * gz);
    const gx = radius * Math.cos(angle);
    const gy = radius * Math.sin(angle);
    for (let k = 1 - step; k < step; k++) {
      const slice = ((z + k) & mask) * size;
      const wz = (amplitude / step) * weights[k + step]!;
      for (let j = 1 - step; j < step; j++) {
        const row = (slice + ((y + j) & mask)) * size;
        const wyz = wz * weights[j + step]!;
        const dotYZ = gy * j + gz * k;
        for (let i = 1 - step; i < step; i++) {
          const index = row + ((x + i) & mask);
          field[index] = field[index]! + wyz * weights[i + step]! * (gx * i + dotYZ);
        }
      }
    }
  });
}

/** F1 在一个单元宽度处截断，只需从每个随机特征点向周围写入最小距离平方。 */
function addWorley(
  field: Float32Array,
  distances: Float32Array,
  size: number,
  cells: number,
  amplitude: number,
  random: Random
): void {
  const mask = size - 1;
  const step = size / cells;
  distances.fill(step * step);
  forEachCell(size, step, (x, y, z) => {
    const px = x + random() * step;
    const py = y + random() * step;
    const pz = z + random() * step;
    for (let k = Math.ceil(pz - step); k < pz + step; k++) {
      const slice = (k & mask) * size;
      const dz2 = (k - pz) ** 2;
      for (let j = Math.ceil(py - step); j < py + step; j++) {
        const row = (slice + (j & mask)) * size;
        const dyz2 = (j - py) ** 2 + dz2;
        if (dyz2 >= step * step) continue;
        for (let i = Math.ceil(px - step); i < px + step; i++) {
          const index = row + (i & mask);
          distances[index] = Math.min(distances[index]!, (i - px) ** 2 + dyz2);
        }
      }
    }
  });
  for (let i = 0; i < field.length; i++) {
    field[i] = field[i]! + amplitude * (1 - Math.sqrt(distances[i]!) / step);
  }
}

/**
 * 可平铺的 RG8 三维纹理，x 连续，随后是 y、z。R 为 Perlin-Worley，G 为 Worley fBm。
 * 在不同空间尺度采样两个通道，基础云团和边缘侵蚀共用一次纹理上传。
 */
export function createCloudNoise(seed = 1, size = 64): Uint8Array {
  if (!Number.isInteger(size) || size < 16 || (size & (size - 1)) !== 0) {
    throw new RangeError("Cloud noise size must be a power of two of at least 16.");
  }
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const perlin = new Float32Array(size ** 3);
  const worley = new Float32Array(perlin.length);
  const distances = new Float32Array(perlin.length);
  addPerlin(perlin, size, 4, 0.8, random);
  addPerlin(perlin, size, 8, 0.4, random);
  addWorley(worley, distances, size, 4, 0.625, random);
  addWorley(worley, distances, size, 8, 0.25, random);
  addWorley(worley, distances, size, 16, 0.125, random);

  const data = new Uint8Array(2 * perlin.length);
  for (let i = 0; i < perlin.length; i++) {
    const base = 0.5 + perlin[i]! + (worley[i]! - 0.5) * 0.75;
    data[2 * i] = Math.round(255 * Math.min(1, Math.max(0, base)));
    data[2 * i + 1] = Math.round(255 * worley[i]!);
  }
  return data;
}
