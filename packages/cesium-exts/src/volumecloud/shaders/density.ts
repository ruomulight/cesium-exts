/** 坐标、云高和光线里程均使用与 Hillaire 相同的椭球缩放空间，单位为 km。 */
export const cloudDensityGLSL = `
uniform highp sampler2D depthTexture;
uniform highp sampler2D u_weather;
uniform highp sampler3D u_noise;
uniform vec3 u_worldToAtmosphere;
uniform mat3 u_wind;
uniform vec3 u_shearAxis;
uniform float u_shadow;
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

vec3 weatherAt(vec3 position, float lod) {
  float horizontal = length(position.xy);
  float longitude = horizontal > 1e-5 ? atan(position.y, position.x) : 0.0;
  vec2 uv = vec2(0.5 * longitude, atan(position.z, horizontal)) / PI + 0.5;
  return textureLod(u_weather, uv, lod).rgb;
}

vec3 weatherAt(vec3 position) {
  return weatherAt(position, 0.0);
}

const float EXTINCTION = 14.0;
// 视线积分与最终合成共用同一透射率下限。
const float MIN_TRANSMITTANCE = 0.01;

// Skybolt 的云量调制。保留晴空、全阴两个端点，细节围绕天气图云量变化。
float modulateCover(float cover, float detail) {
  const float filterWidth = 0.74;
  float a = mix(filterWidth, 1.0, detail);
  return clamp((a - (1.0 - cover)) / filterWidth, 0.0, 1.0);
}

float globalCover(vec3 weather) {
  return clamp(weather.r + 1.25 * (u_coverage - 0.5), 0.0, 1.0) *
    smoothstep(0.0, 0.12, weather.r) * smoothstep(0.0, 0.16, u_coverage);
}

// 区域天气随地表位置变化。同一条短太阳射线复用一个垂直剖面。
struct CloudLayer {
  float cover;
  float ceiling;
  float water;
  float cumulus;
  vec3 shear;
};

CloudLayer cloudLayer(vec3 p, vec3 weather, float footprint) {
  vec3 up = normalize(p);
  vec3 surface = GROUND * up;
  float farWeight = smoothstep(4.0, 36.0, footprint);
  vec2 regional = vec2(0.0);
  vec2 front = vec2(0.0);
  if (footprint > 0.25) front = textureLod(u_noise, surface / 810.0, 0.0).rg - 0.48;
  if (farWeight < 1.0) {
    regional = textureLod(u_noise, surface / 183.0, 0.0).rg;
    if (footprint > 0.25) {
      vec3 flow = vec3(front, front.x - front.y);
      vec2 wisps = textureLod(u_noise, surface / 67.0 + flow, 0.0).rg - 0.48;
      regional += (wisps + front * 0.35) * smoothstep(0.25, 1.6, footprint);
    }
  }
  if (farWeight > 0.0) {
    // 在全球视角保留被大尺度流场拉长的云丝，避免放大规则噪声的网格。
    vec2 drift = textureLod(u_noise, surface / 3600.0, 0.0).rg - 0.48;
    vec3 offset = vec3(drift, drift.x - drift.y);
    vec2 bands = textureLod(u_noise, surface / 1040.0 + offset, 0.0).rg;
    regional = mix(regional, bands + 0.36 * front, farWeight);
  }
  float cover = modulateCover(globalCover(weather), clamp(0.5 + 1.5 * (regional.r - 0.48), 0.0, 1.0));
  float cumulus = smoothstep(0.10, 0.92, weather.g + 0.42 * (regional.g - 0.47));
  float ceiling = mix(0.28, 1.0, cumulus);
  float water = (0.58 + 0.98 * weather.b) * smoothstep(0.0, 0.20, cover);
  // 在随风旋转的坐标系中反向追踪。高处比云底偏移更多，且偏移在球面切平面内。
  vec3 shear = cross(u_shearAxis, up) * min(2.0, 0.32 * (u_top - u_bottom));
  return CloudLayer(cover, ceiling, water, cumulus, shear);
}

// 负值为空区，零值是轮廓外的细步带。仅正值参与消光和投影。
float layerDensity(vec3 p, float h, CloudLayer layer, float footprint, bool detailed) {
  if (h < -0.04 || h > layer.ceiling + 0.04 || layer.cover <= 0.0) return -1.0;
  if (h <= 0.0 || h >= layer.ceiling) return 0.0;
  float t = h / layer.ceiling;
  // Remote Sens. 16, 1622 式 (1) 的上下指数屏障。平底、渐窄的积云顶和较平的层云顶。
  float barrier = 0.66 * (exp(-24.0 * t) + exp((t - 1.0) * mix(15.0, 5.2, layer.cumulus)));
  float profile = 4.0 * t * (1.0 - t);
  float envelope = profile * layer.water;
  float averaged = smoothstep(0.35, 1.85, footprint);
  float mean = 0.061 * smoothstep(0.36, 1.0, layer.cover) * max(0.0, 1.0 - 2.0 * barrier);
  if (averaged >= 1.0) return mean * envelope;

  vec3 q = p - h * layer.shear;
  vec2 base = textureLod(u_noise, q / 23.0, 0.0).rg;
  q += (base.g - 0.47) * vec3(0.85, -0.65, 0.52);
  vec2 billows = textureLod(u_noise, q / 5.8, 0.0).rg;
  float shape = 0.63 * base.r + 0.22 * billows.r + 0.15 * billows.g;
  float field = shape + 0.69 * layer.cover - 0.74 - barrier - 0.14 * layer.cumulus * t * t;
  if (field < -0.08 && averaged == 0.0) return -1.0;

  // 只向内侵蚀，保证高频轮廓位于基础等值面内。光照和远景使用平均侵蚀量。
  float erosion = 0.53;
  if (detailed && footprint < 0.28 && field > 0.0 && field < 0.35) {
    q += (billows.g - 0.47) * vec3(-0.32, 0.47, 0.23);
    float detail = textureLod(u_noise, q / 2.1, 0.0).g;
    if (footprint < 0.10) {
      float fine = textureLod(u_noise, q / 0.61, 0.0).g;
      if (footprint < 0.03) {
        fine = mix(fine, textureLod(u_noise, q / 0.18, 0.0).g, 0.34 * (1.0 - smoothstep(0.008, 0.03, footprint)));
      }
      detail = mix(detail, fine, 0.42 * (1.0 - smoothstep(0.025, 0.10, footprint)));
    }
    erosion = mix(1.0 - smoothstep(0.18, 0.78, detail), erosion, smoothstep(0.08, 0.28, footprint));
  }
  float density = smoothstep(0.0, 0.15, field - 0.19 * erosion);
  return envelope * mix(density, mean, averaged);
}

float cloudDensity(vec3 p, vec3 weather, float footprint) {
  float h = (length(p) - GROUND - u_bottom) / (u_top - u_bottom);
  return max(0.0, layerDensity(p, h, cloudLayer(p, weather, footprint), footprint, false));
}
`;
