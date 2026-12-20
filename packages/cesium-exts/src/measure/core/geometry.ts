import { Cartesian3, Cartographic, Math as CesiumMath, Ellipsoid, EllipsoidGeodesic } from "cesium";

import type {
  MeasurementCalculationOptions,
  MeasurementCoordinate,
  MeasurementMode,
  MeasurementValues,
  ProfileSample
} from "../types";

import { measurementModes } from "../modes";

/**
 * 校验笛卡尔坐标并转换为指定椭球上的经纬高。
 *
 * @param position - 世界坐标
 * @param ellipsoid - 参考椭球
 * @returns 归一化经度后的制图坐标
 * @throws RangeError 坐标缺失、含非有限值或无法转换时抛出
 */
function toCartographic(position: Cartesian3, ellipsoid: Ellipsoid): Cartographic {
  if (!position || ![position.x, position.y, position.z].every(Number.isFinite)) {
    throw new RangeError("Measurement positions must be finite Cartesian coordinates.");
  }
  const point = ellipsoid.cartesianToCartographic(position);
  if (!point || !Number.isFinite(point.height)) throw new RangeError("Invalid measurement position.");
  return point;
}

/**
 * 将 Cesium 制图坐标转换为度的经纬度与米制椭球高。
 *
 * @param point - 制图坐标
 * @returns 对外输出的测量坐标
 */
function toCoordinate(point: Cartographic): MeasurementCoordinate {
  return {
    longitude: CesiumMath.toDegrees(CesiumMath.negativePiToPi(point.longitude)),
    latitude: CesiumMath.toDegrees(point.latitude),
    height: point.height
  };
}

/**
 * 构造两点间椭球测地线，并拒绝近对跖点以避免 Vincenty 逆解不收敛。
 *
 * @param a - 起点
 * @param b - 终点
 * @param ellipsoid - 参考椭球
 * @returns 两点间的椭球测地线
 * @throws RangeError 两点接近对跖（夹角超过 `π - 0.013` 弧度）时抛出
 */
function geodesic(a: Cartographic, b: Cartographic, ellipsoid: Ellipsoid): EllipsoidGeodesic {
  // Cesium 的 Vincenty 逆解在近对跖点处可能不收敛，生产构建会移除内部检查。
  const start = ellipsoid.geodeticSurfaceNormalCartographic(a);
  const end = ellipsoid.geodeticSurfaceNormalCartographic(b);
  if (Cartesian3.angleBetween(start, end) > Math.PI - 0.013) {
    throw new RangeError("Add an intermediate node between nearly antipodal points.");
  }
  return new EllipsoidGeodesic(a, b, ellipsoid);
}

/**
 * 沿测地线插值路径，按各段长度比例分配采样预算，始终保留全部原始节点。
 *
 * 每段先按 `spacing` 计算所需的内部点数，再在 `maxSamples` 限制内按比例分配，
 * 保证首尾节点、各原始节点顺序不变，且不会因 `maxSamples` 小于节点数而丢失节点。
 *
 * @param positions - 路径原始节点（笛卡尔坐标）
 * @param spacing - 期望的采样间距（米）
 * @param maxSamples - 包含原始节点在内的总采样点数上限
 * @param ellipsoid - 参考椭球
 * @param nodeIndices - 可选输出数组，追加每个原始节点在结果中的索引
 * @returns 沿路径顺序排列的制图坐标采样点
 * @throws RangeError 间距或采样上限非法，或路径包含近对跖点导致测地线不收敛时抛出
 */
export function interpolatePath(
  positions: readonly Cartesian3[],
  spacing: number,
  maxSamples: number,
  ellipsoid: Ellipsoid,
  nodeIndices?: number[]
): Cartographic[] {
  if (!Number.isFinite(spacing) || spacing <= 0 || !Number.isSafeInteger(maxSamples) || maxSamples < 1) {
    throw new RangeError("Invalid sampling interval or sample limit.");
  }
  const nodes = positions.map(position => toCartographic(position, ellipsoid));
  if (!nodes.length) return [];
  const edges = nodes.slice(1).map((end, i) => geodesic(nodes[i]!, end, ellipsoid));
  const counts = edges.map(edge => Math.max(0, Math.ceil(edge.surfaceDistance / spacing) - 1));
  const requested = counts.reduce((sum, count) => sum + count, 0);
  const available = Math.max(0, Math.min(requested, maxSamples - nodes.length));
  const samples = [nodes[0]!];
  nodeIndices?.push(0);
  let cumulative = 0;
  let allocated = 0;
  edges.forEach((edge, i) => {
    cumulative += counts[i]!;
    const target = requested ? Math.round((cumulative / requested) * available) : 0;
    const intervals = target - allocated + 1;
    allocated = target;
    const start = nodes[i]!;
    const end = nodes[i + 1]!;
    for (let j = 1; j < intervals; j++) {
      const fraction = j / intervals;
      const point = edge.interpolateUsingFraction(fraction);
      point.longitude = CesiumMath.negativePiToPi(point.longitude);
      point.height = CesiumMath.lerp(start.height, end.height, fraction);
      samples.push(point);
    }
    nodeIndices?.push(samples.length);
    samples.push(end);
  });
  return samples;
}

/**
 * 计算简单多边形在椭球面上的投影面积近似值与测地周长。
 *
 * 通过等积纬度映射到等积球，再累加有向球面超额计算面积，避免跨越 ±180° 经线时跳变；
 * 长测地边会按约 1% 地球半径的步长细分以控制近似误差。面积忽略地形起伏。
 *
 * @param nodes - 多边形顶点（制图坐标，按顺序闭合）
 * @param ellipsoid - 参考椭球
 * @returns 面积（平方米）、测地周长（米）及各边长度（米）
 */
function measureArea(nodes: Cartographic[], ellipsoid: Ellipsoid) {
  // 把大地纬度转换为等积纬度，在等积球上按有向球面超额累加，避免经度跨 ±180° 时跳变。
  const a = ellipsoid.maximumRadius;
  const e2 = 1 - (ellipsoid.minimumRadius / a) ** 2;
  const e = Math.sqrt(e2);
  const q = (s: number) => (e ? (1 - e2) * (s / (1 - e2 * s * s) + Math.atanh(e * s) / e) : 2 * s);
  const pole = q(1);
  const radiusSquared = (a * a * pole) / 2;
  const unitVector = (p: Cartographic) => {
    const z = q(Math.sin(p.latitude)) / pole;
    const r = Math.sqrt(Math.max(0, 1 - z * z));
    return new Cartesian3(r * Math.cos(p.longitude), r * Math.sin(p.longitude), z);
  };
  const origin = unitVector(nodes[0]!);
  let previous = origin;
  let excess = 0;
  const segments: number[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const end = nodes[(i + 1) % nodes.length]!;
    const edge = geodesic(nodes[i]!, end, ellipsoid);
    segments.push(edge.surfaceDistance);
    // 椭球测地线映射到等积球后近似为短大圆弧。对长边分段，控制近似误差。
    const count = Math.max(1, Math.ceil(edge.surfaceDistance / (a * 0.01)));
    for (let j = 1; j <= count; j++) {
      const next = unitVector(j === count ? end : edge.interpolateUsingFraction(j / count));
      const u = Cartesian3.subtract(previous, origin, new Cartesian3());
      const v = Cartesian3.subtract(next, origin, new Cartesian3());
      const numerator = Cartesian3.dot(origin, Cartesian3.cross(u, v, u));
      const denominator =
        1 + Cartesian3.dot(origin, previous) + Cartesian3.dot(previous, next) + Cartesian3.dot(next, origin);
      excess += 2 * Math.atan2(numerator, denominator);
      previous = next;
    }
  }
  const area = Math.abs(excess) % (4 * Math.PI);
  const perimeter = segments.reduce((sum, segment) => sum + segment, 0);
  return { area: Math.min(area, 4 * Math.PI - area) * radiusSquared, perimeter, segments };
}

/**
 * 判断两个制图坐标是否位于同一经纬度（忽略高度，容差 `1e-10` 弧度）。
 *
 * @param a - 第一个坐标
 * @param b - 第二个坐标
 * @returns 经纬度一致时返回 `true`
 */
function sameLocation(a: Cartographic, b: Cartographic): boolean {
  return (
    Math.abs(a.latitude - b.latitude) < 1e-10 && Math.abs(CesiumMath.negativePiToPi(a.longitude - b.longitude)) < 1e-10
  );
}

/**
 * 根据剖面累计距离找到最近采样点，并转换为指定椭球上的世界坐标。
 *
 * 该方法只负责测量数据与世界坐标之间的转换，图表和高亮实体由调用方决定如何展示。
 *
 * @param profile - 剖面采样结果
 * @param distance - 剖面图中的累计水平距离（米）
 * @param ellipsoid - 目标椭球
 * @returns 最近采样点的世界坐标；输入无效时返回 `undefined`
 */
export function profilePosition(
  profile: readonly ProfileSample[] | undefined,
  distance: number,
  ellipsoid: Ellipsoid = Ellipsoid.default
): Cartesian3 | undefined {
  if (!profile?.length || !Number.isFinite(distance)) return;
  // 剖面采样通常只有数百个点，线性比较最近距离即可，无需额外索引。
  let closest = profile[0]!;
  for (let i = 1; i < profile.length; i++) {
    const sample = profile[i]!;
    if (Math.abs(sample.distance - distance) < Math.abs(closest.distance - distance)) closest = sample;
  }
  return ellipsoid.cartographicToCartesian(
    Cartographic.fromDegrees(closest.longitude, closest.latitude, closest.height)
  );
}

/**
 * 计算路径总长与各原始节点间的分段长度。
 *
 * 未提供地形采样时按原始节点空间直线距离计算；提供 `samples` 时沿采样点累计三维折线长度，
 * 并按原始节点位置拆分到各段，以支持贴地折线距离。
 *
 * @param positions - 原始节点笛卡尔坐标
 * @param nodes - 原始节点制图坐标
 * @param ellipsoid - 参考椭球
 * @param samples - 可选的地形采样点（须包含全部原始节点且首点一致）
 * @returns 与原始节点对应的各段长度（米）
 * @throws RangeError 采样点缺失、非法或未按顺序包含全部原始节点时抛出
 */
function measurePath(
  positions: readonly Cartesian3[],
  nodes: Cartographic[],
  ellipsoid: Ellipsoid,
  samples?: readonly Cartographic[]
) {
  if (!samples) return positions.slice(1).map((end, i) => Cartesian3.distance(positions[i]!, end));
  if (
    samples.length < nodes.length ||
    !samples.every(p => [p.longitude, p.latitude, p.height].every(Number.isFinite)) ||
    !sameLocation(samples[0]!, nodes[0]!)
  ) {
    throw new RangeError("Invalid measurement samples.");
  }
  // 按节点归并三维折线长度，保持每段标注与原始节点一一对应。
  const segments: number[] = [];
  let previous = ellipsoid.cartographicToCartesian(samples[0]!);
  let length = 0;
  for (let i = 1; i < samples.length; i++) {
    const sample = samples[i]!;
    const next = ellipsoid.cartographicToCartesian(sample);
    length += Cartesian3.distance(previous, next);
    previous = next;
    const index = segments.length + 1;
    if ((index < nodes.length - 1 || i === samples.length - 1) && sameLocation(sample, nodes[index]!)) {
      segments.push(length);
      length = 0;
    }
  }
  if (segments.length !== nodes.length - 1) throw new RangeError("Samples must include all nodes in path order.");
  return segments;
}

/**
 * 根据世界坐标同步计算测量结果。允许传入尚未完成的预览节点，只有达到最低点数时才返回对应测量值。
 *
 * 距离单位为米，面积单位为平方米，角度单位为度；面积和水平距离忽略高度。
 * 传入地形采样 `samples` 后，`distance`/`polyline`/`profile` 的距离与分段长度按采样点累计，
 * 剖面结果同时包含累计水平距离与各采样点高程。
 *
 * @param mode - 测量模式
 * @param positions - 节点世界坐标（笛卡尔坐标）
 * @param options - 椭球与可选地形采样点
 * @returns 原始测量值；节点不足时仅返回已转换的 `coordinates`
 * @throws RangeError 未知模式、节点数超过上限、坐标非法或测地线不收敛时抛出
 */
export function calculateMeasurement(
  mode: MeasurementMode,
  positions: readonly Cartesian3[],
  options: MeasurementCalculationOptions = {}
): MeasurementValues {
  if (!Object.hasOwn(measurementModes, mode)) throw new RangeError("Unknown measurement mode.");
  const { min, max } = measurementModes[mode];
  if (positions.length > max) throw new RangeError("Too many measurement positions.");
  const { ellipsoid = Ellipsoid.default, samples } = options;
  const nodes = positions.map(position => toCartographic(position, ellipsoid));
  const result: MeasurementValues = { coordinates: nodes.map(toCoordinate) };
  if (nodes.length < min || mode === "coordinate") return result;

  const start = nodes[0]!;
  const end = nodes[1]!;
  switch (mode) {
    case "height":
      result.heightDifference = end.height - start.height;
      break;
    case "horizontal":
      result.horizontalDistance = geodesic(start, end, ellipsoid).surfaceDistance;
      break;
    case "triangle":
      result.distance = Cartesian3.distance(positions[0]!, positions[1]!);
      result.horizontalDistance = geodesic(start, end, ellipsoid).surfaceDistance;
      result.heightDifference = end.height - start.height;
      result.angle = CesiumMath.toDegrees(Math.atan2(result.heightDifference, result.horizontalDistance));
      break;
    case "angle": {
      const u = Cartesian3.subtract(positions[0]!, positions[1]!, new Cartesian3());
      const v = Cartesian3.subtract(positions[2]!, positions[1]!, new Cartesian3());
      if (Cartesian3.magnitudeSquared(u) && Cartesian3.magnitudeSquared(v)) {
        result.angle = CesiumMath.toDegrees(Cartesian3.angleBetween(u, v));
      }
      break;
    }
    case "area":
      return { ...result, ...measureArea(nodes, ellipsoid) };
    case "distance":
    case "polyline":
    case "profile": {
      result.segments = measurePath(positions, nodes, ellipsoid, samples);
      result.distance = result.segments.reduce((sum, segment) => sum + segment, 0);
      if (mode === "profile") {
        const path = samples ?? nodes;
        let distance = 0;
        result.profile = path.map((point, i) => {
          if (i) distance += geodesic(path[i - 1]!, point, ellipsoid).surfaceDistance;
          return { ...toCoordinate(point), distance };
        });
        result.horizontalDistance = distance;
      }
      break;
    }
  }
  return result;
}
