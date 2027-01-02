import assert from "node:assert/strict";
import { test } from "node:test";
import { deflateRawSync } from "node:zlib";

import { buildPreviewUrl, createShareHash, parseShareHash } from "../src/util/editorUrl.ts";

const draft = { code: 'console.log("地图");\n', html: '<div id="map"></div>' };
const encode = text => deflateRawSync(text).toString("base64").replace(/=+$/, "");

for (const category of ["cesium", "openlayers"]) {
  test(`${category} 的 v2 链接保留代码，且引擎优先于旧查询参数`, () => {
    const hash = createShareHash(category, draft);
    assert.match(hash, /^#2:/);
    const legacyEditor = category === "cesium" ? "openlayers" : "cesium";
    assert.deepEqual(parseShareHash(hash, legacyEditor), { category, source: { ...draft, hash } });
  });
}

test("无版本和 v1 链接升级后可独立恢复引擎及草稿", () => {
  const data = encode(JSON.stringify([draft.code, draft.html]).slice(2, -2));
  for (const [prefix, editor] of [
    ["#", null],
    ["#1:", "openlayers"]
  ]) {
    const category = editor ?? "cesium";
    const result = parseShareHash(prefix + data, editor);
    assert.deepEqual(result, { category, source: { ...draft, hash: createShareHash(category, draft) } });
    assert.deepEqual(parseShareHash(result.source.hash), result);
  }
});

test("忽略损坏的链接、未知引擎及错误的代码字段类型", () => {
  const unknown = encode(JSON.stringify({ ...draft, category: "unknown" }));
  const invalid = encode(JSON.stringify({ ...draft, category: "cesium", html: null }));
  for (const hash of ["", "#", "#1:!", "#2:AA", "#3:abc", `#2:${unknown}`, `#2:${invalid}`]) {
    assert.equal(parseShareHash(hash), undefined);
  }
});

test("预览切换时保留其他参数，只在示例 ID 中保留斜杠", () => {
  const base = "https://example.org/app/?path=a%2Fb";
  const href = `${base}&editor=openlayers&id=old#stale`;
  const galleryId = "cesium/radar-scan";
  const hash = createShareHash("openlayers", draft);
  assert.equal(buildPreviewUrl(href, { galleryId }), `${base}&id=${galleryId}`);
  assert.equal(buildPreviewUrl(href, { galleryId, hash }), `${base}&id=${galleryId}`);
  assert.equal(buildPreviewUrl(href, { hash }), base + hash);
  assert.equal(buildPreviewUrl(href, {}), base);
});
