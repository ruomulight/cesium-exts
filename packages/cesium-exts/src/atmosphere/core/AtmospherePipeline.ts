import type { AtmosphereParameters } from "./AtmosphereParameters";
import type { AtmosphereResources } from "./AtmosphereResources";

/**
 * 大气模型：负责准备与渲染无关的 CPU/GPU 资源（如 LUT 和纹理）。
 *
 * @typeParam Target - 场景适配目标（例如 Cesium `Scene`）
 * @typeParam Resources - 模型产出的资源类型
 */
export interface AtmosphereModel<Target, Resources extends AtmosphereResources> {
  /** 模型唯一标识，与渲染器的 `id` 共同组成管线标识。 */
  readonly id: string;
  /**
   * 异步准备模型资源。
   *
   * @param target - 场景目标
   * @param parameters - 已解析的大气参数
   * @param signal - 取消信号；异步操作应尽快响应中止
   * @returns 模型资源句柄
   */
  prepare(target: Target, parameters: AtmosphereParameters, signal: AbortSignal): Promise<Resources>;
}

/**
 * 大气渲染器：校验目标并挂载后处理渲染管线。
 *
 * @typeParam Target - 场景适配目标（例如 Cesium `Scene`）
 * @typeParam Resources - 模型产出的资源类型
 */
export interface AtmosphereRenderer<Target, Resources extends AtmosphereResources> {
  /** 渲染器唯一标识。 */
  readonly id: string;
  /**
   * 在准备模型资源之前校验目标能力与参数组合，不满足时应抛出错误。
   *
   * @param target - 场景目标
   * @param parameters - 已解析的大气参数
   */
  validate?(target: Target, parameters: AtmosphereParameters): void;
  /**
   * 将模型资源挂载到目标场景。
   *
   * @param target - 场景目标
   * @param resources - 模型准备好的资源
   * @param parameters - 已解析的大气参数
   * @returns 渲染器资源句柄；销毁时应同时恢复被接管的场景状态
   */
  attach(target: Target, resources: Resources, parameters: AtmosphereParameters): AtmosphereResources;
}

/**
 * 将模型与渲染器绑定后的可执行大气管线。
 *
 * @typeParam Target - 场景适配目标（例如 Cesium `Scene`）
 */
export interface AtmospherePipeline<Target> {
  /** 模型标识。 */
  readonly model: string;
  /** 渲染器标识。 */
  readonly renderer: string;
  /**
   * 启动管线：校验目标 → 准备模型资源 → 挂载渲染器。
   *
   * @param target - 场景目标
   * @param parameters - 已解析的大气参数
   * @param signal - 取消信号
   * @returns 组合资源句柄；销毁时先释放渲染器，再释放模型资源
   */
  start(target: Target, parameters: AtmosphereParameters, signal: AbortSignal): Promise<AtmosphereResources>;
}

/**
 * 将 {@link AtmosphereModel} 与 {@link AtmosphereRenderer} 组合为一条 {@link AtmospherePipeline}。
 *
 * 启动过程中若取消、校验失败或挂载失败，会保证已创建的模型资源被释放；
 * 返回的资源句柄会按「渲染器 → 模型」的顺序销毁。
 *
 * @typeParam Target - 场景适配目标
 * @typeParam Resources - 模型产出的资源类型
 * @param model - 大气模型
 * @param renderer - 大气渲染器
 * @returns 可按模型/渲染器标识匹配的大气管线
 */
export function defineAtmospherePipeline<Target, Resources extends AtmosphereResources>(
  model: AtmosphereModel<Target, Resources>,
  renderer: AtmosphereRenderer<Target, Resources>
): AtmospherePipeline<Target> {
  return {
    model: model.id,
    renderer: renderer.id,
    async start(target, parameters, signal) {
      signal.throwIfAborted();
      renderer.validate?.(target, parameters);
      const resources = await model.prepare(target, parameters, signal);
      try {
        signal.throwIfAborted();
        const rendering = renderer.attach(target, resources, parameters);
        return {
          destroy() {
            try {
              rendering.destroy();
            } finally {
              resources.destroy();
            }
          }
        };
      } catch (error) {
        resources.destroy();
        throw error;
      }
    }
  };
}
