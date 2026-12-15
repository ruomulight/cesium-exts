import { defineConfig } from "tsdown";

export default defineConfig({
  entry: { index: "index.ts", version: "src/utils/version.ts" },
  outDir: "dist/dist",

  // 双格式输出：ESM + CJS
  format: ["esm", "cjs"],

  // 浏览器平台：Cesium 为浏览器三维引擎，库本身不依赖 Node 内置模块
  platform: "browser",

  // 固定扩展名（.mjs/.cjs/.d.mts/.d.cts），保证 ESM/CJS 双格式产物扩展名互不冲突
  fixedExtension: true,

  // 编译目标：兼容主流现代浏览器（与 Cesium 1.142 的基线一致）
  target: "es2020",

  // cesium 为 peerDependency，保持 external 不打包进产物，由使用方提供
  deps: {
    neverBundle: [/^cesium(?:\/|$)/]
  },

  dts: true,
  banner: ({ fileName }) =>
    fileName === "index.d.mts" || fileName === "index.d.cts"
      ? { dts: '/// <reference path="./types/texture.d.ts" />' }
      : undefined,

  // 输出 sourcemap，便于在示例应用中调试
  sourcemap: true,

  // 压缩产物代码（Oxc 完整压缩：代码压缩 + 死代码消除 + 变量混淆）
  minify: true,

  // 清理包根目录，避免保留旧布局里的文件。
  clean: ["dist"],

  // 开启 tree-shaking，剔除未使用的模块代码
  treeshake: true,

  // 跟随实际输出目录复制类型声明，避免修改 outDir 时遗漏文件
  copy: options => [
    { from: "src/atmosphere/assets/moon/*.webp", to: `${options.outDir}/assets/moon` },
    { from: "types/texture.d.ts", to: `${options.outDir}/types` }
  ],

  // CLI 输出中显示的名称
  name: "cesium-exts"
});
