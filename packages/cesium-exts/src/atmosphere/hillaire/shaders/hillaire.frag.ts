import { LOG_DEPTH_GLSL } from "../../shared/logDepth";
import { moonGLSL } from "./moon";
import { AP_SLICES, scatteringGLSL } from "./scattering";

/**
 * 构建用于 GPU 烘焙视域 LUT 的片段着色器。
 *
 * 天空视域模式输出每个方向的散射辐射。空气透视模式按各方向的有效光程分配切片，
 * 将散射辐射和透射损失按光程归一化，后者与太阳方位无关，单独放在末列。
 *
 * @param volume - `true` 生成空气透视体积 LUT 着色器，`false` 生成天空视域 LUT 着色器
 * @returns 完整片段着色器源码
 */
export function buildViewLutShader(volume: boolean): string {
  return `${scatteringGLSL}
uniform vec2 u_planeSize;
uniform float u_radius;
uniform float u_solarCosine;
uniform float u_maxSamples;
void main() {
  const bool aerial = ${volume};
  vec2 pixel = gl_FragCoord.xy - 0.5;
  float slice = floor(pixel.y / u_planeSize.y);
  float row = mod(pixel.y, u_planeSize.y);
  vec2 uv = vec2(min(pixel.x, u_planeSize.x - 1.0), row) / (u_planeSize - 1.0);
  float horizon = viewSplitAngle(u_radius, aerial);
  float split = floor(0.5 * u_planeSize.y);
  float y = uv.y * 2.0 - 1.0;
  // 分界两侧各留一个端点，低空时相邻两侧的有效光程可能相差上百千米。
  if (aerial) y = row < split ? row / (split - 1.0) - 1.0 : (row - split) / (u_planeSize.y - split - 1.0);
  float zenith = horizon + y * abs(y) * (y > 0.0 ? PI - horizon : horizon);
  float cosAzimuth = 1.0 - 2.0 * uv.x * uv.x;
  vec3 ray = vec3(sin(zenith) * cosAzimuth, sin(zenith) * sqrt(max(0.0, 1.0 - cosAzimuth * cosAzimuth)), cos(zenith));
  vec3 sun = vec3(sqrt(max(0.0, 1.0 - u_solarCosine * u_solarCosine)), 0.0, u_solarCosine);
  vec3 origin = vec3(0.0, 0.0, u_radius);
  float end = sphereInterval(origin, ray, TOP).y;
  float range = 1.0;
  if (aerial) {
    range = clamp(end, 0.001, AP_RANGE);
    if (row >= split) {
      // 地表半区已知射线相交，首行直接取分界距离，避免切线附近的判别式误差。
      float rho2 = (u_radius - GROUND) * (u_radius + GROUND);
      float b = -u_radius * ray.z;
      range = row == split ? min(sqrt(rho2), AP_RANGE) : rho2 / (b + sqrt(max(0.0, b * b - rho2)));
    }
    end = range * pow(slice / AP_LAST, 2.0);
  } else {
    vec2 ground = sphereInterval(origin, ray, GROUND);
    if (ground.x >= 0.0 && ground.y >= ground.x) end = min(end, ground.x);
  }
  vec3 throughput;
  vec3 light = integrate(origin, ray, sun, 0.0, end, u_maxSamples, throughput);
  vec3 value = aerial && pixel.x >= u_planeSize.x ? 1.0 - throughput : light;
  out_FragColor = vec4(value / range, 1.0);
}`;
}

/** 地景和云层共用切片布局、地平线分区及缓存边缘的过渡。 */
export const aerialPerspectiveGLSL = `
uniform highp sampler2D u_aerialView;
uniform float u_aerialWeight;

float aerialWeight(float end) {
  if (u_aerialWeight <= 0.0 || end >= AP_RANGE) return 0.0;
  return u_aerialWeight * (1.0 - smoothstep(AP_LAST - 2.0, AP_LAST, sqrt(end / AP_RANGE) * AP_LAST));
}

void aerialSlice(vec2 pixel, vec2 size, float slice, out vec3 light, out vec3 loss) {
  pixel.y += slice * (size.y / ${AP_SLICES}.0);
  light = textureLod(u_aerialView, pixel / size, 0.0).rgb;
  loss = textureLod(u_aerialView, vec2(size.x - 0.5, pixel.y) / size, 0.0).rgb;
}

void sampleAerial(vec3 origin, vec3 ray, vec3 sun, vec2 surface, float atmosphereExit, float end,
                  out vec3 light, out vec3 throughput) {
  vec2 uv = viewUv(normalize(origin), ray, sun, viewSplitAngle(length(origin), true));
  bool groundSide = surface.x >= 0.0 && surface.y >= surface.x && surface.x <= AP_RANGE;
  float range = groundSide ? surface.x : clamp(atmosphereExit, 0.001, AP_RANGE);
  vec2 size = vec2(textureSize(u_aerialView, 0));
  float rows = size.y / ${AP_SLICES}.0;
  float split = floor(0.5 * rows);
  float y = clamp(2.0 * uv.y - 1.0, -1.0, 1.0);
  float row = groundSide ? split + max(y, 0.0) * (rows - split - 1.0) : (1.0 + min(y, 0.0)) * (split - 1.0);
  vec2 pixel = vec2(uv.x * (size.x - 2.0), row) + 0.5;

  vec3 loss;
  if (end >= range) {
    // 椭球表面的像素恰好落在最后一层。
    aerialSlice(pixel, size, AP_LAST, light, loss);
  } else {
    // 更近的地形或模型按实际距离在两个平方分布的切片之间插值。
    float slice = sqrt(end / range) * AP_LAST;
    float lower = floor(slice);
    float t = (slice - lower) * (slice + lower) / (2.0 * lower + 1.0);
    vec3 light1, loss1;
    aerialSlice(pixel, size, lower, light, loss);
    aerialSlice(pixel, size, ceil(slice), light1, loss1);
    light = mix(light, light1, t);
    loss = mix(loss, loss1, t);
  }
  light *= range;
  throughput = max(vec3(0.0), 1.0 - loss * range);
}
`;

/**
 * Hillaire 大气散射主后处理片段着色器。
 *
 * 结合深度缓冲与场景颜色重建世界方向，合成天空/空气透视 LUT 或直接积分的大气散射、
 * 太阳圆盘、月盘/月面纹理与月夜辉光，并输出线性 HDR 颜色供色调映射阶段处理。
 */
export const hillaireFragmentShader = `${scatteringGLSL}
${aerialPerspectiveGLSL}
${LOG_DEPTH_GLSL}
uniform highp sampler2D colorTexture;
uniform highp sampler2D depthTexture;
uniform highp sampler2D u_skyView;
uniform float u_skyWeight;
uniform float u_orbitWeight;
uniform float u_starBrightness;
uniform bool u_drawSun;
uniform bool u_drawMoon;
uniform vec3 u_worldToAtmosphere;
${moonGLSL}
in vec2 v_textureCoordinates;

void main() {
  vec4 sceneColor = texture(colorTexture, v_textureCoordinates);
  vec3 eyeDirection = normalize(reconstructViewPosition(v_textureCoordinates, 0.0));
  vec3 scaledDirection = (czm_inverseViewRotation * eyeDirection) * u_worldToAtmosphere;
  vec3 ray = normalize(scaledDirection);
  vec3 sun = normalize(czm_sunDirectionWC * u_worldToAtmosphere);
  vec3 origin = czm_viewerPositionWC * u_worldToAtmosphere;
  float cameraRadius = length(origin);
  origin *= max(cameraRadius, GROUND + 0.001) / max(1.0, cameraRadius);

  vec2 atmosphere = sphereInterval(origin, ray, TOP);
  float start = max(0.0, atmosphere.x);
  float end = atmosphere.y;
  vec2 surface = sphereInterval(origin, ray, GROUND);
  bool hitsGround = surface.x >= 0.0 && surface.y >= surface.x;
  float depth = texture(depthTexture, v_textureCoordinates).r;
  bool hasGeometry = depth < 1.0;
  // 全程使用相机相对/大气空间坐标（不重建 ECEF 世界坐标），避免 float32 大数
  // 精度丢失；地平线用球面交点的 surface.x 钳制，不会因深度误差掉进地下。
  float depthEnd = 1e9;
  if (hasGeometry) {
    float distance = czm_reverseLogDepthDist(depth, czm_currentFrustum.x, czm_currentFrustum.y);
    depthEnd = distance * length(scaledDirection) / max(1e-5, -eyeDirection.z);
  }
  if (hitsGround) {
    end = min(end, surface.x);
    // Blend from the analytic ellipsoid to closer scene geometry. At orbital
    // distances a hard depth tolerance can jump kilometres between adjacent rays.
    float gap = max(0.0, surface.x - depthEnd);
    float tolerance = max(0.05, surface.x * 0.001);
    end = min(end, surface.x - gap * smoothstep(0.5 * tolerance, tolerance, gap));
  } else if (hasGeometry) {
    end = min(end, depthEnd);
  }
  end = max(0.0, end);

  vec3 transmittance = vec3(1.0);
  vec3 radiance = vec3(0.0);
  bool skyPixel = !hitsGround && !hasGeometry;
  float weight = skyPixel ? u_skyWeight : aerialWeight(end);
  if (weight > 0.0) {
    if (skyPixel) {
      vec3 up = normalize(origin);
      vec2 uv = viewUv(up, ray, sun, viewSplitAngle(length(origin), false));
      // Avoid filtering across the geometric horizon, where ground occludes the sky.
      float rowCount = float(textureSize(u_skyView, 0).y);
      uv.y = min(uv.y, (floor(rowCount * 0.5) - 1.0) / (rowCount - 1.0));
      radiance = texture(u_skyView, lutUv(u_skyView, uv)).rgb;
      transmittance = boundaryTransmittance(length(origin), dot(up, ray));
    } else {
      sampleAerial(origin, ray, sun, surface, atmosphere.y, end, radiance, transmittance);
    }
  }
  if (weight < 1.0) {
    vec3 directTrans;
    float samples = mix(40.0, 12.0, u_orbitWeight);
    vec3 directLight = integrate(origin, ray, sun, start, end, samples, directTrans);
    radiance = mix(directLight, radiance, weight);
    transmittance = mix(directTrans, transmittance, weight);
  }

  vec3 viewWC = normalize(czm_inverseViewRotation * eyeDirection);
  float pixelAngle = max(1e-4, max(length(dFdx(viewWC)), length(dFdy(viewWC))));
  float cosine = dot(ray, sun);
  vec3 background = pow(max(vec3(0.0), sceneColor.rgb), vec3(2.2));
  vec3 moonGlow = vec3(0.0);
  if (skyPixel) {
    // Fade stars as scattered sunlight brightens the sky. Keep the sun and moon independent.
    if (u_starBrightness >= 0.0) {
      float skyLuminance = 13.0 * dot(radiance, vec3(0.2126, 0.7152, 0.0722));
      background *= u_starBrightness * (1.0 - smoothstep(0.0001, 0.012, skyLuminance));
    }
    float sunEdge = max(1e-7, fwidth(cosine));
    if (u_drawSun) background += vec3(18.0 * smoothstep(0.999989 - sunEdge, 0.999989 + sunEdge, cosine));
    if (u_drawMoon) {
      float angle = atan(length(cross(viewWC, u_moonDirection)), dot(viewWC, u_moonDirection));
      background = lunarDisc(viewWC, czm_sunDirectionWC, angle, pixelAngle, background);
      moonGlow = lunarGlow(origin, ray, sun, angle, start, end);
    }
  }
  // 整球入镜时压低日照地表和空气散射的曝光，日月、星空保持独立亮度。
  if (u_orbitWeight > 0.0 && hitsGround && depthEnd >= start) {
    float daylight = max(0.0, dot(normalize(origin + ray * surface.x), sun));
    background *= mix(1.0, 0.08 + 0.18 * daylight, u_orbitWeight);
  }
  float airGain = mix(13.0, 1.35, u_orbitWeight);
  out_FragColor = vec4(background * transmittance + airGain * radiance + 0.25 * moonGlow, 1.0);
}
`;
