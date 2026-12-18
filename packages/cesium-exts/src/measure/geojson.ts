import type { MeasurementResult } from "./types";

/** GeoJSON 坐标顺序：`[经度, 纬度, 椭球高]`。 */
type Position = [longitude: number, latitude: number, height: number];

/** 导出的 GeoJSON 几何类型。 */
type Geometry =
  | { type: "Point"; coordinates: Position }
  | { type: "LineString"; coordinates: Position[] }
  | { type: "Polygon"; coordinates: Position[][] };

/**
 * 将单个测量结果转换为 GeoJSON 几何对象。
 *
 * 坐标测量输出 `Point`，区域输出 `Polygon`，其余模式输出 `LineString`。
 * 区域外环统一调整为逆时针，并在反向时同步反转分段长度顺序。
 *
 * @param result - 测量结果
 * @param segments - 结果的分段长度数组；区域反转换向时会原地反转
 * @returns GeoJSON 几何对象
 */
function geometry(result: MeasurementResult, segments?: number[]): Geometry {
  const points = result.coordinates.map<Position>(p => [p.longitude, p.latitude, p.height]);
  if (result.mode === "coordinate") return { type: "Point", coordinates: points[0]! };
  if (result.mode !== "area") return { type: "LineString", coordinates: points };

  // GeoJSON 外环逆时针，反向时保留首点并同步调整边长顺序。
  points.push(points[0]!);
  let winding = 0;
  for (let i = 1; i < points.length; i++) {
    const [lon, lat] = points[i]!;
    const [prevLon, prevLat] = points[i - 1]!;
    const delta = ((lon - prevLon + 540) % 360) - 180;
    winding += delta * (lat + prevLat - 2 * points[0]![1]);
  }
  if (winding > 0) {
    points.reverse();
    segments?.reverse();
  }
  return { type: "Polygon", coordinates: [points] };
}

/**
 * 将已完成的测量导出为 GeoJSON `FeatureCollection`。
 *
 * 几何使用 `[经度, 纬度, 椭球高]` 坐标，属性深拷贝原始测量值（包含 `profile` 剖面数据），
 * 并移除 `positions` 与 `coordinates` 以避免冗余。返回对象与内部结果相互独立。
 *
 * @param results - 已完成测量结果列表
 * @returns GeoJSON `FeatureCollection` 对象
 */
export function toGeoJSON(results: readonly MeasurementResult[]) {
  return {
    type: "FeatureCollection" as const,
    features: results.map(result => {
      const { id, positions: _positions, coordinates: _coordinates, ...values } = result;
      const properties = structuredClone(values);
      return {
        type: "Feature" as const,
        id,
        geometry: geometry(result, properties.segments),
        properties
      };
    })
  };
}
