import { type CesiumWidget, type Context, PixelDatatype, type Scene, SceneMode, type Viewer } from "cesium";

/** 可传给 `AtmosphereSystem` 的 Cesium 场景目标。 */
export type AtmosphereTarget = Viewer | CesiumWidget | Scene;

/**
 * 从 `Viewer`、`CesiumWidget` 或 `Scene` 中解析出底层 `Scene`。
 *
 * @param target - Cesium 目标对象
 * @returns 对应的 Cesium 场景
 * @throws Error 目标已销毁时抛出
 */
export function resolveScene(target: AtmosphereTarget): Scene {
  if (target.isDestroyed()) throw new Error("Atmosphere target is destroyed");
  return "scene" in target ? target.scene : target;
}

/**
 * 获取场景的渲染上下文，并校验场景仍然存活。
 *
 * @param scene - Cesium 场景
 * @returns 场景的 WebGL 渲染上下文
 * @throws Error 场景已销毁时抛出
 */
export function getSceneContext(scene: Scene): Context {
  if (scene.isDestroyed()) throw new Error("Atmosphere scene is destroyed");
  return (scene as Scene & { context: Context }).context;
}

/**
 * 校验场景处于可运行 Hillaire 大气渲染的 3D 地球状态。
 *
 * @param scene - 待校验的 Cesium 场景
 * @throws Error 场景已销毁、非 3D 模式或未创建地球时抛出
 */
export function assertGlobeScene(scene: Scene): void {
  if (scene.isDestroyed() || scene.mode !== SceneMode.SCENE3D || !scene.globe) {
    throw new Error("The atmosphere post-process renderer requires a live 3D scene with a globe");
  }
}

/**
 * 接管 Cesium 场景的大气相关状态，返回恢复函数。
 *
 * 启用对数深度缓冲与地表深度测试，按配置显示天空盒，关闭 Cesium 自带太阳/月亮/大气/雾等渲染，
 * 并让地表关闭内置地面大气，交由 Hillaire 后处理统一绘制。若中途设置失败会立即恢复原状态。
 *
 * @param scene - 目标 Cesium 场景
 * @param showSkyBox - 接管期间是否显示原生天空盒
 * @returns 恢复接管前场景状态的幂等回调；场景销毁后调用为 no-op
 * @throws Error 场景不满足 {@link assertGlobeScene} 或对数深度不可用时抛出
 */
export function takeOverAtmosphereScene(scene: Scene, showSkyBox: boolean): () => void {
  assertGlobeScene(scene);
  const { globe, skyAtmosphere, skyBox, sun, moon, fog } = scene;
  const depthTestAgainstTerrain = globe.depthTestAgainstTerrain;
  const showGroundAtmosphere = globe.showGroundAtmosphere;
  const fogEnabled = fog.enabled;
  const logDepth = scene.logarithmicDepthBuffer;
  const hdr = scene.highDynamicRange;
  const skyObjects = [skyAtmosphere, skyBox, sun, moon].filter(object => object != null);
  const visibility = skyObjects.map(object => ({ object, show: object.show }));

  function restore() {
    if (scene.isDestroyed()) return;
    globe.depthTestAgainstTerrain = depthTestAgainstTerrain;
    globe.showGroundAtmosphere = showGroundAtmosphere;
    visibility.forEach(({ object, show }) => {
      object.show = show;
    });
    fog.enabled = fogEnabled;
    scene.logarithmicDepthBuffer = logDepth;
    scene.highDynamicRange = hdr;
    scene.requestRender();
  }

  try {
    scene.logarithmicDepthBuffer = true;
    if (!scene.logarithmicDepthBuffer) throw new Error("Logarithmic depth is unavailable");
    scene.highDynamicRange = false;
    globe.depthTestAgainstTerrain = true;
    globe.showGroundAtmosphere = false;
    for (const object of skyObjects) object.show = object === skyBox && showSkyBox;
    fog.enabled = false;
    return restore;
  } catch (error) {
    restore();
    throw error;
  }
}

/**
 * 为后处理阶段的中间渲染目标选择最高可用的像素数据类型。
 *
 * 优先半浮点 HDR，其次全浮点 HDR，均不可用时退回 `UNSIGNED_BYTE`。
 *
 * @param scene - Cesium 场景
 * @returns 中间颜色缓冲区应使用的像素数据类型
 */
export function resolvePostHdrDatatype(scene: Scene): PixelDatatype {
  const ctx = getSceneContext(scene);
  if (ctx.halfFloatingPointTexture && ctx.colorBufferHalfFloat) {
    return PixelDatatype.HALF_FLOAT;
  }
  if (ctx.colorBufferFloat && ctx.floatingPointTexture) {
    return PixelDatatype.FLOAT;
  }
  return PixelDatatype.UNSIGNED_BYTE;
}
