import {
  Cartesian3,
  DataSourceCollection,
  Ellipsoid,
  EllipsoidTerrainProvider,
  Event,
  GeographicTilingScheme
} from "cesium";
import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";

import { MeasurementTool } from "../dist/index.mjs";

/** 由经度和椭球高构造赤道附近的世界坐标。 */
const point = (longitude, height = 0) => Cartesian3.fromDegrees(longitude, 0, height);
/** 地形采样测试共用的三段剖面路径。 */
const path = [point(0, 10), point(0.003, 40), point(0.01, 50)];

/**
 * 保留 Cesium 的采样、瓦片定位、实体集合和事件逻辑，仅替代网络请求和浏览器画布。
 * @param {import("node:test").TestContext} t 测试上下文，用于注册清理回调
 * @param {(x: number, y: number, level: number) => Promise<object>} requestTileGeometry 模拟瓦片请求
 * @param {object} options 传给 MeasurementTool 的额外选项
 * @returns {{ scene: object, tool: import("../dist/index.mjs").MeasurementTool, viewer: object, sampled: string[] }} 测试夹具
 */
function setup(t, requestTileGeometry, options = {}) {
  const previous = globalThis.document;
  globalThis.document = new EventTarget();
  const scene = {
    ellipsoid: Ellipsoid.WGS84,
    terrainProvider: { tilingScheme: new GeographicTilingScheme(), requestTileGeometry },
    terrainProviderChanged: new Event(),
    requestRender() {},
    isDestroyed: () => false
  };
  const viewer = {
    scene,
    canvas: Object.assign(new EventTarget(), { ownerDocument: document }),
    dataSources: new DataSourceCollection(),
    isDestroyed: () => false
  };
  const tool = new MeasurementTool(viewer, { sampleSpacing: 30, maxSamples: 10, terrainLevel: 12, ...options });
  t.after(() => {
    tool.destroy();
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  });
  const sampled = [];
  tool.changed.addEventListener(({ type, result }) => {
    if (type === "sample") sampled.push(result.id);
  });
  return { scene, tool, viewer, sampled };
}

test("剖面按可用的最高层级采样并保留折点，切换椭球地形时只更新贴地结果", async t => {
  const levels = [];
  const { tool, scene, sampled } = setup(t, async (_x, _y, level) => {
    levels.push(level);
    return { interpolateHeight: (_rectangle, longitude) => (longitude * 1800000) / Math.PI };
  });
  scene.terrainProvider.availability = { computeMaximumLevelAtPosition: () => 9 };
  const { id } = tool.add("profile", path);
  const original = tool.add("polyline", path);
  assert.equal(tool.results[0].terrain, "pending");
  await tool.whenIdle();
  const [result] = tool.results;
  assert.equal(result.terrain, "sampled");
  assert.deepEqual(levels, [9]);
  assert.equal(result.profile.length, 10);
  assert.equal(result.segments.length, 2);
  assert.ok(result.profile.some(p => Math.abs(p.height - 30) < 1e-6));
  assert.deepEqual(
    result.coordinates.map(p => Math.round(p.height)),
    [0, 30, 100]
  );
  assert.ok(result.distance > result.horizontalDistance);
  scene.terrainProvider = new EllipsoidTerrainProvider();
  scene.terrainProviderChanged.raiseEvent(scene.terrainProvider);
  await tool.whenIdle();
  assert.deepEqual(sampled, [id, id]);
  assert.ok(tool.results[0].profile.every(p => p.height === 0));
  assert.equal(tool.results[1].terrain, "none");
  assert.equal(tool.results[1].distance, original.distance);
});

test("瓦片失败时优先使用已加载地形，没有数据的点保留输入高程或插值", async t => {
  const levels = [];
  const { tool, scene } = setup(t, async (_x, _y, level) => {
    levels.push(level);
    throw new Error("offline");
  });
  scene.globe = { getHeight: p => (p.longitude === 0 ? 75 : undefined) };
  tool.add("profile", [point(0, 10), point(0.001, 50)]);
  await tool.whenIdle();
  const [result] = tool.results;
  assert.deepEqual(levels, [12]);
  assert.equal(result.terrain, "fallback");
  assert.deepEqual(
    result.profile.map(p => Math.round(p.height)),
    [75, 20, 30, 40, 50]
  );
});

test("采样上限小于节点数时仍保留所有节点，贴地多点测量返回各段长度", async t => {
  const { tool } = setup(t, async () => ({ interpolateHeight: () => 23 }), { maxSamples: 2 });
  tool.add("profile", path);
  tool.add("polyline", path, { clampToGround: true });
  await tool.whenIdle();
  const [profile, line] = tool.results;
  assert.equal(profile.profile.length, path.length);
  assert.equal(line.terrain, "sampled");
  assert.equal(line.segments.length, 2);
  assert.deepEqual(line.segments, profile.segments);
});

test("编辑后迟到的采样不会覆盖新结果或再发一次事件", async t => {
  const old = Promise.withResolvers();
  let requests = 0;
  const { tool, sampled } = setup(t, async () => (++requests === 1 ? old.promise : { interpolateHeight: () => 55 }));
  const { id } = tool.add("profile", path);
  tool.setPositions(id, [point(0), point(0.001)]);
  await tool.whenIdle();
  assert.equal(requests, 2);
  old.resolve({ interpolateHeight: () => 999 });
  await setImmediate();
  assert.deepEqual(sampled, [id]);
  assert.equal(tool.results[0].coordinates.length, 2);
  assert.ok(tool.results[0].profile.every(p => p.height === 55));
});

test("清除和销毁后，迟到的地形响应不会恢复结果、实体或监听器", async t => {
  const tile = Promise.withResolvers();
  const { tool, viewer, scene, sampled } = setup(t, () => tile.promise);
  const { id } = tool.add("profile", path);
  await tool.ready;
  const source = viewer.dataSources.get(0);
  assert.ok(source.entities.values.length > 0);
  const idle = tool.whenIdle();
  await setImmediate();
  tool.clear(id);
  await idle;
  assert.equal(source.entities.values.length, 0);
  tool.add("profile", path);
  tool.destroy();
  tile.resolve({ interpolateHeight: () => 100 });
  await setImmediate();
  assert.deepEqual(sampled, []);
  assert.equal(scene.terrainProviderChanged.numberOfListeners, 0);
  assert.equal(viewer.dataSources.length, 0);
  assert.deepEqual(tool.results, []);
});
