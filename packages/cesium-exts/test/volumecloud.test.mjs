import assert from "node:assert/strict";
import test from "node:test";

import { CloudPrimitive } from "../dist/index.mjs";
import { createWeatherMap } from "../src/volumecloud/weather/weatherMap.ts";

test("云层参数接受边界值，拒绝无效高度、步数、分辨率和非有限数", () => {
  const clouds = new CloudPrimitive({
    show: false,
    seed: 0,
    resolutionScale: 1,
    coverage: 0,
    density: 0,
    baseHeight: 0,
    topHeight: 1,
    windSpeed: 0,
    windDirection: -90,
    shadowStrength: 1,
    maxSteps: 8
  });
  assert.equal(clouds.show, false);
  assert.equal(clouds.seed, 0);
  assert.equal(clouds.resolutionScale, 1);
  assert.equal(clouds.settings.coverage, 0);
  assert.equal(clouds.settings.windSpeed, 0);
  for (const options of [
    { seed: 1.5 },
    { resolutionScale: 0 },
    { resolutionScale: 1.01 },
    { resolutionScale: NaN },
    { coverage: 1.1 },
    { density: -1 },
    { baseHeight: -1 },
    { baseHeight: 1500, topHeight: 1500.5 },
    { topHeight: 100_000 },
    { windSpeed: -1 },
    { windDirection: Infinity },
    { shadowStrength: 1.1 },
    { maxSteps: 7 },
    { maxSteps: 8.5 },
    { maxSteps: 129 }
  ]) {
    assert.throws(() => new CloudPrimitive(options), RangeError, Object.keys(options).join(", "));
  }
});

test("setOptions 整组校验后才更新，保留未指定的参数和旧快照", () => {
  const clouds = new CloudPrimitive({ baseHeight: 1000, topHeight: 2000, density: 1.4 });
  const initial = clouds.settings;
  assert.ok(Object.isFrozen(initial));
  assert.throws(() => clouds.setOptions({ baseHeight: 3000, density: 0 }), RangeError);
  assert.equal(clouds.settings, initial);
  assert.equal(clouds.settings.density, 1.4);
  const changes = { baseHeight: 3000, topHeight: 4000, maxSteps: 128, coverage: 1 };
  clouds.setOptions(changes);
  assert.deepEqual(clouds.settings, { ...initial, ...changes });
  assert.equal(initial.baseHeight, 1000);
  clouds.show = false;
  assert.equal(clouds.show, false);
});

test("外部天气图需要正整数宽高和等长的 RGBA8 像素数据", () => {
  const map = { width: 3, height: 2, pixels: new Uint8Array(24) };
  assert.doesNotThrow(() => new CloudPrimitive({ weatherMap: map }));
  for (const weatherMap of [
    { ...map, width: 0, pixels: new Uint8Array() },
    { ...map, width: 1.5, height: 4 },
    { ...map, pixels: new Uint8Array(18) },
    { ...map, pixels: new Float32Array(24) }
  ]) {
    assert.throws(() => new CloudPrimitive({ weatherMap }), RangeError);
  }
});

test("程序化天气图随种子稳定生成，两极各经度一致，跨日期线无突变", () => {
  const map = createWeatherMap(42);
  const { width, height, pixels } = map;
  assert.doesNotThrow(() => new CloudPrimitive({ weatherMap: map }));
  assert.deepEqual(map, createWeatherMap(42));
  assert.notDeepEqual(pixels, createWeatherMap(43).pixels);
  for (const row of [0, height - 1]) {
    const pole = 4 * row * width;
    for (let col = 1; col < width; col++) {
      const i = pole + 4 * col;
      assert.deepEqual(pixels.subarray(i, i + 4), pixels.subarray(pole, pole + 4));
    }
  }

  // 经度取像素中心，首尾列相隔一个采样间距，比较平均梯度而非要求两列相等。
  for (const channel of [0, 1, 2]) {
    let seam = 0;
    let interior = 0;
    for (let row = 0; row < height; row++) {
      const first = 4 * row * width + channel;
      seam += Math.abs(pixels[first] - pixels[first + 4 * (width - 1)]);
      for (let col = 1; col < width; col++) {
        const index = first + 4 * col;
        interior += Math.abs(pixels[index] - pixels[index - 4]);
      }
    }
    assert.ok(seam > 0 && seam < (2 * interior) / (width - 1), `channel=${channel}`);
  }
});
