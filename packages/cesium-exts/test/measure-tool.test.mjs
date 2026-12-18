import {
  Cartesian3,
  Event as CesiumEvent,
  Color,
  DataSourceCollection,
  Ellipsoid,
  ScreenSpaceEventHandler,
  ScreenSpaceEventType as Type
} from "cesium";
import assert from "node:assert/strict";
import test from "node:test";

import { formatMeasurement, MeasurementTool } from "../dist/index.mjs";

/** 将测试中的屏幕坐标映射为固定经纬度/高程的世界坐标，便于断言拾取结果。 */
const point = (x, y = 0) => Cartesian3.fromDegrees(x / 1000, y / 1000, x);

/**
 * 创建最小化的 Viewer/Scene/事件夹具并挂载测量工具。
 * @param {import("node:test").TestContext} t 测试上下文，用于注册清理回调
 * @returns {object} 包含工具、Viewer、事件处理器及鼠标/键盘模拟方法的夹具
 */
function setup(t) {
  const previous = globalThis.document;
  globalThis.document = new EventTarget();
  const canvas = Object.assign(new EventTarget(), {
    ownerDocument: document,
    getBoundingClientRect: () => ({ left: 0, top: 0 })
  });
  const scene = {
    ellipsoid: Ellipsoid.WGS84,
    screenSpaceCameraController: { enableInputs: true },
    terrainProviderChanged: new CesiumEvent(),
    globe: { pick: ({ x, y }) => point(x, y) },
    requestRender() {},
    isDestroyed: () => false,
    pick: () => undefined
  };
  const handler = new ScreenSpaceEventHandler(canvas);
  const viewer = {
    canvas,
    scene,
    screenSpaceEventHandler: handler,
    camera: { getPickRay: position => position, pickEllipsoid: () => undefined },
    dataSources: new DataSourceCollection(),
    isDestroyed: () => false
  };
  const tool = new MeasurementTool(viewer);
  t.after(() => {
    tool.destroy();
    handler.destroy();
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  });
  const mouse = (type, x, button = 0) => {
    const target = type === "mousedown" ? canvas : document;
    target.dispatchEvent(Object.assign(new Event(type), { clientX: x, clientY: 0, button }));
  };
  const click = (x, button) => {
    mouse("mousedown", x, button);
    mouse("mouseup", x, button);
  };
  const key = key => document.dispatchEvent(Object.assign(new Event("keydown"), { key }));
  return { tool, viewer, handler, scene, mouse, click, key };
}

test("鼠标预览、撤销、点数限制和完成只提交固定节点，恢复原 Viewer 事件", async t => {
  const { tool, handler, mouse, click, key } = setup(t);
  const previews = [];
  tool.changed.addEventListener(({ type, result }) => {
    if (type === "preview") previews.push(result);
  });
  const action = () => {};
  handler.setInputAction(action, Type.LEFT_DOUBLE_CLICK);
  tool.start("polyline");
  assert.equal(handler.getInputAction(Type.LEFT_DOUBLE_CLICK), undefined);
  click(1);
  mouse("mousemove", 5);
  assert.ok(previews.at(-1).distance > 440);
  assert.equal(tool.finish(), undefined);
  assert.equal(tool.results.length, 0);
  click(4);
  key("Backspace");
  assert.equal(previews.at(-1).positions.length, 1);
  click(7);
  mouse("mousemove", 10);
  key("Enter");
  assert.equal(tool.activeMode, undefined);
  assert.equal(tool.results[0].positions.length, 2);
  assert.deepEqual(tool.results[0].positions[1], point(7));
  assert.equal(handler.getInputAction(Type.LEFT_DOUBLE_CLICK), action);
  tool.start("distance");
  click(3);
  click(8);
  assert.equal(tool.activeMode, undefined);
  assert.equal(tool.results.length, 2);
  tool.start("coordinate");
  const other = () => {};
  handler.setInputAction(other, Type.LEFT_DOUBLE_CLICK);
  key("Escape");
  assert.equal(handler.getInputAction(Type.LEFT_DOUBLE_CLICK), other);
  assert.equal(tool.activeMode, undefined);
});

test("拖动节点临时禁用相机，取消、结束和销毁均恢复原状态", async t => {
  const { tool, scene, viewer, mouse, key } = setup(t);
  await tool.ready;
  const initial = tool.add("distance", [point(0), point(2)]);
  const entities = viewer.dataSources.get(0).entities;
  const id = entities.values.find(entity => entity.point);
  scene.pick = () => ({ id });
  const camera = scene.screenSpaceCameraController;
  mouse("mousedown", 0);
  assert.equal(camera.enableInputs, false);
  mouse("mousemove", 7);
  key("Escape");
  assert.equal(camera.enableInputs, true);
  assert.equal(tool.results[0].distance, initial.distance);
  mouse("mouseup", 7);
  mouse("mousedown", 0);
  mouse("mousemove", 9);
  mouse("mouseup", 9);
  assert.equal(camera.enableInputs, true);
  assert.equal(tool.results[0].id, initial.id);
  assert.deepEqual(tool.results[0].positions[0], point(9));
  camera.enableInputs = false;
  mouse("mousedown", 9);
  tool.destroy();
  assert.equal(camera.enableInputs, false);
  assert.equal(entities.values.length, 0);
  assert.equal(viewer.dataSources.length, 0);
});

test("模型深度拾取、天空忽略、右键结束与贴地预览", t => {
  const { tool, scene, click, mouse } = setup(t);
  scene.pickPositionSupported = scene.useDepthPicking = true;
  scene.pick = () => ({ id: "building" });
  scene.pickPosition = () => point(15);
  tool.start("coordinate");
  click(1);
  assert.deepEqual(tool.results[0].positions[0], point(15));
  scene.globe.getHeight = () => 300;
  let preview;
  tool.changed.addEventListener(({ type, result }) => {
    if (type === "preview") preview = result;
  });
  tool.start("profile");
  click(1);
  mouse("mousemove", 5);
  assert.ok(preview.profile.length > 2);
  assert.ok(preview.profile.every(p => p.height === 300));
  click(5);
  click(8, 2);
  assert.equal(tool.results[1].positions.length, 2);
  scene.globe.pick = () => undefined;
  scene.pick = () => undefined;
  tool.start("coordinate");
  click(9);
  assert.equal(tool.activeMode, "coordinate");
  assert.equal(tool.results.length, 2);
});

test("显示单位与样式可变，导出结果为独立的 GeoJSON，单项清除保留其他数据", async t => {
  const { tool, viewer } = setup(t);
  await tool.ready;
  const coord = tool.add("coordinate", [point(3)]);
  const distance = tool.add("distance", [point(1), point(10)]);
  const area = tool.add("area", [point(0), point(10), point(5, 10)]);
  const original = distance.distance;
  tool.setUnits({ length: "km", area: "ha", precision: 3, coordinatePrecision: 4 });
  tool.setStyle({ lineColor: Color.RED, showSegments: false, font: "18px serif" });
  assert.match(coord.text, /0\.0030°/);
  assert.match(distance.text, /1\.002 km/);
  assert.equal(distance.distance, original);
  assert.match(area.text, / ha/);
  const entities = viewer.dataSources.get(0).entities.values;
  assert.equal(entities.find(e => e.label).label.font.getValue(), "18px serif");
  assert.deepEqual(entities.find(e => e.polyline).polyline.material.color.getValue(), Color.RED);
  assert.match(formatMeasurement("angle", { coordinates: [], angle: 90 }, { angle: "rad" }), /1\.57 rad/);
  assert.throws(() => tool.setUnits({ precision: -1 }), RangeError);
  assert.throws(() => tool.setPositions(area.id, [point(1)]), RangeError);
  const collection = tool.exportGeoJSON();
  assert.deepEqual(
    collection.features.map(f => f.geometry.type),
    ["Point", "LineString", "Polygon"]
  );
  const polygon = collection.features[2];
  const ring = polygon.geometry.coordinates[0];
  assert.equal(ring.length, 4);
  assert.deepEqual(ring.at(-1), ring[0]);
  polygon.properties.segments[0] = 0;
  assert.ok(area.segments[0] > 0);
  tool.clear(area.id);
  assert.equal(tool.results.length, 2);
  tool.clear();
  assert.equal(entities.length, 0);
  assert.deepEqual(tool.exportGeoJSON(), { type: "FeatureCollection", features: [] });
});

test("顺时针闭合多边形共用首尾节点，导出逆时针外环并同步分段顺序", t => {
  const { tool } = setup(t);
  const area = tool.add("area", [point(0), point(0, 8), point(10), point(0)]);
  assert.equal(area.positions.length, 3);
  const polygon = tool.exportGeoJSON().features[0];
  assert.equal(polygon.geometry.coordinates[0].length, 4);
  assert.ok(polygon.geometry.coordinates[0][1][0] > 0);
  assert.deepEqual(polygon.properties.segments, area.segments.toReversed());
});

test("异步添加数据源期间立即销毁无残留", async t => {
  const { tool, viewer } = setup(t);
  tool.start("triangle");
  tool.destroy();
  tool.destroy();
  await tool.ready;
  assert.equal(viewer.dataSources.length, 0);
  assert.throws(() => tool.start("coordinate"), /destroyed/);
});
