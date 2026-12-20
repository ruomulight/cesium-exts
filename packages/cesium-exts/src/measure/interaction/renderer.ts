import {
  ArcType,
  CallbackProperty,
  Cartesian2,
  Cartesian3,
  Cartographic,
  ClassificationType,
  type Color,
  ConstantPositionProperty,
  ConstantProperty,
  type Ellipsoid,
  Entity,
  type EntityCollection,
  HeightReference,
  LabelGraphics,
  PointGraphics,
  PolygonGraphics,
  PolygonHierarchy,
  PolylineDashMaterialProperty,
  PolylineGraphics,
  VerticalOrigin
} from "cesium";

import type { MeasurementResult, MeasurementStyle, MeasurementUnits } from "../types";

import { formatLength } from "../core/format";
import { profilePosition } from "../core/geometry";

/** 单项测量中可复用的实体部件。 */
interface Part {
  /** 对应的 Cesium 实体。 */
  entity: Entity;
  /** 动态预览时由 `CallbackProperty` 读取的最新几何数据。 */
  geometry?: Cartesian3[] | PolygonHierarchy;
  /** 几何属性是否为可复用的 `CallbackProperty`（包括动态提交后保留的回调）。 */
  dynamicGeometry?: boolean;
}

/** 剖面图悬停高亮点的实体与最近一次绘制参数。 */
interface ProfileCursor {
  /** 地图上的高亮实体。 */
  entity: Entity;
  /** 高亮点所属的剖面测量结果。 */
  result: MeasurementResult;
  /** 高亮点对应的剖面累计距离（米）。 */
  distance: number;
  /** 上次绘制使用的样式引用，样式变化时需要重建 `PointGraphics`。 */
  style: MeasurementStyle;
  /** 上次绘制是否贴地。 */
  ground: boolean;
}

/** 局部切平面上的顶点：平面坐标加椭球高。 */
interface PlanePoint {
  x: number;
  y: number;
  height: number;
}

/** 多边形在首点局部切平面上的投影结果。 */
interface TangentProjection {
  /** 投影原点（多边形首点）的制图坐标。 */
  origin: Cartographic;
  /** 参考椭球最大半径（米）。 */
  radius: number;
  /** 投影原点纬度的余弦值，已做下限保护避免除零。 */
  cosLatitude: number;
  /** 投影后的平面顶点。 */
  points: PlanePoint[];
}

/** 同一个测量结果下的全部实体分组及上次渲染状态。 */
interface Group {
  /** 按部件键索引的实体集合。 */
  parts: Map<string, Part>;
  /** 上次渲染是否为动态预览。 */
  dynamic: boolean;
  /** 上次渲染使用的样式，用于判断是否需要重建图形属性。 */
  style: MeasurementStyle;
  /** 上次渲染是否贴地。 */
  ground: boolean;
}

/** 绘制辅助线或路径的选项。 */
interface LineOptions {
  /** 是否贴地绘制。 */
  clamp?: boolean;
  /** 是否强制使用测地线弧段。 */
  geodesic?: boolean;
  /** 是否使用虚线材质。 */
  dashed?: boolean;
}

/**
 * 在三点所在平面内生成夹角圆弧顶点。
 *
 * 圆弧半径为两条邻边较短者的 20%；边长为零、边重合或三点共线时返回空数组。
 *
 * @param a - 第一条边端点
 * @param vertex - 角的顶点
 * @param b - 第二条边端点
 * @returns 25 个圆弧顶点；无法确定弧平面时返回空数组
 */
function angleArc(a: Cartesian3, vertex: Cartesian3, b: Cartesian3): Cartesian3[] {
  const x = Cartesian3.subtract(a, vertex, new Cartesian3());
  const y = Cartesian3.subtract(b, vertex, new Cartesian3());
  const radius = 0.2 * Math.min(Cartesian3.magnitude(x), Cartesian3.magnitude(y));
  if (radius < 1e-6) return [];
  Cartesian3.normalize(x, x);
  const normal = Cartesian3.cross(x, y, new Cartesian3());
  if (Cartesian3.magnitude(normal) < 1e-6) return [];
  const angle = Cartesian3.angleBetween(x, y);
  Cartesian3.cross(normal, x, y);
  Cartesian3.normalize(y, y);
  const scratch = new Cartesian3();
  return Array.from({ length: 25 }, (_, i) => {
    const t = (angle * i) / 24;
    const point = Cartesian3.multiplyByScalar(x, radius * Math.cos(t), new Cartesian3());
    Cartesian3.multiplyByScalar(y, radius * Math.sin(t), scratch);
    Cartesian3.add(point, scratch, point);
    return Cartesian3.add(vertex, point, point);
  });
}

/**
 * 将多边形顶点投影到首点处的局部切平面。
 *
 * 经度差通过 atan2 归一化到 `[-π, π]`，避免跨越 ±180° 经线时坐标跳变。
 *
 * @param positions - 多边形顶点世界坐标
 * @param ellipsoid - 参考椭球
 * @returns 投影结果；首点或任一顶点无法转换为制图坐标时返回 `undefined`
 */
function projectToTangentPlane(positions: readonly Cartesian3[], ellipsoid: Ellipsoid): TangentProjection | undefined {
  const origin = ellipsoid.cartesianToCartographic(positions[0]!);
  if (!origin) return;
  const radius = ellipsoid.maximumRadius;
  const cosLatitude = Math.max(1e-6, Math.cos(origin.latitude));
  const points: PlanePoint[] = [];
  for (const position of positions) {
    const coordinate = ellipsoid.cartesianToCartographic(position);
    if (!coordinate) return;
    const deltaLongitude = Math.atan2(
      Math.sin(coordinate.longitude - origin.longitude),
      Math.cos(coordinate.longitude - origin.longitude)
    );
    points.push({
      x: deltaLongitude * radius * cosLatitude,
      y: (coordinate.latitude - origin.latitude) * radius,
      height: coordinate.height
    });
  }
  return { origin, radius, cosLatitude, points };
}

/**
 * 计算平面点集的平均坐标。
 *
 * @param points - 平面点集
 * @returns 平均 `x`、`y` 坐标
 */
function averagePoint(points: readonly PlanePoint[]): { x: number; y: number } {
  let x = 0;
  let y = 0;
  for (const point of points) x += point.x;
  for (const point of points) y += point.y;
  return { x: x / points.length, y: y / points.length };
}

/**
 * 计算简单多边形在平面上的面积质心；面积退化时退回顶点平均值。
 *
 * @param points - 多边形顶点（按顺序闭合）
 * @returns 质心平面坐标
 */
function polygonCentroid(points: readonly PlanePoint[]): { x: number; y: number } {
  let twiceArea = 0;
  let weightedX = 0;
  let weightedY = 0;
  for (let i = 0; i < points.length; i++) {
    const current = points[i]!;
    const next = points[(i + 1) % points.length]!;
    const cross = current.x * next.y - next.x * current.y;
    twiceArea += cross;
    weightedX += (current.x + next.x) * cross;
    weightedY += (current.y + next.y) * cross;
  }
  if (Math.abs(twiceArea) <= 1e-6) return averagePoint(points);
  return { x: weightedX / (3 * twiceArea), y: weightedY / (3 * twiceArea) };
}

/**
 * 使用射线法判断平面点是否位于多边形内部。
 *
 * @param points - 多边形顶点（按顺序闭合）
 * @param point - 待判断的平面坐标
 * @returns 位于多边形内部时返回 `true`
 */
function containsPoint(points: readonly PlanePoint[], point: { x: number; y: number }): boolean {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[i]!;
    const b = points[j]!;
    if (a.y > point.y !== b.y > point.y && point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * 计算面积标注的面内代表点。
 *
 * 先在首点附近的局部切平面计算多边形质心。凹多边形的质心可能落在面外，
 * 此时从三角剖分的三角形重心候选中选择一个仍位于多边形内部的点，
 * 所有候选均无效时退回顶点平均值。
 *
 * @param positions - 多边形顶点世界坐标
 * @param ellipsoid - 参考椭球
 * @returns 位于或尽量接近多边形内部的标注世界坐标
 */
function areaLabelAnchor(positions: readonly Cartesian3[], ellipsoid: Ellipsoid): Cartesian3 | undefined {
  const last = positions.at(-1);
  if (!last) return;
  if (positions.length < 3) return last;

  const projection = projectToTangentPlane(positions, ellipsoid);
  if (!projection) return last;
  const { origin, radius, cosLatitude, points } = projection;

  // 质心优先；对凹多边形，三角扇的三角形重心是简单且稳定的面内候选点。
  const candidates = [polygonCentroid(points)];
  for (let i = 1; i < points.length - 1; i++) {
    const a = points[0]!;
    const b = points[i]!;
    const c = points[i + 1]!;
    candidates.push({ x: (a.x + b.x + c.x) / 3, y: (a.y + b.y + c.y) / 3 });
  }
  const anchor = candidates.find(candidate => containsPoint(points, candidate)) ?? averagePoint(points);
  const height = points.reduce((sum, point) => sum + point.height, 0) / points.length;
  return ellipsoid.cartographicToCartesian(
    new Cartographic(origin.longitude + anchor.x / (radius * cosLatitude), origin.latitude + anchor.y / radius, height)
  );
}

/**
 * 测量结果渲染器。
 *
 * 复用节点、线段和标注实体：绘制或拖动时只更新回调引用的数据（动态预览），
 * 提交后复用或重建为静态几何，避免每帧增删 Cesium 实体。
 */
export class MeasurementRenderer {
  /** 按测量 id 分组的实体与渲染状态。 */
  private readonly groups = new Map<string, Group>();
  /** 记录可拖动节点的实体映射。 */
  private readonly nodes = new WeakMap<Entity, { id: string; index: number }>();
  /** 标记当前处于动态预览状态的实体。 */
  private readonly previews = new WeakSet<Entity>();
  /** 剖面图悬停位置对应的地图高亮状态。 */
  private profileCursor: ProfileCursor | undefined;

  /**
   * @param entities - 承载测量图形的实体集合
   * @param ellipsoid - 用于构造辅助点与贴地约束的参考椭球
   */
  constructor(
    private readonly entities: EntityCollection,
    private readonly ellipsoid: Ellipsoid
  ) {}

  /**
   * 判断拾取对象是否属于本渲染器管理的实体集合。
   *
   * @param entity - 拾取到的对象
   * @returns 属于本渲染器时返回 `true`
   */
  owns(entity: unknown): entity is Entity {
    return entity instanceof Entity && this.entities.contains(entity);
  }

  /**
   * 判断实体是否为正在更新的动态预览。
   *
   * @param entity - 待判断对象
   * @returns 属于本渲染器且处于动态预览状态时返回 `true`
   */
  isDynamic(entity: unknown): boolean {
    return this.owns(entity) && this.previews.has(entity);
  }

  /**
   * 更新剖面图当前采样点在地图上的高亮位置。
   *
   * 复用同一个点实体，仅在样式或贴地状态变化时重建 `PointGraphics`。
   *
   * @param result - 包含剖面采样结果的测量
   * @param distance - 剖面累计距离（米）；省略时隐藏高亮点
   * @param style - 当前测量样式
   */
  setProfileCursor(result: MeasurementResult | undefined, distance: number | undefined, style: MeasurementStyle): void {
    if (!result || distance === undefined || !result.profile) {
      this.clearProfileCursor();
      return;
    }
    const position = profilePosition(result.profile, distance, this.ellipsoid);
    if (!position) {
      this.clearProfileCursor();
      return;
    }
    const current = this.profileCursor;
    const entity = current?.entity ?? this.entities.add(new Entity());
    if (entity.position instanceof ConstantPositionProperty) entity.position.setValue(position);
    else entity.position = new ConstantPositionProperty(position);

    const ground = result.clampToGround;
    if (!current || current.style !== style || current.ground !== ground || !entity.point) {
      entity.point = new PointGraphics({
        color: style.lineColor,
        pixelSize: Math.max(style.pointSize + 4, 14),
        outlineColor: style.labelColor,
        outlineWidth: 2,
        heightReference: ground ? HeightReference.CLAMP_TO_TERRAIN : HeightReference.NONE,
        disableDepthTestDistance: Number.POSITIVE_INFINITY
      });
    }
    this.profileCursor = { entity, result, distance, style, ground };
  }

  /** 隐藏剖面图对应的地图高亮点并释放实体。 */
  clearProfileCursor(): void {
    if (!this.profileCursor) return;
    this.entities.remove(this.profileCursor.entity);
    this.profileCursor = undefined;
  }

  /** 更新剖面高亮点的样式与位置，复用已有实体。 */
  refreshProfileCursor(style: MeasurementStyle): void {
    const cursor = this.profileCursor;
    if (cursor) this.setProfileCursor(cursor.result, cursor.distance, style);
  }

  /**
   * 获取可拖动节点对应的测量 id 与节点索引。
   *
   * @param entity - 拾取到的节点实体
   * @returns 节点信息；非本渲染器节点或不可拖动时返回 `undefined`
   */
  getNode(entity: unknown) {
    return this.owns(entity) ? this.nodes.get(entity) : undefined;
  }

  /**
   * 渲染或更新一条测量结果的图形与标注。
   *
   * 根据模式生成节点、路径/区域/夹角弧，以及高差或三角测量辅助线；
   * 动态模式使用 `CallbackProperty` 与半透明材质，避免遮挡深度拾取。
   *
   * @param result - 测量结果（含文本标注与分段长度）
   * @param style - 图形样式
   * @param units - 显示单位，用于分段长度标注
   * @param dynamic - 是否为绘制/拖动中的动态预览，默认 `false`
   */
  render(result: MeasurementResult, style: MeasurementStyle, units: MeasurementUnits, dynamic = false): void {
    const { id, positions, mode, text, segments } = result;
    const ground = result.clampToGround || mode === "profile";
    const heightReference = ground ? HeightReference.CLAMP_TO_TERRAIN : HeightReference.NONE;
    const previous = this.groups.get(id);
    // 动态预览与静态结果之间只切换数据状态，避免替换整套 Graphics 导致结束时出现空帧。
    // 动态实体使用的 CallbackProperty 可以继续承载最终几何，下一次编辑或样式变化时再重建。
    const enteringDynamic = dynamic && !previous?.dynamic;
    const restyle = previous?.style !== style || previous.ground !== ground || enteringDynamic;
    const parts = new Map<string, Part>();
    // 预览节点和标注进入透明渲染阶段，避免覆盖 pickPosition 依赖的模型深度。
    const color = (value: Color) => (dynamic && value.alpha > 0.99 ? value.withAlpha(0.99) : value);

    /**
     * 复用或新建部件实体，并按需更新位置与动态标记。
     *
     * @param key - 部件唯一键
     * @param position - 可选节点世界坐标
     * @returns 复用或新建的部件
     */
    const use = (key: string, position?: Cartesian3) => {
      const part = previous?.parts.get(key) ?? { entity: this.entities.add(new Entity()) };
      parts.set(key, part);
      const { entity } = part;
      if (dynamic) this.previews.add(entity);
      else this.previews.delete(entity);
      if (position) {
        if (entity.position instanceof ConstantPositionProperty) entity.position.setValue(position);
        else entity.position = new ConstantPositionProperty(position);
      }
      return part;
    };

    /**
     * 创建或更新文字标注；样式与状态未变化时仅更新文本值。
     *
     * @param key - 标注部件键
     * @param position - 标注锚点
     * @param value - 标注文本
     * @param segment - 是否为分段长度标注（使用反向偏移与更小字号）
     */
    const label = (key: string, position: Cartesian3, value: string, segment = false) => {
      const { entity } = use(key, position);
      if (!restyle && entity.label?.text instanceof ConstantProperty) {
        entity.label.text.setValue(value);
        return;
      }
      // 分段标注和总计位于线的两侧，避免最后一段较短时遮挡结果。
      const { pixelOffset } = style;
      const offset = segment ? new Cartesian2(pixelOffset.x, -pixelOffset.y) : pixelOffset;
      entity.label = new LabelGraphics({
        text: value,
        font: style.font,
        scale: segment ? 0.88 : 1,
        fillColor: color(style.labelColor),
        showBackground: true,
        backgroundColor: color(style.labelBackground),
        pixelOffset: offset,
        verticalOrigin: offset.y > 0 ? VerticalOrigin.TOP : VerticalOrigin.BOTTOM,
        heightReference,
        disableDepthTestDistance: Number.POSITIVE_INFINITY
      });
    };

    /**
     * 为几何部件选择或创建属性包装。
     *
     * 动态预览使用 `CallbackProperty`；从动态预览提交为静态结果时保留已有回调，
     * 避免替换图形属性造成闪烁。静态结果进入动态编辑或样式变化时再重建属性。
     *
     * @param key - 几何部件键
     * @param value - 最新几何数据
     * @returns 需要更新 graphics 时的实体与属性；复用已有属性时返回 `undefined`
     */
    const geometry = (key: string, value: Cartesian3[] | PolygonHierarchy) => {
      const part = use(key);
      // 从动态预览提交为静态结果时保留 CallbackProperty，避免 Cesium 在替换属性的帧中闪烁。
      // 静态结果进入动态编辑时仍需新建 CallbackProperty，不能复用 ConstantProperty。
      const reuse = !restyle && part.geometry && (dynamic || part.dynamicGeometry);
      part.geometry = value;
      if (reuse) return;
      const property = dynamic ? new CallbackProperty(() => part.geometry, false) : new ConstantProperty(value);
      part.dynamicGeometry = dynamic;
      return { entity: part.entity, property };
    };

    /**
     * 创建或更新折线/区域边界线，跳过退化路径与近对跖双点路径。
     *
     * @param key - 线条部件键
     * @param path - 路径顶点
     * @param options - 贴地、测地线及虚线选项
     */
    const line = (key: string, path: Cartesian3[], { clamp = false, geodesic, dashed }: LineOptions = {}) => {
      if (path.length < 2 || (path.length === 2 && Cartesian3.distance(path[0]!, path[1]!) < 1e-6)) return;
      const curved = clamp || geodesic;
      // 高差辅助线和未闭合区域的预览可能尚未计算测地线。避免 Cesium 在近对跖点反解不收敛。
      if (curved && path.length === 2 && Cartesian3.angleBetween(path[0]!, path[1]!) > Math.PI - 0.013) return;
      const slot = geometry(key, path);
      if (!slot) return;
      const lineColor = color(style.lineColor);
      slot.entity.polyline = new PolylineGraphics({
        positions: slot.property,
        arcType: curved ? ArcType.GEODESIC : ArcType.NONE,
        clampToGround: clamp,
        classificationType: ClassificationType.TERRAIN,
        width: style.lineWidth,
        material: dashed ? new PolylineDashMaterialProperty({ color: lineColor }) : lineColor,
        depthFailMaterial: lineColor.withAlpha(lineColor.alpha * 0.45)
      });
    };

    this.entities.suspendEvents();
    try {
      if (style.showPoints) {
        positions.forEach((position, index) => {
          const { entity } = use(`point-${index}`, position);
          if (!restyle && entity.point) return;
          this.nodes.set(entity, { id, index });
          entity.point = new PointGraphics({
            color: color(style.pointColor),
            pixelSize: style.pointSize,
            outlineColor: color(style.lineColor),
            outlineWidth: 2,
            heightReference,
            disableDepthTestDistance: Number.POSITIVE_INFINITY
          });
        });
      }

      const [a, b, c] = positions;
      if (a && b) {
        if (mode === "height" || mode === "triangle" || (mode === "horizontal" && !ground)) {
          // 将低点投影到高点的等高面。贴地只影响取点，不能将空间辅助线压到地形上。
          const ascending = result.coordinates[0]!.height <= result.coordinates[1]!.height;
          const low = result.coordinates[ascending ? 0 : 1]!;
          const high = result.coordinates[ascending ? 1 : 0]!;
          const corner = Cartesian3.fromDegrees(low.longitude, low.latitude, high.height, this.ellipsoid);
          line("vertical", [ascending ? a : b, corner], { dashed: mode !== "height" });
          line("horizontal", [corner, ascending ? b : a], { geodesic: true, dashed: mode !== "horizontal" });
          if (mode === "triangle") line("slope", [a, b]);
        } else if (mode === "angle") {
          line("arms", positions);
          if (c) line("arc", angleArc(a, b, c));
        } else {
          const closed = mode === "area" && c !== undefined;
          line("path", closed ? [...positions, a] : positions, { clamp: ground });
          if (closed) {
            const fill = geometry("fill", new PolygonHierarchy(positions));
            if (fill) {
              fill.entity.polygon = new PolygonGraphics({
                hierarchy: fill.property,
                material: color(style.fillColor),
                perPositionHeight: !ground,
                classificationType: ClassificationType.TERRAIN
              });
            }
          }
        }
      }

      const anchor =
        mode === "angle"
          ? b
          : mode === "area"
            ? areaLabelAnchor(positions, this.ellipsoid)
            : positions[positions.length - 1];
      if (anchor && text) label("total", anchor, text);
      if (style.showSegments && segments && segments.length > 1) {
        segments.forEach((length, i) => {
          const midpoint = Cartesian3.midpoint(positions[i]!, positions[(i + 1) % positions.length]!, new Cartesian3());
          label(`segment-${i}`, midpoint, formatLength(length, units), true);
        });
      }
      previous?.parts.forEach(({ entity }, key) => {
        if (!parts.has(key)) this.entities.remove(entity);
      });
      this.groups.set(id, { parts, dynamic, style, ground });
    } finally {
      this.entities.resumeEvents();
    }
    // 编辑或地形采样更新后，同步当前已显示的剖面高亮点位置。
    if (this.profileCursor?.result.id === id) {
      this.setProfileCursor(result, this.profileCursor.distance, style);
    }
  }

  /**
   * 移除指定测量的全部实体与分组记录。
   *
   * 若被移除的测量正在显示剖面高亮点，会一并清除该高亮点。
   *
   * @param id - 测量结果 id
   */
  remove(id: string): void {
    if (this.profileCursor?.result.id === id) this.clearProfileCursor();
    this.groups.get(id)?.parts.forEach(({ entity }) => this.entities.remove(entity));
    this.groups.delete(id);
  }

  /**
   * 清空本渲染器创建的全部实体与分组记录。
   */
  clear(): void {
    this.clearProfileCursor();
    this.groups.clear();
    this.entities.removeAll();
  }
}
