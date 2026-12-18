import {
  type Cartesian3,
  type Cartographic,
  EllipsoidTerrainProvider,
  sampleTerrain,
  sampleTerrainMostDetailed,
  type Scene
} from "cesium";

import type { MeasurementMode, MeasurementResult, MeasurementToolOptions } from "./types";

import { calculateMeasurement, interpolatePath } from "./core/geometry";

/**
 * 解析并校验地形采样配置。
 *
 * @param options - 测量工具选项
 * @returns 填充默认值后的采样间距、采样点数上限与地形层级
 * @throws RangeError 采样间距非正、采样数不是不小于 2 的整数，或地形层级不在 `0–30` 时抛出
 */
export function samplingOptions({ sampleSpacing = 30, maxSamples = 512, terrainLevel = 12 }: MeasurementToolOptions) {
  if (
    !Number.isFinite(sampleSpacing) ||
    sampleSpacing <= 0 ||
    !Number.isSafeInteger(maxSamples) ||
    maxSamples < 2 ||
    !Number.isInteger(terrainLevel) ||
    terrainLevel < 0 ||
    terrainLevel > 30
  ) {
    throw new RangeError("Invalid terrain sample spacing, sample count or terrain level");
  }
  return { sampleSpacing, maxSamples, terrainLevel };
}

/**
 * 判断模式是否为沿路径累计长度的折线类测量。
 *
 * @param mode - 测量模式
 * @returns 距离、折线或剖面模式返回 `true`
 */
function isPath(mode: MeasurementMode) {
  return mode === "distance" || mode === "polyline" || mode === "profile";
}

/**
 * 光标移动时计算贴地预览，仅查询当前已加载地形，不触发新的瓦片请求。
 *
 * 对折线类模式沿路径插值采样，并用 `globe.getHeight` 填充已加载高程；
 * 非路径模式或节点不足时退回纯椭球计算。
 *
 * @param scene - Cesium 场景
 * @param mode - 测量模式
 * @param positions - 当前节点世界坐标
 * @param options - 采样配置
 * @returns 基于当前可用地形的预览测量值
 */
export function previewGround(
  scene: Scene,
  mode: MeasurementMode,
  positions: Cartesian3[],
  options: ReturnType<typeof samplingOptions>
) {
  const { ellipsoid } = scene;
  if (!isPath(mode) || positions.length < 2) return calculateMeasurement(mode, positions, { ellipsoid });
  const samples = interpolatePath(positions, options.sampleSpacing, Math.min(64, options.maxSamples), ellipsoid);
  for (const point of samples) {
    const loaded = scene.globe?.getHeight(point);
    if (loaded !== undefined && Number.isFinite(loaded)) point.height = loaded;
  }
  return calculateMeasurement(mode, positions, { ellipsoid, samples });
}

/**
 * 在提交节点或切换地形源后异步采样地形并更新测量结果。
 *
 * 路径类模式按间距插值采样（保留原始节点），其他模式只采样原始节点。
 * 优先使用最高可用细节层级；失败或缺失高程时回退到已加载地形或输入/插值高程，
 * 并将结果标记为 `fallback`。Cesium 原地修改采样点高度，因此先保存输入高度用于兜底。
 *
 * @param scene - Cesium 场景
 * @param result - 待采样的测量结果
 * @param options - 采样配置
 * @returns 包含更新后坐标、测量值与地形状态的新结果对象；场景销毁时返回 `undefined`
 */
export async function sampleMeasurement(
  scene: Scene,
  result: MeasurementResult,
  options: ReturnType<typeof samplingOptions>
) {
  const { mode, positions } = result;
  const { ellipsoid, terrainProvider: provider } = scene;
  const path = isPath(mode);
  const indices: number[] = [];
  const samples: Cartographic[] = path
    ? interpolatePath(positions, options.sampleSpacing, options.maxSamples, ellipsoid, indices)
    : ellipsoid.cartesianArrayToCartographicArray(positions);

  // Cesium 原地写入高度，失败时可能将其置为 undefined，也可能未写入。
  const fallback = samples.map(point => point.height);
  for (const point of samples) point.height = Number.NaN;
  let terrain: MeasurementResult["terrain"] = "sampled";
  if (provider instanceof EllipsoidTerrainProvider) {
    for (const point of samples) point.height = 0;
  } else {
    try {
      if (provider?.availability) await sampleTerrainMostDetailed(provider, samples);
      else if (provider) await sampleTerrain(provider, options.terrainLevel, samples);
    } catch {
      terrain = "fallback";
    }
    if (scene.isDestroyed()) return;
    samples.forEach((point, index) => {
      if (Number.isFinite(point.height)) return;
      terrain = "fallback";
      const loaded = scene.globe?.getHeight(point);
      point.height = loaded !== undefined && Number.isFinite(loaded) ? loaded : fallback[index]!;
    });
  }
  const nodes = path ? indices.map(index => samples[index]!) : samples;
  const updated = ellipsoid.cartographicArrayToCartesianArray(nodes);
  const values = calculateMeasurement(mode, updated, path ? { ellipsoid, samples } : { ellipsoid });
  return { ...result, ...values, terrain, positions: updated };
}
