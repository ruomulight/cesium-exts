import { aerialPerspectiveGLSL, scatteringGLSL } from "../../atmosphere/hillaire/shaders";
import { LOG_DEPTH_GLSL } from "../../atmosphere/shared/logDepth";
import { cloudDensityGLSL } from "./density";

export const shared = [scatteringGLSL, LOG_DEPTH_GLSL, cloudDensityGLSL].join("\n");

/** 仅云壳积分阶段需要空气透视。缓存无效或相机在太空时从大气入口直接积分。 */
export const cloudAerialGLSL = `${aerialPerspectiveGLSL}
vec3 cloudAerial(vec3 origin, vec3 ray, vec3 sun, float end, out vec3 transmittance) {
  vec2 atmosphere = sphereInterval(origin, ray, TOP);
  float weight = aerialWeight(end);
  vec3 light = vec3(0.0);
  transmittance = vec3(1.0);
  if (weight > 0.0) {
    vec2 surface = sphereInterval(origin, ray, GROUND);
    sampleAerial(origin, ray, sun, surface, atmosphere.y, end, light, transmittance);
  }
  if (weight < 1.0) {
    vec3 directTrans;
    vec3 direct = integrate(origin, ray, sun, max(0.0, atmosphere.x), end, 12.0, directTrans);
    light = mix(direct, light, weight);
    transmittance = mix(directTrans, transmittance, weight);
  }
  return light;
}
`;
