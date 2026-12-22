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

CloudRay viewRay(vec2 uv) {
  uv = depthCenter(uv);
  vec3 eye = normalize(reconstructViewPosition(uv, 0.0));
  vec3 scaled = (czm_inverseViewRotation * eye) * u_worldToAtmosphere;
  vec3 ray = normalize(scaled);
  vec3 origin = czm_viewerPositionWC * u_worldToAtmosphere;
  origin = normalize(origin) * max(length(origin), GROUND + 0.001);
  vec2 surface = sphereInterval(origin, ray, GROUND);
  float end = surface.x >= 0.0 && surface.y >= surface.x ? surface.x : 1e9;
  float depth = texelFetch(depthTexture, depthPixel(uv), 0).r;
  if (depth < 1.0) {
    // Hillaire 挂载期间启用对数深度。用视轴深度直接还原沿射线的距离，避免远处反投影精度损失。
    float eyeDepth = czm_reverseLogDepthDist(depth, czm_currentFrustum.x, czm_currentFrustum.y);
    end = min(end, eyeDepth * length(scaled) / max(1e-5, -eye.z));
  }
  return CloudRay(origin, ray, normalize(czm_sunDirectionWC * u_worldToAtmosphere), end);
}

vec3 weatherAt(vec3 position) {
  vec3 n = normalize(position);
  float longitude = dot(n.xy, n.xy) > 1e-12 ? atan(n.y, n.x) : 0.0;
  vec2 uv = vec2(0.5 * longitude, asin(clamp(n.z, -1.0, 1.0))) / PI + 0.5;
  return textureLod(u_weather, uv, 0.0).rgb;
}

// 天气图给出天气系统的尺度，叠加大尺度噪声打破局部纹理的重复。
// 高度剖面从薄层云过渡到发展较高、顶部圆润的积云。
float cloudDensity(vec3 p, vec3 weather, float distanceKm, bool detailed) {
  if (weather.r <= 0.0) return 0.0;
  float h = (length(p) - GROUND - u_bottom) / (u_top - u_bottom);
  float ceiling = 0.36 + 0.64 * weather.g;
  if (h <= 0.0 || h >= ceiling) return 0.0;
  float t = h / ceiling;
  float profile = smoothstep(0.0, 0.15, t) * (1.0 - smoothstep(0.38, 1.0, t));
  float regional = mix(textureLod(u_noise, p / 183.0, 0.0).r, 0.5, smoothstep(700.0, 4000.0, distanceKm));
  float cover = clamp(weather.r + 1.4 * (u_coverage - 0.5) + 0.52 * (regional - 0.5), 0.0, 1.0);
  if (cover <= 0.0) return 0.0;

  // 远景对未解析的小云团使用平均密度，沿同一天气场渐变。
  float farWeight = smoothstep(140.0, 1250.0, distanceKm);
  float average = 0.14 * smoothstep(0.36, 0.99, cover) * profile;
  float density = average;
  if (farWeight < 1.0) {
    // 风切变和低频坐标扰动用来打破规则的平铺，同时保留地面投影与云层的对应关系。
    vec3 q = p + (0.55 * h + 2.1 * (regional - 0.5)) * vec3(0.7, 0.3, -0.4);
    float shape = textureLod(u_noise, q / 26.0, 0.0).r;
    shape = 0.73 * shape + 0.27 * textureLod(u_noise, q / 8.3, 0.0).r;
    float field = shape - (0.91 - 0.90 * cover) - 0.46 * (1.0 - profile);
    float detail = 1.0 - smoothstep(12.0, 65.0, distanceKm);
    if (detailed && detail > 0.0 && field > -0.23 && field < 0.55) {
      float erosion = textureLod(u_noise, q / 3.8, 0.0).g;
      erosion += 0.52 * (textureLod(u_noise, q / 1.2, 0.0).g - 0.5);
      if (distanceKm < 12.0) {
        erosion += 0.29 * (textureLod(u_noise, q / 0.38, 0.0).g - 0.5) * (1.0 - smoothstep(5.0, 12.0, distanceKm));
      }
      field += detail * clamp(erosion - 0.52, -0.42, 0.42) * 0.54;
    }
    density = mix(profile * smoothstep(0.0, 0.26, field), average, farWeight);
  }
  return density * (0.7 + 0.85 * weather.b) * smoothstep(0.0, 0.15, weather.r) *
    smoothstep(0.0, 0.16, u_coverage);
}
`;
