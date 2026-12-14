import type { Scene } from "cesium";

import type { AtmosphereModel } from "../../core/AtmospherePipeline";
import type { AtmosphereResources } from "../../core/AtmosphereResources";

import { getSceneContext } from "../../integration/CesiumSceneAdapter";
import { defaultMoonTextures } from "../../moonAssets";
import { loadMoonTextures, type MoonTextures } from "../../shared/moonTexture";
import { type AtmosphereLut, buildMultipleScatteringLut, buildTransmittanceLut, type HillaireLUT } from "./HillaireLUT";

/**
 * Hillaire 大气模型在 CPU 侧准备的资源。
 */
export interface HillaireResources extends AtmosphereResources {
  /** 加载并合成后的月面纹理；未启用月球或贴图加载失败时为 `undefined`。 */
  readonly moon?: MoonTextures | undefined;
  /** 透射率与多次散射查找表。 */
  readonly luts: HillaireLUT;
}

// 两张 CPU 查找表只依赖固定的大气参数。按需计算，GPU 纹理仍由各场景管理。
let transmittance: AtmosphereLut | undefined;
let multipleScattering: AtmosphereLut | undefined;

function copyLut(lut: AtmosphereLut): AtmosphereLut {
  // pixels 可由调用方修改，不能直接暴露缓存。
  return { ...lut, pixels: lut.pixels.slice() };
}

function prepareLuts(includeScattering: boolean): HillaireLUT {
  transmittance ??= buildTransmittanceLut();
  const luts = { transmittance: copyLut(transmittance) };
  if (!includeScattering) return luts;

  multipleScattering ??= buildMultipleScatteringLut(transmittance);
  return { ...luts, multipleScattering: copyLut(multipleScattering) };
}

/** 准备大气查找表和当前场景的月面纹理。 */
export const hillaireModel: AtmosphereModel<Scene, HillaireResources> = {
  id: "hillaire",
  async prepare(scene, { lighting, moon }, signal) {
    signal.throwIfAborted();
    const luts = prepareLuts(lighting.multipleScattering);
    let surface: MoonTextures | undefined;
    if (lighting.moon && moon.textures !== false) {
      const urls = moon.textures ?? defaultMoonTextures();
      surface = await loadMoonTextures(getSceneContext(scene), urls, {
        signal,
        displacementScale: moon.displacementScale ?? 1
      });
    }
    return {
      luts,
      moon: surface,
      destroy() {
        if (surface && !surface.texture.isDestroyed()) surface.texture.destroy();
      }
    };
  }
};
