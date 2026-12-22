import {
  BoundingRectangle,
  Cartesian3,
  Framebuffer,
  JulianDate,
  Matrix3,
  Matrix4,
  type PixelDatatype,
  PixelFormat,
  type PostProcessStage,
  RenderState,
  type Scene,
  SceneMode,
  Texture
} from "cesium";

import type { CloudSettings } from "../core/CloudOptions";

import { getSceneContext } from "../../atmosphere/shared/CesiumSceneAdapter";
import { FullscreenPass } from "../../atmosphere/shared/FullscreenPass";

// Cesium 在当前帧的后处理开始前清空并可能重用各阶段的输出。
// 在 preRender 中把上一帧的低分辨率云复制到独立纹理，禁止读写同一张附件。
function createTarget(
  scene: Scene,
  width: number,
  height: number,
  datatype: PixelDatatype,
  source: () => Texture | undefined
) {
  const context = getSceneContext(scene);
  const texture = new Texture({ context, width, height, pixelFormat: PixelFormat.RGBA, pixelDatatype: datatype });
  let framebuffer: Framebuffer | undefined;
  try {
    framebuffer = new Framebuffer({ context, colorTextures: [texture], destroyAttachments: false });
    const copy = new FullscreenPass(context, {
      framebuffer,
      renderState: RenderState.fromCache({ viewport: new BoundingRectangle(0, 0, width, height) }),
      uniformMap: { u_cloud: source },
      fragmentShaderSource: `
        uniform highp sampler2D u_cloud;
        void main() { out_FragColor = texelFetch(u_cloud, ivec2(gl_FragCoord.xy), 0); }
      `
    });
    return {
      texture,
      width,
      height,
      capture: () => copy.execute(context),
      destroy() {
        copy.command?.shaderProgram?.destroy();
        copy.destroy();
        framebuffer?.destroy();
        texture.destroy();
      }
    };
  } catch (error) {
    framebuffer?.destroy();
    texture.destroy();
    throw error;
  }
}

/** 在随风旋转的坐标系中进行重投影，CPU 双精度相减保留近处的相机位移。 */
export function createCloudHistory(
  scene: Scene,
  stage: () => PostProcessStage,
  scale: Cartesian3,
  wind: Matrix3,
  datatype: PixelDatatype,
  settings: () => Readonly<CloudSettings> | undefined,
  fallback: Texture
) {
  const inverseScale = new Cartesian3(1 / scale.x, 1 / scale.y, 1 / scale.z);
  const previousCamera = new Cartesian3();
  const position = new Cartesian3();
  const offset = new Cartesian3();
  const view = new Matrix3();
  const inverseWind = new Matrix3();
  const projection = new Matrix4();
  const previousProjection = new Matrix4();
  const output = () => (stage() as PostProcessStage & { outputTexture?: Texture }).outputTexture;
  let target: ReturnType<typeof createTarget> | undefined;
  let previousSettings: Readonly<CloudSettings> | undefined;
  let previousTime: JulianDate | undefined;
  let valid = false;
  let jitter = 0;
  const stop = scene.preRender.addEventListener((_scene: Scene, time: JulianDate) => {
    const current = settings();
    valid = false;
    if (!current || scene.mode !== SceneMode.SCENE3D || !stage().enabled) {
      previousSettings = undefined;
      return;
    }
    const { camera } = scene;
    const width = Math.ceil(scene.drawingBufferWidth * stage().textureScale);
    const height = Math.ceil(scene.drawingBufferHeight * stage().textureScale);
    Cartesian3.multiplyComponents(camera.positionWC, scale, position);
    Matrix3.multiplyByVector(wind, position, position);
    Cartesian3.subtract(position, previousCamera, offset);
    if (!target || target.width !== width || target.height !== height) {
      target?.destroy();
      target = createTarget(scene, width, height, datatype, output);
    } else if (
      current === previousSettings &&
      previousTime &&
      Math.abs(JulianDate.secondsDifference(time, previousTime)) < 10 &&
      Cartesian3.magnitudeSquared(offset) < 4 &&
      stage().ready &&
      output()
    ) {
      target.capture();
      valid = true;
      jitter = (jitter + 0.61803398875) % 1;
    }
    Matrix4.clone(previousProjection, projection);
    Matrix4.getMatrix3(camera.viewMatrix, view);
    Matrix3.multiplyByScale(view, inverseScale, view);
    Matrix3.transpose(wind, inverseWind);
    Matrix3.multiply(view, inverseWind, view);
    Matrix4.fromRotationTranslation(view, Cartesian3.ZERO, previousProjection);
    Matrix4.multiply(camera.frustum.projectionMatrix, previousProjection, previousProjection);
    Cartesian3.clone(position, previousCamera);
    previousTime = JulianDate.clone(time, previousTime);
    previousSettings = current;
  });
  return {
    uniforms: {
      u_previousProjection: () => projection,
      u_cameraOffset: () => offset,
      u_historyValid: () => valid,
      u_history: () => target?.texture ?? fallback,
      u_frameJitter: () => jitter
    },
    destroy() {
      stop();
      target?.destroy();
      target = undefined;
    }
  };
}
