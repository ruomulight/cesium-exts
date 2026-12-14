/**
 * Hillaire 大气散射。使用本地 Natural Earth II 和内置月球贴图。
 * 需要 WebGL 2 和深度纹理。相机及时间可实时修改，初始化选项变化时重建大气系统。
 */
import * as Cesium from "cesium";
import { AtmosphereSystem } from "cesium-exts";
import { Pane } from "tweakpane";

const viewer = new Cesium.Viewer("cesiumContainer", {
  animation: false,
  baseLayerPicker: false,
  geocoder: false,
  homeButton: false,
  sceneModePicker: false,
  navigationHelpButton: false,
  fullscreenButton: false,
  infoBox: false,
  selectionIndicator: false,
  baseLayer: Cesium.ImageryLayer.fromProviderAsync(
    Cesium.TileMapServiceImageryProvider.fromUrl(Cesium.buildModuleUrl("Assets/Textures/NaturalEarthII"))
  )
});

const { camera, clock, scene } = viewer;
const nativeMode = document.getElementById("nativeMode");
const hillaireMode = document.getElementById("hillaireMode");
const notice = document.getElementById("atmosphereStatus");
const pane = new Pane({ title: "Hillaire 大气", container: document.getElementById("controls") });

// 在赤道附近朝向晨昏线。高度单位为米，角度单位为度，时间为 UTC+8。
const defaultFov = camera.frustum.fov;
const views = {
  高空日落: { hour: 18.3, height: 35000, heading: 278, pitch: -7 },
  海上日出: { hour: 6.15, height: 1800, heading: 94, pitch: -2 },
  正午蓝天: { hour: 12, height: 8500, heading: 320, pitch: -7 },
  月相特写: { hour: 19, height: 4800, heading: 89.65, pitch: 10.4, fov: 9 },
  月升: { hour: 19, height: 4800, heading: 96, pitch: 6 },
  近地轨道: { hour: 16.5, height: 650000, heading: 271, pitch: -27 },
  轨道日落: { hour: 18 + 58 / 60, height: 200000, heading: 281, pitch: -16 },
  全球昼夜: { hour: 16, height: 18000000, heading: 0, pitch: -90 }
};
const initialView = "高空日落";
const initialTime = { view: initialView, hour: views[initialView].hour, play: false, speed: 300 };
const time = { ...initialTime };
const start = Cesium.JulianDate.fromIso8601("2025-03-14T00:00:00+08:00");
clock.startTime = start;
clock.stopTime = Cesium.JulianDate.addDays(start, 1, new Cesium.JulianDate());
clock.clockRange = Cesium.ClockRange.LOOP_STOP;

// Tweakpane 刷新绑定也会触发 change，避免时钟回写被当成手动拖动。
let refreshing = false;
function refresh(control) {
  refreshing = true;
  try {
    control.refresh();
  } finally {
    refreshing = false;
  }
}

function setHour() {
  clock.currentTime = Cesium.JulianDate.addHours(start, time.hour, new Cesium.JulianDate());
  scene.requestRender();
}

function setView() {
  const view = views[time.view];
  time.hour = view.hour;
  setHour();
  camera.frustum.fov = view.fov ? Cesium.Math.toRadians(view.fov) : defaultFov;
  camera.setView({
    destination: Cesium.Cartesian3.fromDegrees(120, 0, view.height),
    orientation: {
      heading: Cesium.Math.toRadians(view.heading),
      pitch: Cesium.Math.toRadians(view.pitch),
      roll: 0
    }
  });
  refresh(pane);
}

const tints = { 冷白: [0.72, 1, 1.32], 中性: [1, 1, 1], 暖黄: [1.32, 1, 0.72] };
const defaults = {
  enabled: true,
  model: "hillaire",
  renderer: "post-process",
  temporal: false,
  toneMapping: "agx",
  quality: "fixed",
  ground: true,
  skyBox: true,
  starBrightness: 1,
  sun: true,
  moon: true,
  multipleScattering: true,
  skyView: true,
  aerialPerspective: true,
  skyScale: 1,
  aerialScale: 1,
  textures: "builtin",
  surface: "",
  displacement: "",
  angularRadius: 0.014,
  displacementScale: 1,
  skyGlowScale: 200000,
  autoRadiance: true,
  radianceScale: 5000,
  tint: "冷白",
  red: tints.冷白[0],
  green: tints.冷白[1],
  blue: tints.冷白[2]
};
const params = { ...defaults };
const initialPhase = { mode: "astronomy", value: 0.125, preset: "娥眉月", play: false, seconds: 20 };
const phase = { ...initialPhase };

function getMoonOptions() {
  const options = {
    phase: () => (phase.mode === "manual" ? phase.value : undefined),
    angularRadius: params.angularRadius,
    displacementScale: params.displacementScale,
    skyGlowScale: params.skyGlowScale,
    tint: [params.red, params.green, params.blue]
  };
  if (!params.autoRadiance) options.radianceScale = params.radianceScale;
  if (params.textures === "none") options.textures = false;
  if (params.textures === "custom") {
    options.textures = { surface: params.surface.trim(), displacement: params.displacement.trim() };
  }
  return options;
}

function getOptions() {
  return {
    model: params.model,
    renderer: params.renderer,
    quality: params.quality,
    toneMapping: params.toneMapping,
    lighting: {
      ground: params.ground,
      skyBox: params.skyBox,
      starBrightness: params.starBrightness,
      sun: params.sun,
      moon: params.moon,
      multipleScattering: params.multipleScattering
    },
    cache: { skyView: params.skyView, aerialPerspective: params.aerialPerspective, temporal: params.temporal },
    resolution: { sky: params.skyScale, aerialPerspective: params.aerialScale },
    moon: getMoonOptions()
  };
}

// 每个 Scene 只能挂载一个系统。等待上一轮 ready 结束，再处理加载期间的最新设置。
let atmosphere;
let updating = false;
let pending = false;
let disposed = false;

function releaseAtmosphere() {
  atmosphere?.destroy();
  atmosphere = undefined;
}

function syncMode() {
  const active = Boolean(atmosphere);
  nativeMode.setAttribute("aria-pressed", String(!active));
  hillaireMode.setAttribute("aria-pressed", String(active));
  params.enabled = active;
  refresh(enabled);
}

async function applyAtmosphere() {
  const options = getOptions();
  const textures = options.moon.textures;
  if (params.enabled && options.lighting.moon && textures && (!textures.surface || !textures.displacement)) {
    notice.textContent = "请填写月面和位移贴图 URL，填写完成后自动应用";
    return;
  }

  releaseAtmosphere();
  notice.textContent = "";
  if (!params.enabled) return;

  notice.textContent = "正在加载 Hillaire 大气…";
  try {
    atmosphere = new AtmosphereSystem(viewer, options);
    await atmosphere.ready;
    notice.textContent = "";
  } catch (error) {
    releaseAtmosphere();
    if (!disposed && !pending) notice.textContent = "已恢复原生大气 · " + error.message;
  }
}

async function updateAtmosphere() {
  if (disposed) return;
  pending = true;
  if (updating) return;
  updating = true;
  try {
    while (pending && !disposed) {
      pending = false;
      await applyAtmosphere();
    }
  } finally {
    updating = false;
    if (!disposed) syncMode();
  }
}

pane
  .addBinding(time, "view", { label: "预设视角", options: Object.keys(views).map(text => ({ text, value: text })) })
  .on("change", () => {
    if (!refreshing) setView();
  });
const hour = pane
  .addBinding(time, "hour", {
    label: "北京时间",
    min: 0,
    max: 24,
    step: 1 / 60,
    format: value => {
      const minutes = Math.round(value * 60);
      return String(Math.floor(minutes / 60)).padStart(2, "0") + ":" + String(minutes % 60).padStart(2, "0");
    }
  })
  .on("change", () => {
    if (refreshing) return;
    time.play = false;
    clock.shouldAnimate = false;
    setHour();
    refresh(play);
  });
const play = pane.addBinding(time, "play", { label: "播放昼夜" }).on("change", () => {
  clock.shouldAnimate = time.play;
});
pane
  .addBinding(time, "speed", { label: "时间倍率", options: { "60×": 60, "300×": 300, "900×": 900, "3600×": 3600 } })
  .on("change", () => {
    clock.multiplier = time.speed;
  });
const stopTick = clock.onTick.addEventListener(() => {
  if (!clock.shouldAnimate) return;
  const now = Math.floor(Cesium.JulianDate.secondsDifference(clock.currentTime, start) / 60) / 60;
  if (now !== time.hour) {
    time.hour = now;
    refresh(hour);
  }
});

// 仅在滑块松开时重建 LUT，避免拖动时重复计算。
function bind(folder, key, label, options = {}) {
  return folder.addBinding(params, key, { label, ...options }).on("change", event => {
    if (refreshing || !event.last) return;
    syncControls();
    updateAtmosphere();
  });
}
const enabled = bind(pane, "enabled", "启用 Hillaire");

// 对比时只切换大气系统，保留相机、时钟和所有调节参数。
function compare(useHillaire) {
  if (params.enabled === useHillaire) return;
  params.enabled = useHillaire;
  refresh(enabled);
  updateAtmosphere();
}
nativeMode.addEventListener("click", () => compare(false));
hillaireMode.addEventListener("click", () => compare(true));
bind(pane, "toneMapping", "色调映射", { options: { AgX: "agx", ACES: "aces" } });

// 本示例只注册 Hillaire 后处理管线。时序累积开启时会被渲染器拒绝。
const pipeline = pane.addFolder({ title: "渲染管线", expanded: false });
pipeline.addBinding(params, "model", { label: "大气模型", disabled: true });
pipeline.addBinding(params, "renderer", { label: "渲染器", disabled: true });

const light = pane.addFolder({ title: "光照与散射", expanded: false });
bind(light, "ground", "地表光照");
bind(light, "skyBox", "星空背景");
const stars = bind(light, "starBrightness", "星空亮度", { min: 0, max: 8, step: 0.1 });
bind(light, "sun", "太阳圆盘");
bind(light, "moon", "月球与辉光");
bind(light, "multipleScattering", "多次散射");

// 月相独立于昼夜时钟，手动拖动或选取预设时暂停演变。
const phases = ["新月", "娥眉月", "上弦月", "盈凸月", "满月", "亏凸月", "下弦月", "残月"];
const phaseFolder = pane.addFolder({ title: "月相控制", expanded: false });
phaseFolder.addButton({ title: "查看月相特写" }).on("click", () => {
  clock.shouldAnimate = false;
  time.play = false;
  time.view = "月相特写";
  setView();
});

let lastPhaseTime;
function syncPhase() {
  const manual = phase.mode === "manual";
  phasePreset.hidden = progress.hidden = evolve.hidden = period.hidden = !manual;
  period.disabled = !phase.play;
  lastPhaseTime = undefined;
  scene.requestRender();
}

function setPhase(value) {
  phase.value = value;
  phase.play = false;
  refresh(phaseFolder);
  syncPhase();
}

phaseFolder
  .addBinding(phase, "mode", {
    label: "月相模式",
    options: { 真实天文: "astronomy", 手动控制: "manual" }
  })
  .on("change", () => {
    if (refreshing) return;
    if (phase.mode === "astronomy") phase.play = false;
    refresh(evolve);
    syncPhase();
  });
const phasePreset = phaseFolder
  .addBinding(phase, "preset", {
    label: "月相预设",
    options: [...phases, "连续"].map(text => ({ text, value: text }))
  })
  .on("change", () => {
    if (refreshing) return;
    const index = phases.indexOf(phase.preset);
    if (index >= 0) setPhase(index / phases.length);
  });
const progress = phaseFolder
  .addBinding(phase, "value", {
    label: "月相进度",
    min: 0,
    max: 1,
    format: value => value.toFixed(3)
  })
  .on("change", () => {
    if (refreshing) return;
    phase.preset = "连续";
    setPhase(phase.value);
  });
const evolve = phaseFolder.addBinding(phase, "play", { label: "自动演变" }).on("change", () => {
  if (refreshing) return;
  if (phase.play) phase.preset = "连续";
  refresh(phasePreset);
  syncPhase();
});
const period = phaseFolder.addBinding(phase, "seconds", { label: "周期（秒）", min: 2, max: 120, step: 1 });

const stopPhase = clock.onTick.addEventListener(() => {
  if (!phase.play || phase.mode !== "manual" || !params.moon || !params.enabled) {
    lastPhaseTime = undefined;
    return;
  }
  const now = performance.now();
  if (lastPhaseTime !== undefined) {
    phase.value = (phase.value + (now - lastPhaseTime) / (1000 * phase.seconds)) % 1;
    refresh(progress);
    scene.requestRender();
  }
  lastPhaseTime = now;
});

const moon = pane.addFolder({ title: "月球外观", expanded: false });
bind(moon, "textures", "月面贴图", {
  options: { "内置 NASA": "builtin", 无贴图: "none", 自定义: "custom" }
});
// 跨域图片需要服务器允许 CORS。地址相对于示例 iframe 解析。
const surface = bind(moon, "surface", "月面图 URL");
const displacement = bind(moon, "displacement", "位移图 URL");
bind(moon, "angularRadius", "视半径 (rad)", { min: 0.004, max: 0.06, step: 0.001 });
const relief = bind(moon, "displacementScale", "环形山对比", { min: 0, max: 4, step: 0.1 });
bind(moon, "skyGlowScale", "夜空辉光", { min: 0, max: 600000, step: 5000 });
// 线性 RGB 分量可以大于 1，不能用会截断高亮分量的普通颜色选择器。
const tint = moon
  .addBinding(params, "tint", {
    label: "月面色调",
    options: { 冷白: "冷白", 中性: "中性", 暖黄: "暖黄", 自定义: "自定义" }
  })
  .on("change", event => {
    if (refreshing || !event.last || params.tint === "自定义") return;
    [params.red, params.green, params.blue] = tints[params.tint];
    refresh(moon);
    updateAtmosphere();
  });
for (const [key, label] of [
  ["red", "线性 R"],
  ["green", "线性 G"],
  ["blue", "线性 B"]
]) {
  bind(moon, key, label, { min: 0 }).on("change", () => {
    if (refreshing) return;
    params.tint = "自定义";
    refresh(tint);
  });
}
bind(moon, "autoRadiance", "自动亮度");
const brightness = bind(moon, "radianceScale", "手动亮度", { min: 0, max: 20000, step: 100 });

const cache = pane.addFolder({ title: "渲染质量与缓存", expanded: false });
bind(cache, "quality", "质量模式", { options: { 固定: "fixed", 自适应: "adaptive" } });
const scale = { min: 0.01, max: 1, step: 0.01 };
bind(cache, "skyView", "天空缓存");
const sky = bind(cache, "skyScale", "天空分辨率", scale);
bind(cache, "aerialPerspective", "空气透视缓存");
const aerial = bind(cache, "aerialScale", "透视分辨率", scale);

cache.addBinding(params, "temporal", { label: "时序累积（不支持）", disabled: true });

function syncControls() {
  stars.disabled = !params.skyBox;
  phaseFolder.disabled = !params.moon;
  moon.disabled = !params.moon;
  surface.hidden = displacement.hidden = params.textures !== "custom";
  relief.disabled = params.textures === "none";
  brightness.disabled = params.autoRadiance;
  sky.disabled = !params.skyView;
  aerial.disabled = !params.aerialPerspective;
}

function resetScene() {
  Object.assign(params, defaults);
  Object.assign(time, initialTime);
  Object.assign(phase, initialPhase);
  syncPhase();
  clock.shouldAnimate = time.play;
  clock.multiplier = time.speed;
  setView();
  syncControls();
  updateAtmosphere();
}

pane.addButton({ title: "恢复初始场景" }).on("click", resetScene);

window.addEventListener("pagehide", event => {
  if (event.persisted) return;
  disposed = true;
  stopTick();
  stopPhase();
  releaseAtmosphere();
  pane.dispose();
  viewer.destroy();
});

resetScene();
