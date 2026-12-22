/** 坐标、云高和光线里程均使用与 Hillaire 相同的椭球缩放空间，单位为 km。 */
export const cloudDensityGLSL = `
uniform highp sampler2D depthTexture;
uniform highp sampler2D u_weather;
uniform highp sampler3D u_noise;
uniform vec3 u_worldToAtmosphere;
uniform mat3 u_wind;
uniform bool u_enabled;
uniform float u_coverage;
uniform float u_density;
uniform float u_bottom;
uniform float u_top;
in vec2 v_textureCoordinates;

struct CloudRay {
  vec3 origin;
  vec3 direction;
  vec3 sun;
  float end;
};

// 半分辨率像素中心可能正好位于四个深度样本之间。在轨道高度，半个像素已对应
// 数公里地面距离。取固定的深度像素并沿该像素中心发射射线，防止误裁云层。
ivec2 depthPixel(vec2 uv) {
  ivec2 size = textureSize(depthTexture, 0);
  return clamp(ivec2(uv * vec2(size) + 0.001), ivec2(0), size - 1);
}

vec2 depthCenter(vec2 uv) {
  return (vec2(depthPixel(uv)) + 0.5) / vec2(textureSize(depthTexture, 0));
}

CloudRay viewRay(vec2 uv, float depth) {
  vec3 eye = normalize(reconstructViewPosition(uv, 0.0));
  vec3 scaled = (czm_inverseViewRotation * eye) * u_worldToAtmosphere;
  vec3 ray = normalize(scaled);
  vec3 origin = czm_viewerPositionWC * u_worldToAtmosphere;
  origin = normalize(origin) * max(length(origin), GROUND + 0.001);
  vec2 surface = sphereInterval(origin, ray, GROUND);
  float end = surface.x >= 0.0 && surface.y >= surface.x ? surface.x : 1e9;
  if (depth < 1.0) {
    // Hillaire 挂载期间启用对数深度。用视轴深度直接还原沿射线的距离，避免远处反投影精度损失。
    float eyeDepth = czm_reverseLogDepthDist(depth, czm_currentFrustum.x, czm_currentFrustum.y);
    end = min(end, eyeDepth * length(scaled) / max(1e-5, -eye.z));
  }
  return CloudRay(origin, ray, normalize(czm_sunDirectionWC * u_worldToAtmosphere), end);
}

CloudRay viewRay(vec2 uv) {
  return viewRay(depthCenter(uv), texelFetch(depthTexture, depthPixel(uv), 0).r);
}

// 估计线段覆盖的天气纹素数。经度方向考虑纬圈收缩，极点附近恢复逐点采样。
float weatherSpan(vec3 midpoint, float span) {
  vec2 size = vec2(textureSize(u_weather, 0));
  return (span / PI) * max(0.5 * size.x / max(0.001, length(midpoint.xy)), size.y / GROUND);
}

vec3 weatherAt(vec3 position) {
  float horizontal = length(position.xy);
  float longitude = horizontal > 1e-5 ? atan(position.y, position.x) : 0.0;
  vec2 uv = vec2(0.5 * longitude, atan(position.z, horizontal)) / PI + 0.5;
  return textureLod(u_weather, uv, 0.0).rgb;
}

const float EXTINCTION = 14.0;

// 区域云量和含水量在数十公里尺度变化，一条短的光照射线共用同一组参数。
struct CloudLayer {
  float cover;
  float ceiling;
  float water;
  float warp;
};

CloudLayer cloudLayer(vec3 p, vec3 weather, float distanceKm) {
  // 从低轨到全球视角逐渐以天气系统尺度的扰动替代无法分辨的小云团。
  float farWeight = smoothstep(700.0, 4000.0, distanceKm);
  vec2 regional = vec2(0.0);
  if (farWeight < 1.0) regional = (textureLod(u_noise, p / 183.0, 0.0).rg - 0.5) * (1.0 - farWeight);
  if (distanceKm > 200.0) {
    vec2 front = textureLod(u_noise, p / 820.0, 0.0).rg - 0.5;
    vec3 drift = vec3(front, front.r - front.g);
    vec2 wisps = textureLod(u_noise, p / 62.0 + drift, 0.0).rg - 0.5;
    regional += front * farWeight + wisps * (0.8 * smoothstep(200.0, 680.0, distanceKm) * (1.0 - farWeight));
  }
  float cover = clamp(weather.r + 1.4 * (u_coverage - 0.5) + 0.52 * regional.r, 0.0, 1.0);
  float ceiling = clamp(0.34 + 0.66 * weather.g + 0.39 * regional.g, 0.2, 1.0);
  float water = (0.7 + 0.85 * weather.b) * smoothstep(0.0, 0.15, weather.r) * smoothstep(0.0, 0.16, u_coverage);
  return CloudLayer(cover, ceiling, water, 2.1 * regional.r);
}

float layerDensity(vec3 p, float h, CloudLayer layer, float distanceKm, bool detailed) {
  if (h <= 0.0 || h >= layer.ceiling || layer.cover <= 0.0 || layer.water <= 0.0) return 0.0;
  float t = h / layer.ceiling;
  // 层云较薄且顶面平缓，积云从平坦的云底向上逐渐收窄。
  float profile = smoothstep(0.0, 0.19, t) *
    (1.0 - smoothstep(mix(0.67, 0.05, layer.ceiling), 1.0, t));
  float average = 0.078 * smoothstep(0.4, 1.0, layer.cover);
  if (distanceKm >= 780.0) return average * profile * layer.water;

  vec3 q = p + (0.65 * h + layer.warp) * vec3(0.7, 0.3, -0.4);
  vec2 base = textureLod(u_noise, q / 25.0, 0.0).rg;
  q += (base.g - 0.5) * vec3(0.85, -0.65, 0.52);
  vec2 billows = textureLod(u_noise, q / 5.8, 0.0).rg;
  float shape = 0.62 * base.r + 0.23 * billows.r + 0.15 * billows.g;
  float field = shape - (0.9 - 0.81 * layer.cover) - 0.43 * (1.0 - profile);
  // 在轮廓附近用更小尺度的 Worley 噪声塑造云瓣，按采样足迹逐级淡出。
  if (detailed && distanceKm < 95.0 && field > -0.14 && field < 0.32) {
    q += (billows.g - 0.5) * vec3(-0.32, 0.47, 0.23);
    float detail = textureLod(u_noise, q / 2.1, 0.0).g - 0.47;
    if (distanceKm < 36.0) {
      detail += 0.52 * (textureLod(u_noise, q / 0.61, 0.0).g - 0.47) * (1.0 - smoothstep(9.0, 36.0, distanceKm));
      if (distanceKm < 11.0) {
        detail += 0.28 * (textureLod(u_noise, q / 0.18, 0.0).g - 0.47) * (1.0 - smoothstep(3.0, 11.0, distanceKm));
      }
    }
    float edge = smoothstep(-0.14, 0.02, field);
    field += clamp(detail * 0.37, -0.14, 0.14) * edge * (1.0 - smoothstep(30.0, 95.0, distanceKm));
  }
  float density = smoothstep(0.0, 0.17, field);
  return profile * layer.water * mix(density, average, smoothstep(140.0, 780.0, distanceKm));
}

float cloudDensity(vec3 p, vec3 weather, float distanceKm, bool detailed) {
  float h = (length(p) - GROUND - u_bottom) / (u_top - u_bottom);
  return layerDensity(p, h, cloudLayer(p, weather, distanceKm), distanceKm, detailed);
}
`;
