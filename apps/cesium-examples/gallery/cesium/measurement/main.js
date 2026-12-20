import * as Cesium from "cesium";
import { MeasurementTool } from "cesium-exts";
import { Pane } from "tweakpane";

// 示例使用离线生成的模拟山地，实际项目可直接传入已有的 Viewer。
// 贴地线使用 Cesium 自带的分区高程范围，选取范围能覆盖模拟山地的区域。
const longitude = 116.2;
const mountains = createMountains();
const viewer = new Cesium.Viewer("cesiumContainer", {
  terrainProvider: mountains,
  baseLayer: false,
  animation: false,
  timeline: false,
  baseLayerPicker: false,
  geocoder: false,
  homeButton: false,
  sceneModePicker: false,
  navigationHelpButton: false,
  fullscreenButton: false,
  infoBox: false,
  selectionIndicator: false
});
viewer.scene.globe.material = createContours();
viewer.camera.lookAt(
  Cesium.Cartesian3.fromDegrees(longitude + 0.011, 0, 400),
  new Cesium.HeadingPitchRange(0, -0.92, 10000)
);
viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);

const get = id => document.getElementById("measure-" + id);
const params = {
  surface: "mountain",
  clamp: true,
  editable: true,
  color: "#ffbe55",
  fillColor: "#ffbe5540",
  pointColor: "#ffffff",
  pointSize: 10,
  lineWidth: 3,
  labelColor: "#ffffff",
  labelBackground: "#08111ddd",
  font: "14px sans-serif",
  offsetX: 0,
  offsetY: -20,
  showPoints: true,
  showSegments: true,
  units: "m",
  area: "m²",
  angle: "deg",
  precision: 2,
  coordinatePrecision: 6,
  sampleSpacing: 30,
  maxSamples: 512,
  terrainLevel: 13,
  count: 0
};
const tool = new MeasurementTool(viewer, {
  style: getStyle(),
  units: getUnits(),
  clampToGround: params.clamp,
  editable: params.editable,
  sampleSpacing: params.sampleSpacing,
  maxSamples: params.maxSamples,
  terrainLevel: params.terrainLevel
});
const pane = new Pane({ title: "空间测量", container: get("controls") });

// 地形与采样：切换地形源、设置默认贴地行为以及运行时重采样参数。
const terrainFolder = pane.addFolder({ title: "地形与采样" });
// 保留绑定控件引用，绘制期间禁用贴地开关，避免切换后当前测量状态不一致。
const clamp = terrainFolder.addBinding(params, "clamp", { label: "贴地" });
clamp.on("change", ({ value }) => tool.setDefaultClampToGround(value));
terrainFolder
  .addBinding(params, "surface", { label: "地形", options: { 模拟山地: "mountain", 椭球: "flat" } })
  .on("change", ({ value }) => {
    tool.cancel();
    viewer.terrainProvider = value === "mountain" ? mountains : new Cesium.EllipsoidTerrainProvider();
  });
/** 绑定采样参数控件，修改后由工具校验并重新采样已有贴地测量。 */
const bindSampling = (key, options) => {
  terrainFolder.addBinding(params, key, options).on("change", ({ value }) => tool.setSampling({ [key]: value }));
};
bindSampling("sampleSpacing", { label: "采样间距", min: 0.1, max: 1000, step: 0.1 });
bindSampling("maxSamples", { label: "采样上限", min: 2, max: 4096, step: 1 });
bindSampling("terrainLevel", { label: "地形层级", min: 0, max: 30, step: 1 });

// 单位与精度：只影响读数和标注格式，不改变原始测量数值。
const unitsFolder = pane.addFolder({ title: "单位与精度" });
/** 绑定单位或精度控件；面板字段名与 MeasurementUnits 字段名不完全一致时通过 unitKey 映射。 */
const bindUnits = (key, unitKey, options) => {
  unitsFolder.addBinding(params, key, options).on("change", ({ value }) => tool.setUnits({ [unitKey]: value }));
};
bindUnits("units", "length", {
  label: "显示单位",
  options: { 米: "m", 千米: "km", 英尺: "ft", 英里: "mi" }
});
bindUnits("area", "area", {
  label: "面积单位",
  options: { 平方米: "m²", 平方千米: "km²", 公顷: "ha", 平方英尺: "ft²", 英亩: "acre" }
});
bindUnits("angle", "angle", { label: "角度单位", options: { 度: "deg", 弧度: "rad" } });
bindUnits("precision", "precision", { label: "小数位数", min: 0, max: 12, step: 1 });
bindUnits("coordinatePrecision", "coordinatePrecision", { label: "坐标小数位", min: 0, max: 12, step: 1 });

// 图形样式：任一字段变化后根据面板当前状态生成完整样式并刷新已有测量。
const styleFolder = pane.addFolder({ title: "图形样式" });
/** 绑定样式字段，修改后同步完整样式配置。 */
const bindStyle = (key, options) => {
  styleFolder.addBinding(params, key, options).on("change", () => tool.setStyle(getStyle()));
};
bindStyle("color", { label: "线条颜色" });
bindStyle("fillColor", { label: "填充颜色" });
bindStyle("lineWidth", { label: "线宽", min: 0.5, max: 20, step: 0.5 });
bindStyle("pointColor", { label: "节点颜色" });
bindStyle("pointSize", { label: "节点大小", min: 1, max: 40, step: 1 });
bindStyle("labelColor", { label: "文字颜色" });
bindStyle("labelBackground", { label: "标注背景" });
bindStyle("font", { label: "字体" });
bindStyle("offsetX", { label: "标注横偏移", min: -200, max: 200, step: 1 });
bindStyle("offsetY", { label: "标注纵偏移", min: -200, max: 200, step: 1 });
bindStyle("showPoints", { label: "显示节点" });
bindStyle("showSegments", { label: "显示分段" });
styleFolder.addBinding(params, "editable", { label: "允许编辑" }).on("change", ({ value }) => tool.setEditable(value));

const modes = {
  distance: "距离",
  horizontal: "水平距离",
  height: "垂直高差",
  polyline: "多点距离",
  area: "面积",
  profile: "地形剖面",
  angle: "夹角",
  triangle: "三角测量",
  coordinate: "坐标"
};
const buttons = Object.entries(modes).map(([mode, title]) => {
  const button = pane.addButton({ title }).on("click", () => tool.start(mode, { clampToGround: params.clamp }));
  button.element.classList.add("measure-mode");
  return { mode, element: button.element.querySelector("button") };
});
const undo = addAction("撤销点", () => tool.undo());
const finish = addAction("完成", () => tool.finish());
const cancel = addAction("取消", () => tool.cancel());
const count = pane.addBinding(params, "count", {
  label: "已完成",
  readonly: true,
  interval: 0,
  format: n => n + " 项"
});

// 将多行读数和可悬停的剖面图放入 Pane，跟随面板一起折叠。
const readout = get("readout");
pane.addBlade({ view: "separator" }).element.append(readout);
readout.hidden = false;
const clear = addAction("全部清除", () => tool.clear());
const exportButton = addAction("导出 GeoJSON", () => {
  const data = new Blob([JSON.stringify(tool.exportGeoJSON())], { type: "application/geo+json" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(data);
  link.download = "measurements.geojson";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
});

function addAction(title, action) {
  const button = pane.addButton({ title }).on("click", action);
  button.element.classList.add("measure-action");
  return button;
}

/**
 * 根据面板当前配置生成完整测量样式。
 * @returns {object} 颜色、线宽、节点、标注与显示开关等样式字段
 */
function getStyle() {
  return {
    lineColor: Cesium.Color.fromCssColorString(params.color),
    fillColor: Cesium.Color.fromCssColorString(params.fillColor),
    pointColor: Cesium.Color.fromCssColorString(params.pointColor),
    pointSize: params.pointSize,
    lineWidth: params.lineWidth,
    labelColor: Cesium.Color.fromCssColorString(params.labelColor),
    labelBackground: Cesium.Color.fromCssColorString(params.labelBackground),
    font: params.font,
    pixelOffset: new Cesium.Cartesian2(params.offsetX, params.offsetY),
    showPoints: params.showPoints,
    showSegments: params.showSegments
  };
}

/**
 * 根据面板配置生成测量单位与精度设置。
 * @returns {object} 长度、面积、角度单位及小数位数
 */
function getUnits() {
  return {
    length: params.units,
    area: params.area,
    angle: params.angle,
    precision: params.precision,
    coordinatePrecision: params.coordinatePrecision
  };
}

let selectedId;
let preview;
// 监听测量事件：同步模式按钮、提示文本、结果读数与剖面图。
const unsubscribe = tool.changed.addEventListener(({ type, result }) => {
  if (type === "preview") {
    preview = result;
    showReading(result);
    return;
  }
  const mode = tool.activeMode;
  const multi = ["area", "polyline", "profile"].includes(mode);
  const results = tool.results;
  for (const button of buttons) button.element.setAttribute("aria-pressed", String(button.mode === mode));
  undo.hidden = cancel.hidden = !mode;
  finish.hidden = !multi;
  clamp.disabled = !!mode;
  clear.disabled = !results.length && !mode;
  exportButton.disabled = !results.length || results.some(item => item.terrain === "pending");
  params.count = results.length;
  count.refresh();
  get("hint").textContent = mode
    ? multi
      ? `${mode === "profile" ? "剖面始终贴地。" : ""}左键加点，右键或 Enter 完成，Esc 取消`
      : `左键选取 ${mode === "coordinate" ? 1 : mode === "angle" ? 3 : 2} 个点，Esc 取消`
    : "选择工具开始测量，拖动节点可调整结果。";
  if (mode) {
    if (type === "start") preview = undefined;
    showReading(preview);
    return;
  }
  preview = undefined;
  if (type === "edit" || type === "finish") selectedId = result?.id;
  showReading(results.find(item => item.id === selectedId) ?? results.at(-1));
});

/**
 * 展示当前测量读数与剖面折线图。
 * 悬停剖面图时同步显示对应位置读数，并在地图上高亮最近采样点。
 * @param {object | undefined} result 测量结果；无结果时清空显示
 */
function showReading(result) {
  const status = { pending: " · 采样中", fallback: " · 估算" };
  get("reading").textContent = result ? result.text + (status[result.terrain] ?? "") : "";
  const samples = result?.profile;
  get("profile").hidden = !samples?.length;
  if (!samples?.length) {
    tool.setProfileCursor(undefined);
    return;
  }

  // 横轴是累计水平距离，纵轴是椭球高。平坦地形绘制为居中的水平线。
  const heights = samples.map(point => point.height);
  const low = Math.min(...heights);
  const high = Math.max(...heights);
  const end = samples.at(-1).distance;
  const path = samples.map(({ distance, height }) => {
    const x = end ? (distance / end) * 230 : 0;
    const y = high > low ? 66 - ((height - low) / (high - low)) * 60 : 36;
    return `${x.toFixed(2)},${y.toFixed(2)}`;
  });
  const line = "M" + path.join(" L");
  get("line").setAttribute("d", line);
  get("fill").setAttribute("d", line + " V72 H0 Z");
  const unit = params.units;
  // 各长度单位换算为米的系数，需与 MeasurementUnits 支持的单位保持一致。
  const scales = { m: 1, km: 1000, ft: 0.3048, mi: 1609.344 };
  const scale = scales[unit] ?? 1;
  const format = value => (value / scale).toFixed(params.precision);
  const summary = `高程 ${format(low)} – ${format(high)} ${unit} · 水平 ${format(end)} ${unit}`;
  const chart = get("profile").querySelector("svg");
  const guide = get("guide");
  const showSummary = () => {
    guide.removeAttribute("d");
    get("range").textContent = summary;
    tool.setProfileCursor(undefined);
  };
  showSummary();
  chart.onpointerleave = showSummary;
  chart.onpointermove = event => {
    const rect = chart.getBoundingClientRect();
    const d = ((event.clientX - rect.left) / rect.width) * end;
    const point = samples.reduce((a, b) => (Math.abs(a.distance - d) < Math.abs(b.distance - d) ? a : b));
    guide.setAttribute("d", `M${end ? (point.distance / end) * 230 : 0} 0 V72`);
    get("range").textContent = `高程 ${format(point.height)} ${unit} · 水平 ${format(point.distance)} ${unit}`;
    tool.setProfileCursor(result, point.distance);
  };
}

// 预置一条可直接拖动、切换单位和导出的剖面。
tool.add(
  "profile",
  Cesium.Cartesian3.fromDegreesArray([longitude - 0.026, -0.009, longitude - 0.003, 0.005, longitude + 0.016, 0.012])
);
// 页面真正卸载时先释放测量工具，再销毁 Viewer。
window.addEventListener("pagehide", event => {
  if (event.persisted) return;
  unsubscribe();
  pane.dispose();
  tool.destroy();
  viewer.destroy();
});

/**
 * 创建离线模拟山地地形，避免示例依赖在线地形服务。
 * @returns {Cesium.CustomHeightmapTerrainProvider} 按瓦片程序生成山脊高程的地形提供者
 */
function createMountains() {
  const tilingScheme = new Cesium.GeographicTilingScheme();
  const origin = Cesium.Math.toRadians(longitude);
  const size = 65;
  return new Cesium.CustomHeightmapTerrainProvider({
    tilingScheme,
    width: size,
    height: size,
    callback(x, y, level) {
      const tile = tilingScheme.tileXYToRectangle(x, y, level);
      const heights = new Float32Array(size * size);
      for (let row = 0; row < size; row++) {
        const v = (tile.north - (tile.height * row) / (size - 1)) * 4500;
        for (let col = 0; col < size; col++) {
          const u = (tile.west + (tile.width * col) / (size - 1) - origin) * 4500;
          const ridge = 560 + 260 * Math.cos(2 * u + v) + 120 * Math.cos(3 * v - u) + 60 * Math.sin(4 * u - 3 * v);
          heights[row * size + col] = ridge * Math.exp(-0.05 * (u * u + v * v));
        }
      }
      return heights;
    }
  });
}

/**
 * 创建带有颜色渐变与等高线的地表材质。
 * @returns {Cesium.Material} 组合高程着色与等高线效果的地表材质
 */
function createContours() {
  const ramp = document.createElement("canvas");
  ramp.width = 256;
  ramp.height = 1;
  const context = ramp.getContext("2d");
  const gradient = context.createLinearGradient(0, 0, ramp.width, 0);
  ["#15354c", "#21595c", "#438172", "#92ad83", "#ded9b0"].forEach((color, i) => gradient.addColorStop(i / 4, color));
  context.fillStyle = gradient;
  context.fillRect(0, 0, ramp.width, 1);
  return new Cesium.Material({
    fabric: {
      materials: {
        elevation: { type: "ElevationRamp", uniforms: { image: ramp, minimumHeight: 0, maximumHeight: 1000 } },
        contour: { type: "ElevationContour", uniforms: { color: Cesium.Color.WHITE.withAlpha(0.32), spacing: 50 } }
      },
      components: { diffuse: "mix(elevation.diffuse, contour.diffuse, contour.alpha)" }
    }
  });
}
