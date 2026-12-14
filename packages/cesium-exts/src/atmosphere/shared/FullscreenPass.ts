import type { Context, DrawCommand, Framebuffer, RenderState } from "cesium";

/**
 * 全屏片元 pass 的构造选项。
 */
export interface FullscreenPassOptions {
  /** fragment shader 源码（不含 #version/precision/v_textureCoordinates——Cesium ShaderSource 自动注入）。 */
  fragmentShaderSource: string;
  /** uniform 闭包表（Cesium createViewportQuadCommand 透传）。 */
  uniformMap: { [name: string]: () => unknown };
  /** 可选：写入自管 FBO（off-screen render target）。postRender blit 场景设。 */
  framebuffer?: Framebuffer | undefined;
  /** 可选：进 pass 调度时必须设（RenderState.fromCache 返回带 id 的缓存实例，
   *  DerivedCommand getDepthOnlyRenderState 访问 renderState.id 做缓存查找；缺则炸 "reading 'id'"）。
   *  postRender 手动 execute 可不传。 */
  renderState?: RenderState | undefined;
  /** 可选：进 pass 调度时设（如 VOXELS=10）。postRender 手动 execute 可不传。 */
  pass?: number | undefined;
}

// Cesium Context 公开 .d.ts 缺 createViewportQuadCommand（cesium-augment.d.ts Context 为空 interface）。
// 局部补最小形状（参照 historyBlit.ts:122 cast 模式 + spike SpikeContext）。
interface CesiumContext {
  createViewportQuadCommand: (
    fragmentShaderSource: string,
    overrides: {
      uniformMap?: { [uniformName: string]: () => unknown };
      framebuffer?: Framebuffer | undefined;
      pass?: number | undefined;
      renderState?: RenderState | undefined;
      owner?: unknown;
    }
  ) => DrawCommand;
}

/**
 * 全屏 fragment pass 封装。一个 FullscreenPass 持一个 DrawCommand（createViewportQuadCommand 装配）。
 *
 * 用法：
 *   - postRender 手动 execute：`pass.execute(context)`（renderState/pass 可不传）
 *   - 进 pass 调度：调用方读 `pass.command` 推入 primitive.update 的 commandList
 */
export class FullscreenPass {
  // 内部 mutable holder；getter 暴露只读视图（destroy 后置 undefined）。
  #command: DrawCommand | undefined;

  /**
   * 创建全屏绘制命令。
   *
   * @param context - Cesium 渲染上下文
   * @param options - 着色器源码、uniform 表与可选 FBO/渲染状态
   */
  constructor(context: Context, options: FullscreenPassOptions) {
    const ctx = context as unknown as CesiumContext;
    this.#command = ctx.createViewportQuadCommand(options.fragmentShaderSource, {
      uniformMap: options.uniformMap,
      framebuffer: options.framebuffer,
      renderState: options.renderState,
      pass: options.pass
    });
  }

  /**
   * 装配的 DrawCommand。
   *
   * 只读，无 setter；调用 {@link FullscreenPass.destroy} 后变为 `undefined`。
   */
  get command(): DrawCommand | undefined {
    return this.#command;
  }

  /**
   * 手动执行全屏绘制（用于 `postRender` 场景，如 history blit）。
   *
   * @param context - Cesium 渲染上下文
   */
  execute(context: Context): void {
    this.#command?.execute(context);
  }

  /**
   * 释放 command 引用。幂等。
   *
   * 注意：ShaderProgram 由 Cesium ShaderCache 管理，不在此显式 destroy。
   */
  destroy(): void {
    this.#command = undefined;
  }
}
