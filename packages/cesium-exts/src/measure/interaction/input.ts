import {
  type Cartesian2,
  type Cartesian3,
  ScreenSpaceEventHandler,
  ScreenSpaceEventType as Type,
  type Viewer
} from "cesium";

import type { MeasurementRenderer } from "./renderer";

/**
 * 输入处理器向测量工具转发的操作回调。
 */
interface InputActions {
  /** 左键点击屏幕位置。 */
  click(position: Cartesian2): void;
  /** 鼠标移动到的屏幕位置。 */
  move(position: Cartesian2): void;
  /** 左键按下屏幕位置（用于开始拖动节点）。 */
  down(position: Cartesian2): void;
  /** 左键或指针抬起（结束拖动）。 */
  up(): void;
  /** 右键或 Enter：完成当前测量。 */
  finish(): void;
  /** Escape、失焦或指针取消：取消当前操作。 */
  cancel(): void;
  /** Backspace：撤销上一个节点。 */
  undo(): void;
}

/**
 * 测量工具的输入适配器。
 *
 * 独立创建 `ScreenSpaceEventHandler` 监听鼠标事件，并在绘制或拖动期间临时接管
 * Viewer 的点击/双击监听、相机输入与键盘快捷键；释放时恢复原状态。
 */
export class MeasurementInput {
  /** 本工具专属的屏幕空间事件处理器。 */
  private readonly handler: ScreenSpaceEventHandler;
  /** 画布所属文档，用于绑定键盘与全局指针事件。 */
  private readonly document: Document;
  /** 释放时需要执行的恢复函数列表。 */
  private readonly restore: (() => void)[] = [];

  /**
   * @param viewer - Cesium Viewer
   * @param actions - 交互操作回调
   */
  constructor(
    private readonly viewer: Viewer,
    private readonly actions: InputActions
  ) {
    const canvas = viewer.canvas;
    this.document = canvas.ownerDocument;
    this.handler = new ScreenSpaceEventHandler(canvas);
    this.handler.setInputAction(
      ({ position }: ScreenSpaceEventHandler.PositionedEvent) => actions.click(position),
      Type.LEFT_CLICK
    );
    this.handler.setInputAction(
      ({ endPosition }: ScreenSpaceEventHandler.MotionEvent) => actions.move(endPosition),
      Type.MOUSE_MOVE
    );
    this.handler.setInputAction(
      ({ position }: ScreenSpaceEventHandler.PositionedEvent) => actions.down(position),
      Type.LEFT_DOWN
    );
    this.handler.setInputAction(actions.up, Type.LEFT_UP);
    this.handler.setInputAction(actions.finish, Type.RIGHT_CLICK);
  }

  /**
   * 全局键盘事件处理器。
   *
   * 忽略输入框、可编辑区域、输入法组合态、修饰键组合以及已阻止默认行为的事件，
   * 将 Escape/Backspace/Enter 分别映射为取消、撤销与完成。
   */
  private keyDown = (event: KeyboardEvent) => {
    const target = event.target as HTMLElement | null;
    if (
      event.defaultPrevented ||
      event.isComposing ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      target?.isContentEditable ||
      target?.closest?.("input, textarea, select")
    )
      return;
    switch (event.key) {
      case "Escape":
        this.actions.cancel();
        break;
      case "Backspace":
        this.actions.undo();
        break;
      case "Enter":
        this.actions.finish();
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  /**
   * 开始捕获输入：移除 Viewer 原有的点击处理并绑定键盘监听。
   *
   * 拖动模式下还会临时禁用相机输入，并监听全局抬起/失焦/取消事件，
   * 防止修饰键变化导致 Cesium 漏发 `LEFT_UP` 而卡在拖动状态。
   *
   * @param dragging - 是否处于节点拖动模式
   */
  capture(dragging: boolean) {
    const { screenSpaceEventHandler: handler, scene, canvas } = this.viewer;
    for (const type of [Type.LEFT_CLICK, Type.LEFT_DOUBLE_CLICK, Type.RIGHT_CLICK]) {
      const previous = handler.getInputAction(type);
      if (!previous) continue;
      handler.removeInputAction(type);
      this.restore.push(() => {
        if (!handler.isDestroyed() && !handler.getInputAction(type)) handler.setInputAction(previous, type);
      });
    }
    this.document.addEventListener("keydown", this.keyDown);
    if (dragging) {
      const controller = scene.screenSpaceCameraController;
      const enabled = controller.enableInputs;
      controller.enableInputs = false;
      // 修饰键在拖动中发生变化时，Cesium 可能不会发送无修饰键的 LEFT_UP。
      this.document.addEventListener("pointerup", this.actions.up);
      this.document.addEventListener("mouseup", this.actions.up);
      this.document.defaultView?.addEventListener("blur", this.actions.cancel);
      canvas.addEventListener("pointercancel", this.actions.cancel, true);
      this.restore.push(() => {
        if (!scene.isDestroyed()) controller.enableInputs = enabled;
        this.document.removeEventListener("pointerup", this.actions.up);
        this.document.removeEventListener("mouseup", this.actions.up);
        this.document.defaultView?.removeEventListener("blur", this.actions.cancel);
        canvas.removeEventListener("pointercancel", this.actions.cancel, true);
      });
    }
  }

  /**
   * 解除当前捕获并恢复各事件的原始处理逻辑。幂等。
   */
  release() {
    this.document.removeEventListener("keydown", this.keyDown);
    for (const restore of this.restore.splice(0)) restore();
  }

  /**
   * 销毁输入处理器：解除监听并释放 `ScreenSpaceEventHandler`。
   */
  destroy() {
    this.release();
    this.handler.destroy();
  }
}

/**
 * 将屏幕位置拾取为世界坐标。
 *
 * 非贴地模式优先使用深度拾取以支持模型和 3D Tiles，同时避免拾取本工具的辅助实体；
 * 贴地模式或深度拾取不可用时退回地球表面拾取，最终兜底到椭球面；天空位置返回 `undefined`。
 *
 * @param viewer - Cesium Viewer
 * @param renderer - 当前测量渲染器，用于过滤自身实体
 * @param position - 屏幕坐标
 * @param ground - 是否仅拾取地表（贴地模式）
 * @returns 世界坐标；未命中任何可拾取表面时返回 `undefined`
 */
export function pickWorld(
  viewer: Viewer,
  renderer: MeasurementRenderer,
  position: Cartesian2,
  ground: boolean
): Cartesian3 | undefined {
  const { scene, camera } = viewer;
  if (!ground && scene.pickPositionSupported && scene.useDepthPicking) {
    const picked = scene.pick(position);
    if (picked && (!renderer.owns(picked.id) || (!scene.pickTranslucentDepth && renderer.isDynamic(picked.id)))) {
      const world = scene.pickPosition(position);
      if (world) return world;
    }
  }
  const ray = camera.getPickRay(position);
  return (ray && scene.globe?.pick(ray, scene)) ?? camera.pickEllipsoid(position, scene.ellipsoid);
}
