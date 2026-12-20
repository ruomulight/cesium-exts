import { Cartesian2, Cartesian3, createGuid, CustomDataSource, Event, type Viewer } from "cesium";

import type {
  MeasurementEvent,
  MeasurementMode,
  MeasurementOptions,
  MeasurementResult,
  MeasurementStyle,
  MeasurementToolOptions,
  MeasurementUnits
} from "./types";

import { formatMeasurement, resolveStyle, resolveUnits } from "./core/format";
import { calculateMeasurement } from "./core/geometry";
import { toGeoJSON } from "./geojson";
import { MeasurementInput, pickWorld } from "./interaction/input";
import { MeasurementRenderer } from "./interaction/renderer";
import { measurementModes } from "./modes";
import { previewGround, sampleMeasurement, samplingOptions } from "./terrain";

/** 绘制中或已完成测量共享的最小路径数据结构。 */
type Path = Pick<MeasurementResult, "id" | "mode" | "positions" | "clampToGround">;

/** 填充默认值后的地形采样参数，可在运行时整体更新。 */
type SamplingOptions = Required<Pick<MeasurementToolOptions, "sampleSpacing" | "maxSamples" | "terrainLevel">>;

/**
 * 深拷贝节点坐标，并规范化已闭合的区域环。
 *
 * 区域模式若首尾点重合会移除末尾重复点，编辑时首尾共用同一个节点。
 *
 * @param mode - 测量模式
 * @param positions - 原始节点坐标
 * @returns 拷贝后的节点数组
 */
function copyNodes(mode: MeasurementMode, positions: readonly Cartesian3[]) {
  const nodes = positions.map(p => Cartesian3.clone(p));
  // 允许传入已经闭合的环。编辑时首尾共用同一个节点。
  if (mode === "area" && nodes.length >= 3 && Cartesian3.equals(nodes[0]!, nodes.at(-1)!)) nodes.pop();
  return nodes;
}

/**
 * 绑定到一个 Cesium Viewer 的交互测量会话。
 *
 * 左键加点、移动鼠标预览，右键或 Enter 完成，Esc 取消，Backspace 撤销上一点；
 * 空闲时可直接拖动已完成测量的节点。结果通过 `changed` 事件同步，
 * 贴地测量完成后会异步采样地形并再次触发 `sample` 事件。
 *
 * 每个 Viewer 同时只应复用一个工具实例，并在销毁 Viewer 前调用 {@link MeasurementTool.destroy}。
 */
export class MeasurementTool {
  /** 测量状态变化事件，携带事件类型与可选结果。 */
  readonly changed = new Event<(event: MeasurementEvent) => void>();
  /** 数据源加入 Viewer 后兑现；销毁时若仍在等待会安全移除数据源。 */
  readonly ready: Promise<void>;
  /** 承载测量图形实体的自定义数据源。 */
  private readonly source = new CustomDataSource("Measurements");
  /** 负责实体复用与样式渲染的渲染器。 */
  private readonly renderer: MeasurementRenderer;
  /** 负责鼠标/键盘交互与事件捕获的输入适配器。 */
  private readonly input: MeasurementInput;
  /** 已完成测量结果，保持创建顺序。 */
  private readonly records = new Map<string, MeasurementResult>();
  /** 测量 id 到当前有效地形采样任务的令牌映射。 */
  private readonly pending = new Map<string, symbol>();
  /** 等待所有挂起采样完成时唤醒的回调集合。 */
  private readonly waiters = new Set<() => void>();
  /** 校验后的地形采样配置。 */
  private sampling: SamplingOptions;
  /** 监听地形源切换并在需要时重新采样。 */
  private readonly removeTerrainListener;
  /** 是否允许拖动已完成节点。 */
  private editable: boolean;
  /** 默认是否启用贴地拾取与采样。 */
  private clamp: boolean;
  /** 当前显示样式。 */
  private style: MeasurementStyle;
  /** 当前显示单位与精度。 */
  private units: MeasurementUnits;
  /** 正在交互绘制的路径；空闲时为 `undefined`。 */
  private drawing: Path | undefined;
  /** 正在拖动的节点所属测量与索引。 */
  private dragging: { id: string; index: number } | undefined;
  /** 当前动态预览结果（绘制或拖动中）。 */
  private preview: MeasurementResult | undefined;
  /** 是否已销毁。 */
  private destroyed = false;
  /** 待处理的鼠标移动位置。高频移动事件合并到下一帧处理。 */
  private pendingMove: Cartesian2 | undefined;
  /** 当前待执行的移动帧请求。 */
  private moveFrame: number | undefined;
  /** 承载画布的动画帧宿主窗口；无默认视图时退化为同步处理移动事件。 */
  private readonly frameWindow: Window | undefined;

  /**
   * 创建测量工具并挂载数据源与输入监听。
   *
   * @param viewer - 存活的 Cesium Viewer
   * @param options - 单位、样式、采样与编辑选项
   * @throws Error Viewer 不存在或已销毁时抛出
   * @throws RangeError 单位、样式或采样选项非法时抛出
   */
  constructor(
    private readonly viewer: Viewer,
    options: MeasurementToolOptions = {}
  ) {
    if (!viewer || viewer.isDestroyed()) throw new Error("MeasurementTool requires a live Cesium Viewer");
    this.units = resolveUnits(options.units);
    this.style = resolveStyle(options.style);
    this.sampling = samplingOptions(options);
    this.editable = options.editable ?? true;
    this.clamp = options.clampToGround ?? false;
    const { scene, dataSources } = viewer;
    this.frameWindow = viewer.canvas?.ownerDocument?.defaultView ?? undefined;
    this.renderer = new MeasurementRenderer(this.source.entities, scene.ellipsoid);
    this.input = new MeasurementInput(viewer, {
      click: position => {
        // 先应用排队的移动，再处理点击，保证预览与落点顺序一致。
        this.flushScheduledMove();
        this.onPointer(position, true);
      },
      move: position => this.scheduleMove(position),
      down: position => this.beginDrag(position),
      up: () => this.endDrag(),
      finish: () => this.finish(),
      cancel: () => this.cancel(),
      undo: () => this.undo()
    });
    this.removeTerrainListener = scene.terrainProviderChanged?.addEventListener(() => {
      this.resampleGround();
      this.notify({ type: "update" });
    });
    // DataSourceCollection.add 总是异步完成，即使传入的是已有对象。
    this.ready = dataSources.add(this.source).then(() => {
      if (viewer.isDestroyed()) return;
      if (this.destroyed) dataSources.remove(this.source, true);
      else scene.requestRender();
    });
  }

  /** 当前正在交互绘制的测量模式；空闲时返回 `undefined`。 */
  get activeMode() {
    return this.drawing?.mode;
  }

  /** 已完成的结果，按创建顺序排列；节点可通过 {@link MeasurementTool.setPositions} 修改。 */
  get results(): readonly MeasurementResult[] {
    return Array.from(this.records.values());
  }

  /**
   * 等待当前有效的地形采样全部完成，适合在导出结果前调用。
   *
   * 先等待数据源就绪，再等待所有未结算的采样任务；若中途有新任务加入会继续等待。
   */
  async whenIdle(): Promise<void> {
    await this.ready;
    if (this.pending.size) await new Promise<void>(resolve => this.waiters.add(resolve));
  }

  /**
   * 进入交互绘制模式。
   *
   * 会取消当前未完成的绘制或拖动；达到固定点数的模式自动完成，多点模式需手动调用
   * {@link MeasurementTool.finish} 或右键/Enter 完成。
   *
   * @param mode - 测量模式
   * @param options - 覆盖默认贴地行为的选项
   * @throws Error 工具或 Viewer 已销毁、模式未知时抛出
   */
  start(mode: MeasurementMode, options: MeasurementOptions = {}): void {
    const path = this.createPath(mode, [], options);
    this.cancel();
    this.drawing = path;
    this.input.capture(false);
    this.notify({ type: "start" });
  }

  /**
   * 直接用世界坐标创建一项测量，无需启动交互绘制。
   *
   * 贴地或剖面模式会立即触发异步地形采样并返回 `terrain: "pending"` 的结果；
   * 采样完成后通过 `sample` 事件通知。
   *
   * @param mode - 测量模式
   * @param positions - 节点世界坐标
   * @param options - 覆盖默认贴地行为的选项
   * @returns 新创建的测量结果（可能仍在采样中）
   * @throws Error 工具或 Viewer 已销毁、模式未知时抛出
   * @throws RangeError 节点数不足、过多或测量退化时抛出
   */
  add(mode: MeasurementMode, positions: readonly Cartesian3[], options: MeasurementOptions = {}): MeasurementResult {
    return this.commit(this.evaluate(this.createPath(mode, positions, options)), "finish");
  }

  /**
   * 替换指定测量的节点坐标，也可据此对折线、区域和剖面插入或删除节点。
   *
   * @param id - 目标测量 id
   * @param positions - 新的节点世界坐标
   * @returns 更新后的测量结果
   * @throws Error 工具或 Viewer 已销毁时抛出
   * @throws RangeError 测量不存在、节点数非法或几何退化时抛出
   */
  setPositions(id: string, positions: readonly Cartesian3[]): MeasurementResult {
    this.ensureAlive();
    const result = this.records.get(id);
    if (!result) throw new RangeError("Measurement does not exist");
    const updated = this.evaluate({ ...result, positions: copyNodes(result.mode, positions) });
    if (this.dragging?.id === id) this.cancel();
    return this.commit(updated, "edit");
  }

  /**
   * 提交当前绘制中已点击的节点，不包含鼠标悬停的预览点。
   *
   * 节点数不足时保留绘制状态并返回 `undefined`。
   *
   * @returns 完成后的测量结果；没有可提交的绘制时返回 `undefined`
   */
  finish(): MeasurementResult | undefined {
    const path = this.drawing;
    if (!path || path.positions.length < measurementModes[path.mode].min) return;
    const result = this.evaluate(path);
    this.release();
    return this.commit(result, "finish");
  }

  /**
   * 撤销当前绘制路径的最后一个已点击节点，并更新预览。
   */
  undo(): void {
    const path = this.drawing;
    if (!path?.positions.length) return;
    path.positions = path.positions.slice(0, -1);
    this.showPreview(this.evaluate(path));
  }

  /**
   * 取消当前绘制或节点拖动，并恢复被拖动节点的原图形。
   */
  cancel(): void {
    if (!this.drawing && !this.dragging) return;
    const original = this.dragging && this.records.get(this.dragging.id);
    if (this.drawing) this.renderer.remove(this.drawing.id);
    this.release();
    if (original) this.render(original);
    this.notify({ type: "cancel" });
  }

  /**
   * 更新显示单位与精度，仅改变标注显示，不改变原始测量数值。
   *
   * @param units - 需要覆盖的单位或精度字段
   * @throws Error 工具或 Viewer 已销毁时抛出
   * @throws RangeError 单位或精度非法时抛出
   */
  setUnits(units: Partial<MeasurementUnits>): void {
    this.ensureAlive();
    this.units = resolveUnits({ ...this.units, ...units });
    this.refresh();
  }

  /**
   * 更新测量图形与标注样式。
   *
   * @param style - 需要覆盖的样式字段
   * @throws Error 工具或 Viewer 已销毁时抛出
   * @throws RangeError 线宽或节点尺寸非法时抛出
   */
  setStyle(style: Partial<MeasurementStyle>): void {
    this.ensureAlive();
    this.style = resolveStyle({ ...this.style, ...style });
    this.renderer.refreshProfileCursor(this.style);
    this.refresh();
  }

  /**
   * 更新地形采样参数，并重新采样已有的贴地测量。
   *
   * 配置未变化时不执行任何操作；贴地测量重新采样期间会触发 `update` 事件，
   * 采样完成后通过 `sample` 事件同步结果。
   *
   * @param options - 需要覆盖的采样间距、采样上限或地形层级
   * @throws Error 工具或 Viewer 已销毁时抛出
   * @throws RangeError 采样配置非法时抛出
   */
  setSampling(options: Partial<SamplingOptions>): void {
    this.ensureAlive();
    const sampling = samplingOptions({ ...this.sampling, ...options });
    if (
      sampling.sampleSpacing === this.sampling.sampleSpacing &&
      sampling.maxSamples === this.sampling.maxSamples &&
      sampling.terrainLevel === this.sampling.terrainLevel
    ) {
      return;
    }
    this.sampling = sampling;
    this.resampleGround();
    this.notify({ type: "update" });
  }

  /**
   * 更新是否允许拖动已完成测量的节点。
   *
   * 关闭编辑时若正在拖动节点会立即取消拖动并恢复原图形。
   *
   * @param editable - 是否允许拖动编辑
   * @throws Error 工具或 Viewer 已销毁时抛出
   */
  setEditable(editable: boolean): void {
    this.ensureAlive();
    this.editable = editable;
    if (!editable && this.dragging) this.cancel();
  }

  /**
   * 更新后续新测量默认是否贴地，已完成的测量不受影响。
   *
   * @param clampToGround - 新测量是否默认贴地
   * @throws Error 工具或 Viewer 已销毁时抛出
   */
  setDefaultClampToGround(clampToGround: boolean): void {
    this.ensureAlive();
    this.clamp = clampToGround;
  }

  /**
   * 将剖面图当前累计距离对应的采样点显示在地图测量线上。
   *
   * @param result - 当前剖面测量结果；传入 `undefined` 隐藏高亮点
   * @param distance - 剖面累计距离（米）
   * @throws Error 工具或 Viewer 已销毁时抛出
   */
  setProfileCursor(result: MeasurementResult | undefined, distance?: number): void {
    this.ensureAlive();
    this.renderer.setProfileCursor(result, distance, this.style);
    this.viewer.scene.requestRender();
  }

  /**
   * 将全部已完成测量导出为 GeoJSON `FeatureCollection`。
   *
   * @returns 与内部结果相互独立的 GeoJSON 对象
   */
  exportGeoJSON() {
    return toGeoJSON(this.results);
  }

  /**
   * 清除指定测量；省略 id 时清除全部测量并取消未完成的操作。
   *
   * 被清除项正在进行的异步地形采样会被作废，之后不会恢复结果或触发 `sample`。
   *
   * @param id - 可选的测量 id
   */
  clear(id?: string): void {
    if (this.destroyed) return;
    if (id === undefined || this.dragging?.id === id || this.drawing?.id === id) this.cancel();
    if (id === undefined) {
      this.records.clear();
      this.renderer.clear();
    } else {
      this.records.delete(id);
      this.renderer.remove(id);
    }
    this.settle(id);
    this.notify({ type: "clear" });
  }

  /**
   * 销毁测量工具：移除输入监听、作废进行中的采样、清空数据源并释放实体。
   *
   * 幂等；应在销毁 Cesium Viewer 之前调用。
   */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.input.destroy();
    this.cancelScheduledMove();
    this.removeTerrainListener?.();
    this.drawing = this.dragging = this.preview = undefined;
    this.settle();
    this.records.clear();
    this.renderer.clear();
    if (!this.viewer.isDestroyed()) {
      this.viewer.dataSources.remove(this.source, true);
      this.viewer.scene.requestRender();
    }
  }

  /**
   * 校验工具与 Viewer 仍然存活。
   *
   * @throws Error 工具或 Viewer 已销毁时抛出
   */
  private ensureAlive() {
    if (this.destroyed || this.viewer.isDestroyed()) throw new Error("MeasurementTool or Viewer has been destroyed");
  }

  /**
   * 规范化并创建一条路径记录。
   *
   * @param mode - 测量模式
   * @param positions - 原始节点坐标
   * @param options - 贴地选项
   * @returns 新路径对象
   * @throws Error 工具或 Viewer 已销毁时抛出
   * @throws RangeError 模式未知时抛出
   */
  private createPath(mode: MeasurementMode, positions: readonly Cartesian3[], options: MeasurementOptions): Path {
    this.ensureAlive();
    if (!Object.hasOwn(measurementModes, mode)) throw new RangeError("Unknown measurement mode");
    return {
      id: createGuid(),
      mode,
      clampToGround: mode === "profile" || (options.clampToGround ?? this.clamp),
      positions: copyNodes(mode, positions)
    };
  }

  /**
   * 根据路径数据计算当前测量结果；贴地模式仅使用已加载地形做快速预览。
   *
   * @param path - 路径标识、模式、节点与贴地设置
   * @returns 尚未格式化的测量结果
   */
  private evaluate({ id, mode, positions, clampToGround }: Path): MeasurementResult {
    const { scene } = this.viewer;
    const values = clampToGround
      ? previewGround(scene, mode, positions, this.sampling)
      : calculateMeasurement(mode, positions, { ellipsoid: scene.ellipsoid });
    return { id, mode, positions, clampToGround, ...values, text: "", terrain: "none" };
  }

  /**
   * 校验并提交测量结果，触发渲染与事件通知。
   *
   * 贴地结果会立即开始异步地形采样。
   *
   * @param result - 待提交的测量结果
   * @param type - 提交来源事件类型（完成或编辑）
   * @returns 提交后的测量结果
   * @throws RangeError 节点数不足或角度退化时抛出
   */
  private commit(result: MeasurementResult, type: "finish" | "edit") {
    if (
      result.positions.length < measurementModes[result.mode].min ||
      (result.mode === "angle" && result.angle === undefined)
    ) {
      throw new RangeError("Insufficient or degenerate measurement nodes");
    }
    this.records.set(result.id, result);
    if (result.clampToGround) this.sample(result);
    this.render(result);
    this.notify({ type, result });
    return result;
  }

  /**
   * 结束指定采样任务；当没有挂起任务时唤醒所有 `whenIdle` 等待者。
   *
   * @param id - 可选测量 id；省略时清空全部挂起任务
   */
  private settle(id?: string) {
    if (id === undefined) this.pending.clear();
    else this.pending.delete(id);
    if (this.pending.size) return;
    for (const resolve of this.waiters) resolve();
    this.waiters.clear();
  }

  /**
   * 重新采样全部贴地测量。
   *
   * 用于地形源切换或采样配置更新后刷新已有结果。
   */
  private resampleGround() {
    for (const result of this.records.values()) {
      if (result.clampToGround) this.sample(result);
    }
  }

  /**
   * 异步采样地形并回写结果，使用令牌防止过期请求覆盖新数据。
   *
   * @param result - 需要重新采样地形的测量结果（原地更新）
   */
  private async sample(result: MeasurementResult) {
    const { id } = result;
    result.terrain = "pending";
    const job = Symbol();
    this.pending.set(id, job);
    const sampled = await sampleMeasurement(this.viewer.scene, result, this.sampling).catch(() => ({
      terrain: "fallback"
    }));
    // 重新编辑、切换地形、删除或销毁后，旧请求不得覆盖新数据。
    if (this.pending.get(id) !== job) return;
    this.settle(id);
    if (this.viewer.isDestroyed()) return;
    Object.assign(result, sampled);
    if (this.dragging?.id !== id) this.render(result);
    this.notify({ type: "sample", result });
  }

  /**
   * 生成标注文本并渲染单条测量。
   *
   * @param result - 测量结果
   * @param dynamic - 是否作为动态预览渲染
   */
  private render(result: MeasurementResult, dynamic = false) {
    result.text = formatMeasurement(result.mode, result, this.units);
    this.renderer.render(result, this.style, this.units, dynamic);
  }

  /**
   * 重新渲染全部已完成结果与当前预览，并发送 `update` 事件。
   */
  private refresh() {
    for (const result of this.records.values()) {
      if (result.id !== this.preview?.id) this.render(result);
    }
    if (this.preview) this.render(this.preview, true);
    this.notify({ type: "update" });
  }

  /**
   * 更新并渲染当前动态预览，同时发送 `preview` 事件。
   *
   * @param result - 预览测量结果
   */
  private showPreview(result: MeasurementResult) {
    this.preview = result;
    this.render(result, true);
    this.notify({ type: "preview", result });
  }

  /**
   * 请求场景重绘并派发测量事件。
   *
   * @param event - 事件对象
   */
  private notify(event: MeasurementEvent) {
    this.viewer.scene.requestRender();
    this.changed.raiseEvent(event);
  }

  /**
   * 结束绘制/拖动状态并释放输入捕获。
   */
  private release() {
    this.drawing = this.dragging = this.preview = undefined;
    this.cancelScheduledMove();
    this.input.release();
  }

  /**
   * 合并同一帧内的多个鼠标移动事件，避免拖动时重复进行拾取和几何计算。
   *
   * Cesium 的事件坐标对象可能在后续事件中被复用，因此需要复制一份再延迟处理。
   *
   * @param position - 最新的鼠标屏幕坐标
   */
  private scheduleMove(position: Cartesian2) {
    if (this.destroyed || (!this.drawing && !this.dragging)) return;
    this.pendingMove = Cartesian2.clone(position, this.pendingMove ?? new Cartesian2());
    if (this.moveFrame !== undefined) return;
    const frameWindow = this.frameWindow;
    if (!frameWindow || typeof frameWindow.requestAnimationFrame !== "function") {
      this.flushScheduledMove();
      return;
    }
    this.moveFrame = frameWindow.requestAnimationFrame(() => {
      this.moveFrame = undefined;
      this.flushScheduledMove();
    });
  }

  /**
   * 立即处理待处理的鼠标移动。
   *
   * 若已有排队的动画帧会先取消，确保移动事件按顺序应用且不会重复执行。
   */
  private flushScheduledMove() {
    this.cancelMoveFrame();
    const position = this.pendingMove;
    this.pendingMove = undefined;
    if (position) this.onPointer(position, false);
  }

  /** 取消尚未处理的移动事件与动画帧。 */
  private cancelScheduledMove() {
    this.cancelMoveFrame();
    this.pendingMove = undefined;
  }

  /** 取消已排队但尚未执行的移动动画帧。 */
  private cancelMoveFrame() {
    if (this.moveFrame === undefined) return;
    this.frameWindow?.cancelAnimationFrame(this.moveFrame);
    this.moveFrame = undefined;
  }

  /**
   * 尝试从拾取的节点开始拖动。
   *
   * @param position - 鼠标按下的屏幕位置
   */
  private beginDrag(position: Cartesian2) {
    if (!this.editable || this.drawing || this.dragging || !this.records.size || !this.style.showPoints) return;
    const node = this.renderer.getNode(this.viewer.scene.pick(position)?.id);
    if (!node) return;
    this.dragging = node;
    this.input.capture(true);
    this.render(this.records.get(node.id)!, true);
    this.viewer.scene.requestRender();
  }

  /**
   * 结束拖动并提交预览结果；没有有效预览时取消本次拖动。
   */
  private endDrag() {
    if (!this.dragging) return;
    // LEFT_UP 可能紧跟在最后一个 MOUSE_MOVE 后面，先应用该位置再提交。
    this.flushScheduledMove();
    if (!this.preview) return this.cancel();
    const result = this.preview;
    this.release();
    this.commit(result, "edit");
  }

  /**
   * 处理鼠标移动或左键点击，更新当前绘制/拖动路径的预览。
   *
   * 自动忽略与已有节点重合的点；区域模式下点击起点会闭合完成；
   * 达到固定点数上限时自动提交。无法构造有效测地线时保留上一个有效预览。
   *
   * @param position - 屏幕坐标
   * @param click - 是否为左键点击（`false` 表示移动预览）
   */
  private onPointer(position: Cartesian2, click: boolean) {
    const drag = this.dragging;
    const path = this.drawing ?? (drag && this.records.get(drag.id));
    if (!path) return;
    const world = pickWorld(this.viewer, this.renderer, position, path.clampToGround);
    const positions = path.positions.slice();
    if (drag) {
      if (!world) return;
      if (positions.some((p, i) => i !== drag.index && Cartesian3.distance(p, world) <= 1e-4)) return;
      positions[drag.index] = world;
    } else {
      if (world && path.mode === "area" && positions.length && Cartesian3.distance(positions[0]!, world) <= 1e-4) {
        if (click) this.finish();
        return;
      }
      const last = positions.at(-1);
      if (world && (!last || Cartesian3.distance(last, world) > 1e-4)) positions.push(world);
      else if (click) return;
    }

    let result: MeasurementResult;
    try {
      result = this.evaluate({ ...path, positions });
    } catch (error) {
      // 无法构造测地线时保留最近的有效预览，允许用户重新落点。
      if (error instanceof RangeError) return;
      throw error;
    }
    if (path.mode === "angle" && positions.length === 3 && result.angle === undefined) return;
    if (click && this.drawing) {
      this.drawing.positions = result.positions;
      if (positions.length === measurementModes[path.mode].max) {
        this.release();
        this.commit(result, "finish");
        return;
      }
    }
    this.showPreview(result);
  }
}
