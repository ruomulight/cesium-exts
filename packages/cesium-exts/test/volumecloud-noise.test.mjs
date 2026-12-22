import assert from "node:assert/strict";
import test from "node:test";

import { createCloudNoise } from "../src/volumecloud/weather/noise.ts";

test("体积云噪声按种子稳定生成，改变分辨率时保留同一空间位置的 RG 值", () => {
  const low = createCloudNoise(0, 16);
  const high = createCloudNoise(0, 32);
  assert.equal(low.length, 16 ** 3 * 2);
  assert.deepEqual(low, createCloudNoise(0, 16));
  assert.notDeepEqual(low, createCloudNoise(1, 16));
  assert.throws(() => createCloudNoise(0, 24), RangeError);
  for (let z = 0; z < 16; z++) {
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        const i = 2 * (x + 16 * (y + 16 * z));
        const j = 4 * (x + 32 * (y + 32 * z));
        assert.equal(low[i], high[j]);
        assert.equal(low[i + 1], high[j + 1]);
      }
    }
  }
});

test("基础与细节通道的三轴跨界梯度和内部梯度接近，平铺时无跳变", () => {
  const size = 64;
  const data = createCloudNoise(1, size);
  for (const channel of [0, 1]) {
    for (const stride of [1, size, size * size]) {
      let across = 0;
      let inside = 0;
      for (let i = 0; i < size ** 3; i++) {
        const index = 2 * i + channel;
        if (Math.floor(i / stride) % size === 0) {
          across += Math.abs(data[index] - data[index + 2 * stride * (size - 1)]);
        } else {
          inside += Math.abs(data[index] - data[index - 2 * stride]);
        }
      }
      const ratio = (across * (size - 1)) / inside;
      assert.ok(ratio > 0.5 && ratio < 1.5, `channel=${channel}, stride=${stride}, ratio=${ratio}`);
    }
  }
});
