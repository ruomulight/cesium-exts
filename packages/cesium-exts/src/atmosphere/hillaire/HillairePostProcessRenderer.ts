import {
  Cartesian3,
  Matrix3,
  PixelDatatype,
  PixelFormat,
  PostProcessStage,
  PostProcessStageComposite,
  type Scene,
  SceneMode,
  Texture,
  Transforms
} from "cesium";

import type { AtmosphereRenderer } from "../core/AtmospherePipeline";
import type { AtmosphereLut } from "./HillaireLUT";
import type { HillaireResources } from "./HillaireModel";

import { computeMoonDirectionECEF, computeMoonFixedToECEFMatrix } from "../celestial/celestialDirections";
import {
  assertGlobeScene,
  getSceneContext,
  resolvePostHdrDatatype,
  takeOverAtmosphereScene
} from "../shared/CesiumSceneAdapter";
import { GROUND_RADIUS } from "./atmosphereMedium";
import { attachHillaireGlobeLighting } from "./HillaireGlobeLighting";
import { createHillaireViewCache } from "./HillaireViewCache";
import { buildTonemapFragmentShader, hillaireFragmentShader } from "./shaders";

/**
 * Hillaire 后处理渲染器。
 *
 * 接管 Cesium 场景的天空与光照渲染，挂载「大气散射 + 色调映射」两阶段后处理管线；
 * 在大气散射阶段采样 CPU 生成的透射率/多次散射 LUT 与 GPU 烘焙的视域 LUT，
 * 绘制太阳、月球、月夜辉光及空气透视效果。销毁时恢复全部被接管的场景状态。
 */
export const hillairePostProcessRenderer: AtmosphereRenderer<Scene, HillaireResources> = {
  id: "post-process",
  validate(scene, { cache }) {
    assertGlobeScene(scene);
    const caps = getSceneContext(scene);
    if (!caps.webgl2 || !caps.depthTexture) throw new Error("Hillaire requires WebGL 2 and a depth texture");
    if (cache.temporal) {
      throw new Error("Temporal accumulation is unavailable in the Hillaire atmosphere pass");
    }
  },

  attach(scene, { luts, moon }, parameters) {
    const { lighting, toneMapping } = parameters;
    const context = getSceneContext(scene);
    const restore = takeOverAtmosphereScene(scene, lighting.skyBox);
    const textures: Texture[] = [];
    const passes: (PostProcessStage | PostProcessStageComposite)[] = [];
    let releaseClouds: (() => void) | undefined;
    let destroyed = false;
    let pipeline: PostProcessStageComposite | undefined;
    let stopMoon: (() => void) | undefined;
    let stopMorph: (() => void) | undefined;
    let finishMorph: (() => void) | undefined;
    let viewCache: ReturnType<typeof createHillaireViewCache> | undefined;
    let detachGlobeLighting: (() => void) | undefined;

    /**
     * 将 CPU 生成的 RGBA8 LUT 上传为不可变 GPU 纹理。
     *
     * @param lut - LUT 数据
     * @returns 创建并登记待销毁的纹理
     */
    function upload(lut: AtmosphereLut): Texture {
      const texture = new Texture({
        context,
        width: lut.width,
        height: lut.height,
        source: { width: lut.width, height: lut.height, arrayBufferView: lut.pixels },
        pixelFormat: PixelFormat.RGBA,
        pixelDatatype: PixelDatatype.UNSIGNED_BYTE,
        flipY: false
      });
      textures.push(texture);
      return texture;
    }

    /** 按「后处理/事件 → 视域缓存/纹理 → 地球材质 → 场景状态」顺序释放资源。幂等。 */
    function destroy() {
      if (destroyed) return;
      destroyed = true;
      try {
        if (!scene.isDestroyed()) {
          stopMoon?.();
          stopMorph?.();
          finishMorph?.();
          if (pipeline && !pipeline.isDestroyed()) {
            if (!scene.postProcessStages.remove(pipeline)) pipeline.destroy();
          } else if (!pipeline) {
            for (const pass of passes) pass.destroy();
          }
        }
      } finally {
        try {
          releaseClouds?.();
          viewCache?.destroy();
          for (const texture of textures) {
            if (!texture.isDestroyed()) texture.destroy();
          }
        } finally {
          try {
            detachGlobeLighting?.();
          } finally {
            restore();
          }
        }
      }
    }

    try {
      if (lighting.ground) detachGlobeLighting = attachHillaireGlobeLighting(scene.globe);
      const transmittance = upload(luts.transmittance);
      const multipleScattering = luts.multipleScattering ? upload(luts.multipleScattering) : transmittance;
      const worldToAtmosphere = Cartesian3.multiplyByScalar(
        scene.globe.ellipsoid.oneOverRadii,
        GROUND_RADIUS,
        new Cartesian3()
      );
      // 透射率与多次散射 LUT 的共享 uniform；关闭多次散射时复用透射率纹理占位。
      const media = {
        u_transmittance: () => transmittance,
        u_multipleScattering: () => multipleScattering,
        u_useMultipleScattering: () => luts.multipleScattering !== undefined
      };
      // Lunar geometry is in ECEF, independent of the scaled atmosphere and the solar LUT cache.
      const direction = new Cartesian3(0, 0, 1);
      const inverse = Matrix3.clone(Matrix3.IDENTITY);
      if (lighting.moon) {
        const rotation = new Matrix3();
        stopMoon = scene.preRender.addEventListener((_scene: Scene, time) => {
          Transforms.computeIcrfToCentralBodyFixedMatrix(time, rotation);
          computeMoonDirectionECEF(time, rotation, scene.camera.positionWC, direction);
          computeMoonFixedToECEFMatrix(time, rotation, inverse);
          Matrix3.transpose(inverse, inverse);
        });
      }
      const options = parameters.moon;
      const radius = options.angularRadius ?? 0.014;
      const mean = moon && moon.albedoMean > 0 ? moon.albedoMean : 1;
      const radiance = options.radianceScale ?? (1546 * (radius / 0.014) ** 2) / mean;
      const datatype = resolvePostHdrDatatype(scene);
      // 200–600 km 内从体积积分过渡到云柱估算，同步调整曝光和大气积分预算。
      const orbitWeight = () => {
        if (!parameters.clouds) return 0;
        const t = Math.min(1, Math.max(0, (scene.camera.positionCartographic.height - 200000) / 400000));
        return t * t * (3 - 2 * t);
      };
      // 视域 LUT 仅在 HDR 颜色缓冲下启用；LDR 回退为着色器直接积分。
      viewCache = createHillaireViewCache(
        scene,
        context,
        parameters,
        worldToAtmosphere,
        media,
        datatype,
        transmittance
      );
      passes.push(
        new PostProcessStage({
          name: "hillaire-scattering",
          fragmentShader: hillaireFragmentShader,
          pixelDatatype: datatype,
          uniforms: {
            ...media,
            ...viewCache.uniforms,
            u_orbitWeight: orbitWeight,
            u_starBrightness: lighting.skyBox && scene.skyBox ? lighting.starBrightness : -1,
            u_drawSun: lighting.sun,
            u_drawMoon: lighting.moon,
            u_moonDirection: () => direction,
            u_moonFixedToECEFInv: () => inverse,
            u_moonPhase: () => {
              const phase = typeof options.phase === "function" ? options.phase() : options.phase;
              return phase !== undefined && phase >= 0 && phase <= 1 ? phase : -1;
            },
            u_moonRadius: radius,
            u_moonRadiance: radiance,
            u_moonTint: new Cartesian3(...(options.tint ?? [0.72, 1, 1.32])),
            u_moonSkyScale: options.skyGlowScale ?? 200000,
            u_hasMoonSurface: moon != null,
            u_moonSurface: () => moon?.texture ?? transmittance,
            u_worldToAtmosphere: worldToAtmosphere
          }
        })
      );
      // 云层在线性空间叠到天空和场景上，最后统一曝光和色调映射。
      if (parameters.clouds) {
        const { u_aerialView, u_aerialWeight } = viewCache.uniforms;
        const clouds = parameters.clouds.attach(
          scene,
          { ...media, u_aerialView, u_aerialWeight },
          worldToAtmosphere,
          datatype,
          orbitWeight
        );
        releaseClouds = clouds.destroy;
        passes.push(clouds.stage);
      }
      passes.push(
        new PostProcessStage({
          name: "hillaire-tonemap",
          fragmentShader: buildTonemapFragmentShader(),
          uniforms: { u_debugMode: 0, u_ditherScale: 1, u_agxExposure: 1, u_toneMapMode: toneMapping === "agx" ? 1 : 0 }
        })
      );
      const composite = new PostProcessStageComposite({ name: "hillaire-atmosphere", stages: passes });
      pipeline = composite;
      scene.postProcessStages.add(composite);
      // 场景投影/形态切换期间大气空间坐标失效，切换完成后再按模式恢复。
      stopMorph = scene.morphStart.addEventListener(() => {
        composite.enabled = false;
      });
      finishMorph = scene.morphComplete.addEventListener(() => {
        composite.enabled = scene.mode === SceneMode.SCENE3D;
      });
      scene.requestRender();
      return { destroy };
    } catch (error) {
      destroy();
      throw error;
    }
  }
};
