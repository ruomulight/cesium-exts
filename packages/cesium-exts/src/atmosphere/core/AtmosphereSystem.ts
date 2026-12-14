import type { Scene } from "cesium";

import type { AtmosphereResources } from "./AtmosphereResources";

import { type AtmosphereTarget, resolveScene } from "../integration/CesiumSceneAdapter";
import { hillaireModel, type HillaireResources } from "../models/hillaire/HillaireModel";
import { hillairePostProcessRenderer } from "../renderers/HillairePostProcessRenderer";
import { type AtmosphereOptions, resolveAtmosphereParameters } from "./AtmosphereParameters";
import { type AtmospherePipeline, defineAtmospherePipeline } from "./AtmospherePipeline";

const builtInPipelines = [
  defineAtmospherePipeline<Scene, HillaireResources>(hillaireModel, hillairePostProcessRenderer)
];
const activeScenes = new WeakSet<Scene>();

/**
 * 大气渲染系统入口：解析配置、选择管线、异步挂载并管理生命周期。
 *
 * 同一 Cesium `Scene` 同时只允许一个活动实例；卸载时须先调用 {@link AtmosphereSystem.destroy}，
 * 再销毁 Cesium Viewer / Scene。
 *
 * @example
 * ```ts
 * const atmosphere = new AtmosphereSystem(viewer, { quality: "adaptive" });
 * await atmosphere.ready;
 * // 卸载
 * atmosphere.destroy();
 * ```
 */
export class AtmosphereSystem {
  /** 校验并冻结后的最终参数。 */
  readonly parameters;
  /** 模型资源加载完成且渲染器挂载成功时兑现；初始化失败或被取消时 reject。 */
  readonly ready: Promise<void>;
  private readonly controller = new AbortController();
  private rendering: AtmosphereResources | undefined;

  /**
   * 创建并启动大气系统。
   *
   * @param target - Cesium `Viewer`、`CesiumWidget` 或 `Scene`
   * @param options - 大气配置选项
   * @param pipelines - 额外注册的自定义管线；优先于内置管线匹配
   * @throws Error 目标已销毁、参数对应的管线不存在，或该场景已存在活动实例时抛出
   */
  constructor(
    target: AtmosphereTarget,
    options: AtmosphereOptions = {},
    pipelines: readonly AtmospherePipeline<Scene>[] = []
  ) {
    this.parameters = resolveAtmosphereParameters(options);
    const { model, renderer } = this.parameters;
    const pipeline = [...pipelines, ...builtInPipelines].find(
      entry => entry.model === model && entry.renderer === renderer
    );
    if (!pipeline) throw new Error(`Unsupported atmosphere pipeline: ${model} / ${renderer}`);

    const scene = resolveScene(target);
    if (activeScenes.has(scene)) throw new Error("An AtmosphereSystem is already active for this scene");
    activeScenes.add(scene);
    this.ready = this.start(scene, pipeline);
  }

  /**
   * 异步启动管线，并处理初始化期间被销毁或场景被破坏的竞态。
   *
   * @param scene - 目标场景
   * @param pipeline - 已匹配的大气管线
   */
  private async start(scene: Scene, pipeline: AtmospherePipeline<Scene>): Promise<void> {
    try {
      const signal = this.controller.signal;
      const rendering = await pipeline.start(scene, this.parameters, signal);
      if (signal.aborted || scene.isDestroyed()) {
        rendering.destroy();
        signal.throwIfAborted();
        throw new Error("Atmosphere scene was destroyed during initialization");
      }
      this.rendering = {
        destroy() {
          try {
            rendering.destroy();
          } finally {
            activeScenes.delete(scene);
          }
        }
      };
    } catch (error) {
      activeScenes.delete(scene);
      throw error;
    }
  }

  /**
   * 停止大气渲染并释放全部资源。需在销毁 Cesium 目标之前调用。
   *
   * 幂等；若初始化仍在进行，`ready` 将以 `AbortError` reject。
   */
  destroy(): void {
    if (this.controller.signal.aborted) return;
    this.controller.abort();
    const rendering = this.rendering;
    this.rendering = undefined;
    rendering?.destroy();
  }
}
