# cesium-exts

[English](README.md)

基于 **pnpm workspace + Turborepo + TypeScript** 的 Cesium 扩展 monorepo：沉淀可复用的 Cesium 能力扩展库、配套 Vite 集成插件，以及一个 Sandcastle 风格的在线示例/调试应用。

## 项目定位

- **目标用户**：需要把 CesiumJS 接入 Vite / 现代前端工具链的前端与 GIS 开发者。
- **项目能力**：Vite 插件负责 Cesium 静态资源与 `CESIUM_BASE_URL` 的配置。扩展库提供交互测量、雷达扫描、动态发光墙、相机工具和地形高度图。

## 仓库结构

```text
.
├── apps/
│   └── cesium-examples/          # React + Vite 示例应用（Sandcastle 风格：Monaco 编辑器 + iframe 预览 + 画廊）
│       ├── gallery/cesium/       # 示例条目（sandcastle.yaml + index.html + main.js + thumbnail.jpg）
│       ├── templates/bucket.html # 预览 iframe 的宿主模板
│       └── env/                  # .env / .env.development / .env.production
├── packages/
│   ├── cesium-exts/              # 扩展库核心（雷达扫描 / 发光墙 / 相机工具 / 地形高度图）
│   ├── vite-cesium-plugin/       # Vite 插件：Cesium 静态资源托管、CESIUM_BASE_URL 注入、产物拷贝
│   └── vite-cesium-sandcastle/   # Vite 插件：Sandcastle 运行时（占位符 / bucket 模板）+ cesium-exts 源码直连
├── tooling/
│   ├── config-typescript/        # @repo/config-typescript：base / node / react 预设
│   ├── config-eslint/            # @repo/config-eslint：base / react 扁平配置
│   └── config-prettier/          # @repo/config-prettier
├── scripts/                      # verify-commit.sh、lint-staged-eslint.mjs
├── pnpm-workspace.yaml           # workspace 范围 + 分层 catalog 版本管理
└── turbo.json                    # build / check-types / lint / test / dev / clean 任务编排
```

## 技术栈

| 领域        | 选型                                                                        |
| ----------- | --------------------------------------------------------------------------- |
| 语言        | TypeScript（strict，`moduleResolution: bundler`）                           |
| 包管理      | pnpm 10 workspace + 分层 catalog（`catalog:tooling` / `catalog:cesium` 等） |
| 任务编排    | Turborepo（`envMode: strict`）                                              |
| 构建        | Vite（示例应用）、tsdown（库打包，ESM + CJS + d.ts）                        |
| 示例应用 UI | React 19 + React Compiler、Tailwind CSS 4、Base UI、Monaco Editor           |
| 三维引擎    | CesiumJS（库中为 `peerDependency`，避免多份 Cesium 实例）                   |
| 质量        | ESLint 扁平配置（含 perfectionist 导入排序）、Prettier、husky + lint-staged |
| 版本发布    | Changesets                                                                  |

## 环境要求

- Node.js **>= 22.22.1**（`.npmrc` 开启 `engine-strict`，版本不符会直接拒绝安装）
- pnpm **>= 10.12.1**（仓库固定 `packageManager: pnpm@10.12.1`）

## 快速开始

```bash
git clone https://github.com/ruomulight/cesium-exts.git
cd cesium-exts
pnpm install

# 启动全部 dev 任务（当前实际只有示例应用有 dev）
pnpm dev

# 或只启动示例应用
pnpm --filter cesium-examples dev
```

## 常用命令

```bash
pnpm build          # turbo build：构建库与示例应用
pnpm check-types    # turbo check-types：tsc --noEmit 类型检查
pnpm lint           # turbo lint：ESLint 检查
pnpm lint:fix       # ESLint 自动修复
pnpm format         # Prettier 格式化全仓
pnpm format:check   # Prettier 校验（适合 CI）
pnpm test           # turbo test
pnpm clean          # 清理构建产物与缓存
pnpm changeset      # 记录变更集
pnpm release        # 构建并通过 Changesets 发布
```

按包执行：

```bash
pnpm --filter cesium-exts build
pnpm --filter vite-cesium-plugin lint
```

## 在自己的项目中集成

### 1. Vite 中接入 Cesium

```ts
// vite.config.ts
import { defineConfig } from "vite";
import cesium from "vite-cesium-plugin";

export default defineConfig({
  plugins: [
    cesium({
      // false：把 Cesium 作为外部依赖，通过 <script> 引入并拷贝 Cesium.js（默认，构建更快）
      // true ：由打包器重新编译 Cesium 进产物
      rebuildCesium: false,
      // 开发期是否使用压缩版 Cesium（false 时使用 CesiumUnminified，便于调试）
      devMinifyCesium: false,
      // 静态资源基础路径，会注入为 CESIUM_BASE_URL
      cesiumBaseUrl: "cesium/"
    })
  ]
});
```

插件职责：开发期用 `serve-static` 托管 `node_modules/cesium/Build/...`；注入 `CESIUM_BASE_URL`；构建后把 `Assets`、`ThirdParty`、`Workers`、`Widgets`（以及非 rebuild 模式下的 `Cesium.js`）拷贝到产物目录；自动向 `index.html` 注入 `widgets.css` 与 `Cesium.js` 标签。

### 2. Sandcastle 模板占位符替换

```ts
import { defineConfig } from "vite";
import { cesiumExtsDev, cesiumSandcastle } from "vite-cesium-sandcastle";

export default defineConfig({
  plugins: [cesiumExtsDev(), cesiumSandcastle({ placeholder: "__CESIUM_BASE_URL__", cesiumBaseUrl: "/cesium/" })]
});
```

`cesiumSandcastle()` 负责 Sandcastle iframe 模板（`__CESIUM_BASE_URL__`、Tweakpane、`bucket.html`）。`cesiumExtsDev()` 可选：把 `cesium-exts` 源码直连到预览 iframe（GLSL 模块、Cesium 单例改写、HMR）。

### 3. 使用扩展库

```ts
import * as Cesium from "cesium";
import { flyToTarget, RadarScanPrimitive } from "cesium-exts";

const viewer = new Cesium.Viewer("cesiumContainer");

const radar = new RadarScanPrimitive(viewer, {
  positions: [{ longitude: 116.39, latitude: 39.91 }],
  radius: 1500,
  color: "#99ff00",
  speed: 1.0,
  scanAlpha: 0.8
});

flyToTarget(viewer, { targetPosition: Cesium.Cartesian3.fromDegrees(116.39, 39.91) });
```

- [雷达扫描](apps/cesium-examples/gallery/cesium/radar-scan)展示 `RadarScanPrimitive`。
- [发光墙](apps/cesium-examples/gallery/cesium/glow-wall)展示如何使用 `GlowWallPrimitive` 实现贴图流动。
- [地形高度图](apps/cesium-examples/gallery/cesium/terrain-height-map)展示如何使用 `createTerrainHeightMap` 将指定地理矩形内的地形瓦片网格栅格化为浮点纹理。

```ts
import { Rectangle } from "cesium";
import { createTerrainHeightMap } from "cesium-exts";

const heightMap = await createTerrainHeightMap(viewer, {
  rectangle: Rectangle.fromDegrees(116.3, 39.8, 116.5, 40.0)
});
try {
  const heights = heightMap.readHeights();
} finally {
  heightMap.destroy();
}
```

跨日期变更线的区域需要先拆分。查询单点高程时，可使用 `sampleTerrainMostDetailed`。

`HeatLayer` 封装了实验性的 Canvas 热力图引擎。`WindLayer` 目前为占位实现。

### 4. 交互测量

运行 `pnpm --filter cesium-examples dev`，在开发地址后加 `?id=measurement` 即可打开[离线模拟山地示例](apps/cesium-examples/gallery/cesium/measurement)。在已有 Viewer 上创建一个工具实例，后续切换模式时复用它。

```ts
import { Color } from "cesium";
import { MeasurementTool } from "cesium-exts";

const tool = new MeasurementTool(viewer, {
  sampleSpacing: 30,
  maxSamples: 512,
  style: { lineColor: Color.ORANGE, font: "14px sans-serif", showSegments: true }
});
const unsubscribe = tool.changed.addEventListener(({ type, result }) => {
  if (result) console.log(type, result.text, result.profile);
});
tool.start("polyline", { clampToGround: true });

async function exportMeasurements() {
  await tool.whenIdle();
  return JSON.stringify(tool.exportGeoJSON());
}

function dispose() {
  unsubscribe();
  tool.destroy();
}
```

左键加点，移动鼠标预览。定点数模式自动完成，多点模式右键或 Enter 完成。Backspace 撤销上一点，Esc 取消绘制或拖动。空闲时可拖动已完成的节点。仅拖动期间暂停相机输入，结束时恢复原设置。请在销毁 Viewer 前调用 `dispose()`。

| 模式                    | 节点数 | 结果                                                           |
| ----------------------- | ------ | -------------------------------------------------------------- |
| `coordinate`            | 1      | 经纬度、椭球高                                                 |
| `distance` / `polyline` | 2 / ≥2 | 空间直线或折线总长、分段长度。贴地时沿采样点累计               |
| `horizontal`            | 2      | 忽略高度的椭球测地距离                                         |
| `height`                | 2      | 终点椭球高减去起点椭球高                                       |
| `triangle`              | 2      | 空间直线、水平距离、高差、仰角                                 |
| `angle`                 | 3      | 以第二点为顶点的空间夹角                                       |
| `area`                  | ≥3     | 简单多边形的椭球投影面积近似值、测地周长。贴地时仍忽略地形起伏 |
| `profile`               | ≥2     | 始终沿地形采样，返回总长及各点经纬度、累计水平距离和高程       |

- `tool.add(mode, positions, options?)` 和 `tool.setPositions(id, positions)` 接受 `Cartesian3[]`。用 `tool.results` 读取已完成项，`tool.clear(id)` 删除单项，`tool.clear()` 清空本工具的数据。独立计算可直接调用 `calculateMeasurement(mode, positions)` 和 `formatMeasurement(mode, values, units)`。
- `tool.setStyle({ pointSize: 12, showSegments: false })` 更新标注和图形。`tool.setUnits({ length: "km", area: "ha", angle: "rad", precision: 3 })` 只改变显示。原始数值始终采用米、平方米和度。GeoJSON 使用经纬高，属性包含测量值和剖面样本。
- `changed` 事件包括 `start`、`preview`、`finish`、`edit`、`sample`、`update`、`cancel`、`clear`。提交和编辑后，贴地结果从 `pending` 转为 `sampled`，缺失高程时用已加载的地形或节点间插值，标为 `fallback`。切换地形源会重新采样。采样精度取决于地形数据、间距和采样上限。当服务没有可用层级信息时默认取第 12 级，可用 `terrainLevel` 调整。需要测地线的近对跖点之间应增加中间节点。

## 关键入口（便于定位问题）

| 文件                                                | 作用                                         |
| --------------------------------------------------- | -------------------------------------------- |
| `packages/cesium-exts/index.ts`                     | 库对外导出入口                               |
| `packages/cesium-exts/tsdown.config.ts`             | 库打包配置（ESM/CJS、external cesium、d.ts） |
| `packages/cesium-exts/types/cesium-extensions.d.ts` | Cesium 内部渲染 API 的补充类型声明           |
| `packages/vite-cesium-plugin/src/index.ts`          | Cesium 集成插件主体                          |
| `apps/cesium-examples/vite.config.ts`               | 示例应用构建与插件装配                       |
| `apps/cesium-examples/src/util/IframeBridge.ts`     | 编辑器与预览 iframe 的通信桥                 |
| `pnpm-workspace.yaml` / `turbo.json`                | workspace 与任务编排配置                     |

## 新增示例

画廊会高亮当前示例。复制带有 `?id=` 参数的地址即可分享该示例。

在 `apps/cesium-examples/gallery/cesium/<example-name>/` 下创建：

- `sandcastle.yaml`：标题、标签等元信息
- `index.html`：DOM 结构（可使用 `__CESIUM_BASE_URL__` 占位符）
- `main.js`：示例逻辑
- `thumbnail.jpg`：缩略图（缺省时可复用 `placeholder-thumbnail.jpg`）

## 新增 package

1. 在 `packages/<name>/` 创建包，`type: "module"`。
2. `tsconfig.json` 继承 `@repo/config-typescript/base.json`（或 `node.json` / `react.json`）。
3. `eslint.config.js` 复用 `@repo/config-eslint/base`。
4. 外部依赖统一写成 `catalog:<group>`，内部依赖写成 `workspace:*`。
5. 脚本名对齐 turbo 任务：`build`、`check-types`、`lint`、`test`、`clean`。

## 约定

- 根目录只放工程编排与公共配置；`packages/*` 产出可复用能力，不反向依赖 `apps/*`。
- Cesium 在库与插件中一律声明为 `peerDependency`，防止应用中出现多份 Cesium 实例。
- 提交信息由 husky + `scripts/verify-commit.sh` 校验，提交前自动执行 Prettier 与 ESLint。
