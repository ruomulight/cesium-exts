import {
  type Cartesian3,
  Color,
  type PixelDatatype,
  PostProcessStage,
  PostProcessStageComposite,
  type Scene
} from "cesium";

import type { CloudWeatherMap } from "../weather/weatherMap";

import { GROUND_RADIUS } from "../../atmosphere/hillaire/atmosphereMedium";
import { getSceneContext } from "../../atmosphere/shared/CesiumSceneAdapter";
import { createCloudHistory } from "../rendering/history";
import { createCloudTextures } from "../rendering/textures";
import { cloudCompositeShader } from "../shaders/composite.frag";
import { cloudMarchShader } from "../shaders/march.frag";
import { trackWind } from "../weather/wind";
import { type CloudOptions, type CloudSettings, resolveCloudSettings } from "./CloudOptions";

/**
 * 由 AtmosphereSystem 管理的体积云图元。与 Hillaire 共用深度、太阳和散射 LUT。
 * 大气系统销毁时同时卸载，之后可重新挂载。
 *
 * @example
 * const clouds = new CloudPrimitive({ coverage: 0.6 });
 * const atmosphere = new AtmosphereSystem(viewer, { clouds });
 * await atmosphere.ready;
 * clouds.setOptions({ windSpeed: 25 });
 * atmosphere.destroy();
 */
export class CloudPrimitive {
  readonly resolutionScale: number;
  readonly temporal: boolean;
  readonly seed: number;
  private readonly weatherMap: CloudWeatherMap | undefined;
  private visible: boolean;
  private current: Readonly<CloudSettings>;
  private scene: Scene | undefined;

  constructor(options: CloudOptions = {}) {
    this.current = resolveCloudSettings(options);
    this.visible = options.show ?? true;
    this.resolutionScale = options.resolutionScale ?? 0.5;
    this.temporal = options.temporal ?? true;
    this.seed = options.seed ?? 1;
    if (!(this.resolutionScale > 0 && this.resolutionScale <= 1)) {
      throw new RangeError("Cloud resolutionScale must be in (0, 1]");
    }
    if (!Number.isSafeInteger(this.seed)) throw new RangeError("Cloud seed must be an integer");
    const map = options.weatherMap;
    if (
      map &&
      (!Number.isInteger(map.width) ||
        !Number.isInteger(map.height) ||
        map.width < 1 ||
        map.height < 1 ||
        !(map.pixels instanceof Uint8Array) ||
        map.pixels.length !== map.width * map.height * 4)
    ) {
      throw new RangeError("Cloud weatherMap must contain width × height RGBA8 pixels");
    }
    this.weatherMap = map;
  }

  get settings(): Readonly<CloudSettings> {
    return this.current;
  }

  get show(): boolean {
    return this.visible;
  }

  set show(value: boolean) {
    this.visible = value;
    this.scene?.requestRender();
  }

  /** 一次校验整组更新，不重建 GPU 纹理。 */
  setOptions(changes: Partial<CloudSettings>): void {
    this.current = resolveCloudSettings({ ...this.current, ...changes });
    this.scene?.requestRender();
  }

  /** @internal 由 Hillaire 渲染器挂载并接管返回的后处理阶段。 */
  attach(
    scene: Scene,
    media: Record<string, () => unknown>,
    worldScale: Cartesian3,
    datatype: PixelDatatype,
    orbitWeight: () => number = () => 0
  ) {
    if (this.scene) throw new Error("This CloudPrimitive is already attached");
    const textures = createCloudTextures(getSceneContext(scene), this.seed, this.weatherMap);
    const passes: PostProcessStage[] = [];
    let history: ReturnType<typeof createCloudHistory> | undefined;
    let wind: ReturnType<typeof trackWind> | undefined;
    const destroy = () => {
      history?.destroy();
      wind?.destroy();
      textures.destroy();
      this.scene = undefined;
    };
    try {
      const enabled = () => this.show && this.current.coverage > 0 && this.current.density > 0;
      const marchEnabled = () => enabled() && orbitWeight() < 1;
      wind = trackWind(scene, worldScale, 1000 * GROUND_RADIUS, () => this.current);
      const { rotation, shearAxis } = wind;
      if (this.temporal) {
        history = createCloudHistory(
          scene,
          () => passes[0]!,
          worldScale,
          rotation,
          datatype,
          () => (marchEnabled() ? this.current : undefined),
          textures.weather
        );
      }
      const common = {
        u_worldToAtmosphere: worldScale,
        u_weather: () => textures.weather,
        u_noise: () => textures.noise,
        u_wind: () => rotation,
        u_shearAxis: () => shearAxis,
        u_shadow: () => this.current.shadowStrength,
        u_coverage: () => this.current.coverage,
        u_density: () => this.current.density,
        u_bottom: () => this.current.baseHeight * 0.001,
        u_top: () => this.current.topHeight * 0.001
      };
      const march = new PostProcessStage({
        name: "volumecloud-march",
        fragmentShader: (this.temporal ? "#define CLOUD_HISTORY\n" : "") + cloudMarchShader,
        // 让 Cesium 的帧缓冲缓存区分云和默认黑底的其它后处理目标。
        clearColor: Color.TRANSPARENT,
        pixelDatatype: datatype,
        textureScale: this.resolutionScale,
        uniforms: {
          ...media,
          ...common,
          ...history?.uniforms,
          u_enabled: marchEnabled,
          u_maxSteps: () => this.current.maxSteps
        }
      });
      passes.push(march);
      passes.push(
        new PostProcessStage({
          name: "volumecloud-resolve",
          fragmentShader: cloudCompositeShader,
          pixelDatatype: datatype,
          uniforms: {
            ...common,
            u_enabled: enabled,
            u_transmittance: media.u_transmittance,
            u_orbitWeight: orbitWeight,
            u_cloud: march.name,
            u_historyValid: history?.uniforms.u_historyValid ?? false
          }
        })
      );
      // 两个阶段都读取原始深度，合成阶段还要保留全分辨率的天空和地景。
      const stage = new PostProcessStageComposite({
        name: "volumecloud",
        stages: passes,
        inputPreviousStageTexture: false
      });
      this.scene = scene;
      return { stage, destroy };
    } catch (error) {
      for (const pass of passes) pass.destroy();
      destroy();
      throw error;
    }
  }
}
