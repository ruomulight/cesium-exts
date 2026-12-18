import { Cartesian3, Cartographic, Ellipsoid } from "cesium";
import assert from "node:assert/strict";
import test from "node:test";

import { calculateMeasurement } from "../dist/index.mjs";

/** 由经纬度和椭球高构造世界坐标。 */
const point = (longitude, latitude, height) => Cartesian3.fromDegrees(longitude, latitude, height);
/** 断言数值在指定容差内近似相等。 */
const near = (value, expected, tolerance = 1e-6) =>
  assert.ok(Math.abs(value - expected) <= tolerance, `${value} ≈ ${expected} ± ${tolerance}`);

test("坐标以度和米返回，预览可缺少节点，无效坐标和越界点数被拒绝", () => {
  const a = point(116.38, 39.9, 78);
  const { coordinates } = calculateMeasurement("coordinate", [a]);
  near(coordinates[0].longitude, 116.38);
  near(coordinates[0].latitude, 39.9);
  near(coordinates[0].height, 78);
  assert.deepEqual(calculateMeasurement("profile", []), { coordinates: [] });
  assert.deepEqual(calculateMeasurement("area", [a]), { coordinates });
  assert.throws(() => calculateMeasurement("distance", [a, a, a]), RangeError);
  assert.throws(() => calculateMeasurement("coordinate", [Cartesian3.ZERO]), RangeError);
  assert.throws(() => calculateMeasurement("coordinate", [new Cartesian3(NaN, 0, 0)]), RangeError);
});

test("空间弦长、水平测地距离、有向高差及三角仰角分别计算", () => {
  const a = point(0, 0, 100);
  const b = point(1, 0, 10);
  const expectedArc = (Math.PI / 180) * Ellipsoid.WGS84.maximumRadius;
  const expectedChord = Cartesian3.distance(a, b);
  near(calculateMeasurement("distance", [a, b]).distance, expectedChord);
  near(calculateMeasurement("horizontal", [a, b]).horizontalDistance, expectedArc);
  near(calculateMeasurement("height", [a, b]).heightDifference, -90);
  const triangle = calculateMeasurement("triangle", [a, b]);
  near(triangle.horizontalDistance, expectedArc);
  near(triangle.distance, expectedChord);
  near(triangle.heightDifference, -90);
  near(triangle.angle, (Math.atan2(-90, expectedArc) * 180) / Math.PI);
  near(calculateMeasurement("triangle", [point(0, 0), a]).angle, 90);
});

test("角度取中间点的空间夹角，重合边不产生 NaN", () => {
  const a = point(0, 0, 3);
  const b = point(0, 0);
  const c = new Cartesian3(b.x, 4, 0);
  near(calculateMeasurement("angle", [a, b, c]).angle, 90);
  assert.equal(calculateMeasurement("angle", [a, a, c]).angle, undefined);
  const path = calculateMeasurement("polyline", [a, b, c, a]);
  assert.deepEqual(path.segments, [3, 4, 5]);
  near(path.distance, 12);
});

test("跨日期线的多边形按短边闭合，改变高度和绕序不影响面积", () => {
  const ring = [point(179.9995, 0), point(-179.9995, 0, 1200), point(-179.9995, 0.001), point(179.9995, 0.001)];
  const result = calculateMeasurement("area", ring);
  near(result.area, 12309.072, 0.01);
  near(result.perimeter, 443.788, 0.001);
  assert.equal(result.segments.length, 4);
  near(calculateMeasurement("area", ring.toReversed()).area, result.area);
  const local = [point(0, 0), point(0.001, 0), point(0.001, 0.001), point(0, 0.001)];
  near(calculateMeasurement("area", local).area, result.area);
});

test("自定义球体上的八分球三角形面积为 π/2", () => {
  const ellipsoid = Ellipsoid.UNIT_SPHERE;
  const nodes = [Cartesian3.UNIT_X, Cartesian3.UNIT_Y, Cartesian3.UNIT_Z];
  const result = calculateMeasurement("area", nodes, { ellipsoid });
  near(result.area, Math.PI / 2);
  near(result.perimeter, (Math.PI * 3) / 2);
});

test("剖面累计水平里程，贴地长度按原始折线节点拆分", () => {
  const positions = [point(0, 0), point(0.001, 0), point(0.002, 0)];
  const samples = [
    Cartographic.fromDegrees(0, 0),
    Cartographic.fromDegrees(0.0005, 0, 100),
    Cartographic.fromDegrees(0.001, 0),
    Cartographic.fromDegrees(0.002, 0)
  ];
  const result = calculateMeasurement("profile", positions, { samples });
  assert.equal(result.profile.length, 4);
  assert.equal(result.profile[1].height, 100);
  near(result.profile[0].distance, 0);
  near(result.profile[1].distance, 55.66, 0.001);
  near(result.horizontalDistance, 222.639, 0.001);
  near(result.profile.at(-1).distance, result.horizontalDistance);
  assert.ok(result.distance > result.horizontalDistance);
  assert.equal(result.segments.length, 2);
  near(result.segments[0], 2 * Cartesian3.distance(positions[0], point(0.0005, 0, 100)));
  near(result.segments[1], Cartesian3.distance(positions[1], positions[2]));
  assert.deepEqual(calculateMeasurement("polyline", positions, { samples }).segments, result.segments);
  const segment = calculateMeasurement("distance", positions.slice(0, 2), { samples: samples.slice(0, 3) });
  near(segment.distance, result.segments[0]);
  assert.throws(() => calculateMeasurement("profile", positions, { samples: samples.slice(0, 3) }), RangeError);
});

test("近对跖点拒绝不收敛的测地线计算，仍允许测量弦长", () => {
  const points = [point(0, 0), point(180, 0)];
  assert.throws(() => calculateMeasurement("horizontal", points), RangeError);
  near(calculateMeasurement("distance", points).distance, 2 * Ellipsoid.WGS84.maximumRadius);
});
