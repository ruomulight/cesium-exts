/**
 * Hillaire 大气与全球体积云。需要 WebGL 2 和深度纹理。
 * Cesium 时钟同时驱动太阳和风场，暂停后可在同一时刻对比参数。
 */
import * as Cesium from "cesium";
import { AtmosphereSystem, CloudPrimitive } from "cesium-exts";
import { Pane } from "tweakpane";

const viewer = new Cesium.Viewer("cesiumContainer", {
  animation: false,
  timeline: false,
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
const notice = document.getElementById("cloudStatus");
const defaults = {
  coverage: 0.6,
  density: 1,
  baseHeight: 1500,
  topHeight: 5200,
  windSpeed: 12,
  windDirection: 90,
  shadowStrength: 0.42,
  maxSteps: 64
};
const weather = { ...defaults };

// NASA Blue Marble 云图（Reto Stöckli / Robert Simmon, NASA GSFC）。
// 灰度作为云量，同时用亮度近似云型和含水量。天气纹理的第一行对应南极。
async function loadWeatherMap() {
  const image = new Image();
  image.src = new URL("./cloud_combined_2048.jpg", window.location.origin).href;
  await image.decode();
  const { naturalWidth: width, naturalHeight: height } = image;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  context.setTransform(1, 0, 0, -1, 0, height);
  context.drawImage(image, 0, 0);
  const { data } = context.getImageData(0, 0, width, height);
  return { width, height, pixels: new Uint8Array(data.buffer) };
}

const weatherMap = await loadWeatherMap().catch(error => {
  console.warn("卫星云图读取失败，改用程序化天气", error);
});
const clouds = new CloudPrimitive({ ...weather, resolutionScale: 0.5, weatherMap });

// 默认在东经 120°，高度单位为米，时间为 UTC+8。全球云图朝向西北太平洋。
const views = {
  正午云海: { hour: 12, height: () => weather.topHeight + 1800, heading: 320, pitch: -15 },
  地面仰望: { hour: 10, height: () => 50, heading: 80, pitch: 18 },
  云层内部: {
    hour: 12,
    height: () => weather.baseHeight + 0.3 * (weather.topHeight - weather.baseHeight),
    heading: 0,
    pitch: 0
  },
  逆光日落: { hour: 18, height: () => weather.topHeight + 200, heading: 272, pitch: -6 },
  近地轨道: { hour: 16.5, height: () => 650000, heading: 271, pitch: -27 },
  全球云图: { hour: 9.7, longitude: 155, latitude: 26, height: () => 16300000, heading: 0, pitch: -90 },
  全球昼夜: { hour: 16, height: () => 18000000, heading: 0, pitch: -90 }
};
const controls = { view: "逆光日落", hour: 18, show: true, play: true, speed: 1 };
const start = Cesium.JulianDate.fromIso8601("2025-03-14T00:00:00+08:00");
clock.startTime = start;
clock.stopTime = Cesium.JulianDate.addDays(start, 1, new Cesium.JulianDate());
clock.clockRange = Cesium.ClockRange.LOOP_STOP;
clock.multiplier = controls.speed;

function setHour() {
  clock.currentTime = Cesium.JulianDate.addHours(start, controls.hour, new Cesium.JulianDate());
  scene.requestRender();
}

function setView() {
  const view = views[controls.view];
  controls.hour = view.hour;
  setHour();
  camera.cancelFlight();
  camera.setView({
    destination: Cesium.Cartesian3.fromDegrees(view.longitude ?? 120, view.latitude ?? 0, view.height()),
    orientation: { heading: Cesium.Math.toRadians(view.heading), pitch: Cesium.Math.toRadians(view.pitch), roll: 0 }
  });
}

function flyThroughClouds() {
  camera.cancelFlight();
  camera.setView({
    destination: Cesium.Cartesian3.fromDegrees(120, -0.08, 100),
    orientation: { heading: 0, pitch: Cesium.Math.toRadians(18), roll: 0 }
  });
  camera.flyTo({
    destination: Cesium.Cartesian3.fromDegrees(120, 0.08, weather.topHeight + 1800),
    orientation: { heading: 0, pitch: Cesium.Math.toRadians(-15), roll: 0 },
    duration: 12
  });
}

const pane = new Pane({ title: "全球体积云", container: document.getElementById("controls") });
pane.addBinding(controls, "show", { label: "显示体积云" }).on("change", () => {
  clouds.show = controls.show;
});
pane
  .addBinding(controls, "view", { label: "预设视角", options: Object.keys(views).map(text => ({ text, value: text })) })
  .on("change", () => {
    setView();
    refreshHour();
  });
pane.addButton({ title: "起飞穿越云层" }).on("click", flyThroughClouds);

// 时钟回写滑块时避免重复设置 Cesium 时间。
let refreshing = false;
const hour = pane
  .addBinding(controls, "hour", {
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
    if (!refreshing) setHour();
  });
function refreshHour() {
  refreshing = true;
  hour.refresh();
  refreshing = false;
}
pane.addBinding(controls, "play", { label: "播放风与昼夜" }).on("change", () => {
  clock.shouldAnimate = controls.play;
});
pane
  .addBinding(controls, "speed", { label: "时间倍率", options: { "1×": 1, "10×": 10, "60×": 60, "300×": 300 } })
  .on("change", () => {
    clock.multiplier = controls.speed;
  });
const stopTick = clock.onTick.addEventListener(() => {
  if (!clock.shouldAnimate) return;
  const minute = Math.floor(Cesium.JulianDate.secondsDifference(clock.currentTime, start) / 60);
  if (minute / 60 === controls.hour) return;
  controls.hour = minute / 60;
  refreshHour();
});

const folder = pane.addFolder({ title: "云层与光照" });
function bind(key, label, min, max, step) {
  folder.addBinding(weather, key, { label, min, max, step }).on("change", () => {
    clouds.setOptions({ [key]: weather[key] });
  });
}
bind("coverage", "云量", 0, 1, 0.01);
bind("density", "密度", 0, 3, 0.05);
bind("baseHeight", "云底 (m)", 300, 3000, 100);
bind("topHeight", "云顶 (m)", 3500, 9000, 100);
bind("windSpeed", "风速 (m/s)", 0, 60, 1);
bind("windDirection", "风向 (°)", 0, 360, 1);
bind("shadowStrength", "地面云影", 0, 1, 0.01);
bind("maxSteps", "最大采样步数", 8, 128, 8);
folder.addButton({ title: "重置云层参数" }).on("click", () => {
  Object.assign(weather, defaults);
  clouds.setOptions(weather);
  folder.refresh();
});

let atmosphere;
window.addEventListener("pagehide", event => {
  if (event.persisted) return;
  stopTick();
  atmosphere?.destroy();
  pane.dispose();
  viewer.destroy();
});

setView();
pane.disabled = true;
try {
  atmosphere = new AtmosphereSystem(viewer, { clouds });
  await atmosphere.ready;
  notice.textContent = "";
  pane.disabled = false;
  clock.shouldAnimate = controls.play;
} catch (error) {
  if (!viewer.isDestroyed()) {
    notice.textContent = "体积云初始化失败 · " + error.message;
    atmosphere?.destroy();
  }
}
