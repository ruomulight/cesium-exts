import { type Globe, Material } from "cesium";

/**
 * 为没有内置光照或自定义材质的地球挂载与 Hillaire 太阳方向匹配的昼夜明暗材质。
 *
 * 通过材质透明度叠加暗部遮罩：向阳面保持原亮度，背阳面保留少量夜间亮度。
 * 若地球已启用 `enableLighting` 或已有自定义 `material`，则不做任何修改。
 *
 * @param globe - Cesium 地球
 * @returns 卸载时恢复原材质的回调；未挂载任何材质时返回 `undefined`
 */
export function attachHillaireGlobeLighting(globe: Globe): (() => void) | undefined {
  if (globe.enableLighting || globe.material) return;

  const material = new Material({
    translucent: false,
    fabric: {
      source: `
czm_material czm_getMaterial(czm_materialInput materialInput)
{
    czm_material material = czm_getDefaultMaterial(materialInput);
    material.diffuse = vec3(0.0);
    material.alpha = 0.0;
    if (czm_sceneMode == czm_sceneMode3D) {
        vec3 positionWC = czm_viewerPositionWC - czm_inverseViewRotation * materialInput.positionToEyeEC;
        vec3 normal = normalize(positionWC * czm_ellipsoidInverseRadii * czm_ellipsoidInverseRadii);
        float incidence = dot(normal, czm_sunDirectionWC);
        float direct = smoothstep(-0.06, 0.50, incidence);
        // The globe buffer is display-encoded before the Hillaire scattering pass.
        // Keep a small night-side floor and leave the lit side at full brightness.
        material.alpha = 1.0 - mix(0.13, 1.0, direct);
    }
    return material;
}
`
    }
  });
  globe.material = material;

  return () => {
    if (!globe.isDestroyed() && globe.material === material) globe.material = undefined;
    material.destroy();
  };
}
