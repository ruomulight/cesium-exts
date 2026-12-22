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
- 风随 Cesium 模拟时间推进。要播放风场，设置 `viewer.clock.shouldAnimate = true`。风向以初始相机下方的局部北向为 0°，顺时针增加。风场通过整体旋转实现全球连续平流。
- `seed`、`weatherMap`、`resolutionScale` 和 `temporal` 在初始化时指定。自定义天气图为 `{ width, height, pixels: Uint8Array }`，RGBA8 全球等距圆柱投影，从南到北、从西经 180° 向东排列。R 表示云量，G 从层云过渡到积云，B 控制含水量，A 保留。
- 默认宽高各缩放到一半，以四分之一像素数执行体积积分。较慢的设备可以尝试 `resolutionScale: 0.375` 和 `maxSteps: 40`。时域重投影额外保存一张低分辨率云纹理，快速穿云有残影时可关闭 `temporal`。该开关独立于大气系统的 `cache.temporal`。

## 渲染顺序与边界

Hillaire 天空和地景 → 云壳积分 → 深度感知上采样和云影 → 统一色调映射。云层沿用大气的椭球缩放、太阳透射率和多次散射查找表。云内多次散射、空气透视的代表距离和地面投影为近似计算。投影在距离相机 120 km 内生效，遮挡依赖场景深度，未写入深度的半透明对象不参与遮挡。

当前实现为单层程序化云，使用三维 Perlin-Worley 和 Worley 噪声塑形。尚未接入真实气象体素或相机周围的三维密度缓存。
