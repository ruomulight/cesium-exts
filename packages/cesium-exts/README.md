# cesium-exts

CesiumJS 三维可视化扩展库，提供大气渲染、雷达扫描、发光墙、相机控制和地形高度图工具。

## 安装

```bash
npm install cesium-exts
```

Cesium 是此包的对等依赖。已有 Cesium 项目请确认安装的版本符合 `package.json` 中的 `peerDependencies.cesium`。

## 使用

在已有的 Cesium `Viewer` 上添加雷达扫描。

```ts
import { RadarScanPrimitive } from "cesium-exts";

const radar = new RadarScanPrimitive(viewer, {
  positions: [{ longitude: 116.39, latitude: 39.91 }],
  radius: 1500,
  color: "#99ff00",
  speed: 1,
  scanAlpha: 0.8
});
```

包提供 ESM、CommonJS 和 TypeScript 类型声明。可通过 `cesium-exts/version` 导入 `cesiumExtsVersion` 和 `cesiumVersion`。

更多用法见[项目文档](https://github.com/ruomulight/cesium-exts/blob/main/README_CN.md)。
