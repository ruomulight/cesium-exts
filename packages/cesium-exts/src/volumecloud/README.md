# 全球体积云

`CloudPrimitive` 由内置 Hillaire 后处理管线挂载。使用 Cesium 的 3D 地球、透视相机、WebGL 2 和深度纹理。示例位于 `apps/cesium-examples/gallery/cesium/volumecloud`。

```ts
import { AtmosphereSystem, CloudPrimitive } from "cesium-exts";

const clouds = new CloudPrimitive({
  coverage: 0.6,
  baseHeight: 1500,
  topHeight: 5200,
  windSpeed: 12,
  windDirection: 90,
  resolutionScale: 0.5,
  maxSteps: 64,
  temporal: true
});

const atmosphere = new AtmosphereSystem(viewer, { clouds });
await atmosphere.ready;

clouds.setOptions({ coverage: 0.75, shadowStrength: 0.35 });
clouds.show = true;
```

每个场景只创建一个 `AtmosphereSystem`。项目已有大气系统时，将 `clouds` 传入原来的构造选项。无需再调用 `scene.primitives.add`。卸载时，在销毁 Viewer 前调用 `atmosphere.destroy()`，会同时释放云层纹理和事件监听器。

## 调节天气与性能

- `settings` 为当前参数的只读快照。`setOptions` 可同时修改云量、密度、云底和云顶高度（米）、风速（米/秒）、风向（度）、投影强度和采样步数。参数范围见 [CloudOptions.ts](./core/CloudOptions.ts)。
- 风随 Cesium 模拟时间推进。要播放风场，设置 `viewer.clock.shouldAnimate = true`。风向以初始相机下方的局部北向为 0°，顺时针增加。整体旋转带动全球云层，云顶顺风倾斜。暂停时修改风向或风速仍会改变倾斜程度。设置 `windSpeed: 0` 同时停止平流并消除剪切。
- `seed`、`weatherMap`、`resolutionScale` 和 `temporal` 在初始化时指定。自定义天气图为 `{ width, height, pixels: Uint8Array }`，RGBA8 全球等距圆柱投影，从南到北、从西经 180° 向东排列。R 表示云量，G 从层云过渡到积云，B 控制含水量，A 保留。
- 默认宽高各缩放到一半，以四分之一像素数执行体积积分。较慢的设备可以尝试 `resolutionScale: 0.375` 和 `maxSteps: 40`。近距离穿云时，先提高 `maxSteps` 减少条纹，再按需提高 `resolutionScale` 改善轮廓。
- 默认启用时域重投影，额外保存一张低分辨率云纹理。视角转动或相机靠近云层时会降低历史权重。首帧、历史失效或关闭 `temporal` 时改用 3×3 深度感知滤波。关闭后细小云缘可能有颗粒感。该开关独立于大气系统的 `cache.temporal`。

## 渲染顺序与边界

示例的「全球云图」预设朝向西北太平洋。示例使用 NASA GSFC 的 [Blue Marble 云图](https://science.nasa.gov/earth/earth-observatory/the-blue-marble-true-color-global-imagery-at-1km-resolution/)（Reto Stöckli，Robert Simmon 增强处理）。[2048×1024 原始云图](https://assets.science.nasa.gov/content/dam/science/esd/eo/content-feature/bluemarble/images/cloud_combined_2048.jpg) 随示例本地加载，灰度用于估算云量、云型和含水量。风场驱动这张历史合成图随模拟时间移动。加载失败或在库中省略 `weatherMap` 时使用程序化天气。

相机高度 200 km 以下使用体积积分，200–600 km 平滑混合两条路径。600 km 以上跳过云体步进和历史复制，在全分辨率按可见云壳厚度估算不透明度，用天气图的多级纹理和三维噪声保留云带细节。此时 `maxSteps` 和 `resolutionScale` 只影响返回近景后的体积积分。搭配云层时，Hillaire 同步调整地表和空气散射曝光，将直接积分的最大采样数从 40 降至 12。

Hillaire 天空和地景 → 云壳积分 → 深度感知上采样和云影 → 统一色调映射。云层沿用大气的椭球缩放、太阳透射率和多次散射查找表。128 km 内优先复用空气透视缓存。关闭 `cache.aerialPerspective`、缓存尚未就绪或超出范围时，退回直接积分。

`shadowStrength` 同时控制地面投影和云下空气的遮蔽。近处沿太阳方向采样云体，距离相机 5–120 km 时逐渐过渡到天气图估算的区域遮蔽。设置为 0 可关闭这两种遮蔽，云体自身的阴影仍保留。遮挡依赖场景深度，未写入深度的半透明对象不参与遮挡。

## 参考方法与实现取舍

- [Skybolt](./doc/Rendering%20Planetwide%20Volumetric%20Clouds%20in%20Skybolt%20–%20Prograda.html) 的云量调制用于衔接全球天气图和局部云团。高频 Worley 噪声只向内侵蚀轮廓，随像素覆盖范围和步长逐渐淡出。三阶散射复用同一条太阳光路，逐阶降低消光、反照率和方向性。
- [Remote Sensing 16, 1622](./doc/remotesensing-16-01622-v3.pdf) 第 2.1–2.2 节的等值面和逆风回溯用于塑形。云底和云顶通过指数函数限制密度。默认天气图在球面上回溯生成卷曲锋面，自定义天气图跳过这一步。运行时按高度偏移三维噪声，模拟风切变。
- [Michelic](./doc/Michelic-Real-Time-Rendering-of-Procedurally-Generated-Planets-2.pdf) 第 5 节的边界带和分段积分用于减少云缘漏采和远景偏色。只在空区增大步长，近处沿太阳方向最多采样六次。以首个有效云样本为起点，前 8 km 与更远的云分别按消光贡献计算代表距离和空气透视。视线退出再进入云壳时，第二段直接计入远处。

当前使用单层云壳，层云和积云连续混合。风场、云内多次散射和远景光学厚度均为实时近似。
