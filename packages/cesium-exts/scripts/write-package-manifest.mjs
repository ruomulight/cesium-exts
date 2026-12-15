/**
 * 生成发布用的 `dist/package.json` 并将 `README.md` 复制到 `dist/`。
 *
 * 源码目录的 `package.json` 直接指向 `index.ts` 并依赖 workspace 的 `catalog:` 协议，
 * 构建完成后读取包清单，并用本次构建安装的 Cesium 版本替换 `catalog:` 说明符。
 * - 写入指向 `dist/` 产物的 `main`、`module`、`types` 与双格式 `exports`；
 * - 仅发布 `dist` 并排除 sourcemap；
 * - 复制 `README.md` 到 `dist/`，保证 npm 包包含说明文档。
 */
import { copyFile, readFile, writeFile } from "node:fs/promises";
import cesiumManifest from "cesium/package.json" with { type: "json" };

const manifestFile = await readFile(new URL("../package.json", import.meta.url), "utf8");
const {
  name,
  version,
  description,
  type,
  sideEffects,
  keywords,
  author,
  license,
  repository,
  homepage,
  bugs,
  peerDependencies,
  publishConfig
} = JSON.parse(manifestFile);
if (peerDependencies.cesium.startsWith("catalog:")) {
  peerDependencies.cesium = cesiumManifest.version;
}

/**
 * 发布包清单：入口指向 `dist/` 下的 ESM/CJS 产物及对应类型声明，
 * `files` 仅包含 `dist` 且排除 sourcemap。
 */
const releaseManifest = {
  name,
  version,
  description,
  type,
  main: "./dist/index.cjs",
  module: "./dist/index.mjs",
  types: "./dist/index.d.mts",
  exports: {
    ".": {
      import: { types: "./dist/index.d.mts", default: "./dist/index.mjs" },
      require: { types: "./dist/index.d.cts", default: "./dist/index.cjs" }
    },
    "./version": {
      import: { types: "./dist/version.d.mts", default: "./dist/version.mjs" },
      require: { types: "./dist/version.d.cts", default: "./dist/version.cjs" }
    },
    "./package.json": "./package.json"
  },
  files: ["dist", "!dist/**/*.map"],
  sideEffects,
  keywords,
  author,
  license,
  repository,
  homepage,
  bugs,
  peerDependencies,
  publishConfig: { registry: publishConfig.registry, access: publishConfig.access }
};

// 复制 README 并写入格式化后的发布清单（末尾保留换行，符合常规 JSON 格式）。
await copyFile(new URL("../README.md", import.meta.url), new URL("../dist/README.md", import.meta.url));
await writeFile(new URL("../dist/package.json", import.meta.url), `${JSON.stringify(releaseManifest, null, 2)}\n`);
