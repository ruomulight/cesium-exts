/**
 * Hillaire 大气渲染扩展：支持 Cesium Viewer/CesiumWidget/Scene 的物理大气散射、
 * 空气透视、太阳/月球绘制与色调映射。
 *
 * @module atmosphere
 */
export type { AtmosphereOptions, AtmosphereParameters, HillaireMoonOptions } from "./core/AtmosphereParameters";
export { defineAtmospherePipeline } from "./core/AtmospherePipeline";
export type { AtmosphereModel, AtmospherePipeline, AtmosphereRenderer } from "./core/AtmospherePipeline";
export type { AtmosphereQuality, AtmosphereResolution } from "./core/AtmosphereQuality";
export type { AtmosphereResources } from "./core/AtmosphereResources";
export { AtmosphereSystem } from "./core/AtmosphereSystem";
export type { AtmosphereTarget } from "./integration/CesiumSceneAdapter";
export { hillaireModel, type HillaireResources } from "./models/hillaire/HillaireModel";
export { hillairePostProcessRenderer } from "./renderers/HillairePostProcessRenderer";
