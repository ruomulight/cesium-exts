import { LOG_DEPTH_GLSL } from "../../../shared/logDepth";
import {
  GROUND_RADIUS,
  HORIZON_DISTANCE,
  MIE_EXTINCTION,
  MIE_SCATTERING,
  OZONE,
  RAYLEIGH,
  SUN_ANGULAR_RADIUS,
  TOP_RADIUS
} from "../atmosphereMedium";
import { moonGLSL } from "./moon";

const scatteringGLSL = `
uniform highp sampler2D u_transmittance;
uniform highp sampler2D u_multipleScattering;
uniform bool u_useMultipleScattering;
const float GROUND = ${GROUND_RADIUS}.0;
const float TOP = ${TOP_RADIUS}.0;
const float HORIZON = ${HORIZON_DISTANCE};
const float PI = 3.14159265359;
const vec3 RAYLEIGH = vec3(${RAYLEIGH.join(", ")});
const vec3 OZONE = vec3(${OZONE.join(", ")});

vec2 sphereInterval(vec3 origin, vec3 ray, float sphereRadius) {
  float b = dot(origin, ray);
  float radius = length(origin);
  float impact = length(cross(origin, ray));
  float discriminant = (sphereRadius - impact) * (sphereRadius + impact);
  if (discriminant < 0.0) return vec2(1.0, -1.0);
  float root = sqrt(discriminant);
  float farRoot = -b + root;
  float nearRoot = b < 0.0 ? (radius - sphereRadius) * (radius + sphereRadius) / max(1e-8, farRoot) : -b - root;
  return vec2(nearRoot, farRoot);
}

vec2 lutUv(highp sampler2D lut, vec2 uv) {
  vec2 size = vec2(textureSize(lut, 0));
  return (clamp(uv, 0.0, 1.0) * (size - 1.0) + 0.5) / size;
}

vec3 boundaryTransmittance(float radius, float cosine) {
  float rho = sqrt(max(0.0, (radius - GROUND) * (radius + GROUND)));
  float b = max(-rho, radius * cosine);
  float minimum = TOP - radius;
  float distance = -b + sqrt(max(0.0, b * b + minimum * (TOP + radius)));
  vec2 uv = vec2((distance - minimum) / (rho + HORIZON - minimum), rho / HORIZON);
  vec3 encoded = texture(u_transmittance, lutUv(u_transmittance, uv)).rgb;
  return encoded * encoded;
}

vec3 sunTransmittance(float radius, float cosine) {
  float horizon = -sqrt(max(0.0, (radius - GROUND) * (radius + GROUND))) / radius;
  float disk = ${SUN_ANGULAR_RADIUS} * GROUND / radius;
  float visible = smoothstep(horizon - disk, horizon + disk, cosine);
  return visible * boundaryTransmittance(radius, cosine);
}

vec3 multipleScattering(float height, float sunCosine) {
  if (!u_useMultipleScattering) return vec3(0.0);
  vec2 uv = vec2(sunCosine * 0.5 + 0.5, height / (TOP - GROUND));
  vec3 encoded = texture(u_multipleScattering, lutUv(u_multipleScattering, uv)).rgb;
  return encoded * encoded;
}


float horizonAngle(float radius) {
  float rho = sqrt(max(0.0, (radius - GROUND) * (radius + GROUND)));
  return acos(clamp(-rho / radius, -1.0, 1.0));
}

// Relative solar azimuth and a quadratic zenith mapping concentrate detail at the horizon.
vec2 viewUv(vec3 up, vec3 ray, vec3 sun, float horizon) {
  float zenith = acos(clamp(dot(up, ray), -1.0, 1.0));
  vec3 horizontalRay = ray - up * dot(up, ray);
  vec3 horizontalSun = sun - up * dot(up, sun);
  float azimuth = dot(horizontalRay, horizontalSun) / max(1e-8, length(horizontalRay) * length(horizontalSun));
  float signedZenith = zenith - horizon;
  return vec2(sqrt(clamp(0.5 - 0.5 * azimuth, 0.0, 1.0)),
    0.5 + 0.5 * sign(signedZenith) * sqrt(abs(signedZenith) / (signedZenith > 0.0 ? PI - horizon : horizon)));
}

vec3 integrate(vec3 origin, vec3 ray, vec3 sun, float start, float end, float maxSamples,
               out vec3 transmittance) {
  float cosine = dot(ray, sun);
  float cosineSquared = cosine * cosine;
  float phaseR = 3.0 * (1.0 + cosineSquared) / (16.0 * PI);
  const float g = 0.8;
  float phaseM = 3.0 * (1.0 - g * g) * (1.0 + cosineSquared) /
    (8.0 * PI * (2.0 + g * g) * pow(max(0.001, 1.0 + g * g - 2.0 * g * cosine), 1.5));
  transmittance = vec3(1.0);
  vec3 radiance = vec3(0.0);

  if (end > start) {
    float pathLength = end - start;
    float sampleCount = mix(8.0, maxSamples, clamp(pathLength / 120.0, 0.0, 1.0));
    vec3 entry = origin + ray * start;
    // Concentrate samples at the densest point, including tangent rays from orbit.
    // Signed square-root distance gives the same distribution on either side of it.
    float closest = clamp(-dot(entry, ray), 0.0, pathLength);
    float first = -sqrt(closest);
    float last = sqrt(pathLength - closest);
    float previous = 0.0;
    for (int i = 0; float(i) < sampleCount; ++i) {
      float fraction = min(float(i + 1) / sampleCount, 1.0);
      float s = mix(first, last, fraction);
      float next = fraction == 1.0 ? pathLength : clamp(closest + s * abs(s), previous, pathLength);
      vec3 samplePosition = entry + ray * (0.5 * (previous + next));
      float radius = clamp(length(samplePosition), GROUND, TOP);
      float height = radius - GROUND;
      float sunCosine = dot(samplePosition, sun) / radius;
      vec3 rayleigh = RAYLEIGH * exp(-height / 8.0);
      float mieDensity = exp(-height / 1.2);
      float mie = ${MIE_SCATTERING} * mieDensity;
      vec3 extinction = rayleigh + ${MIE_EXTINCTION} * mieDensity +
        OZONE * max(0.0, 1.0 - abs(height - 25.0) / 15.0);
      vec3 segment = exp(-extinction * (next - previous));
      vec3 source = sunTransmittance(radius, sunCosine) * (rayleigh * phaseR + mie * phaseM) +
        multipleScattering(height, sunCosine) * (rayleigh + mie);
      vec3 tau = extinction * (next - previous);
      vec3 weight = mix((1.0 - segment) / max(extinction, vec3(1e-12)),
        (next - previous) * (1.0 - 0.5 * tau), lessThan(tau, vec3(0.001)));
      radiance += transmittance * source * weight;
      transmittance *= segment;
      previous = next;
    }
  }

  return radiance;
}
`;

// Pack depth planes in a vertical atlas. Each plane is filtered within its own texel centers.

/** 空气透视体积 LUT 在竖直图集中打包的深度切片数量。 */
export const AP_SLICES = 32;
/** 空气透视 LUT 覆盖的最远距离（千米）。 */
export const AP_RANGE_KM = 128;

/**
 * 构建用于 GPU 烘焙视域 LUT 的片段着色器。
 *
 * 天空视域模式输出每个天顶/方位角方向的散射辐射；体积（空气透视）模式额外按深度切片积分，
 * 并在每个切片末尾追加一列与太阳方位无关的透射率。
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
  vec2 pixel = gl_FragCoord.xy - 0.5;
  float slice = floor(pixel.y / u_planeSize.y);
  vec2 uv = vec2(min(pixel.x, u_planeSize.x - 1.0), mod(pixel.y, u_planeSize.y)) / (u_planeSize - 1.0);
  float horizon = horizonAngle(u_radius);
  float y = uv.y * 2.0 - 1.0;
  float zenith = horizon + y * abs(y) * (y > 0.0 ? PI - horizon : horizon);
  float cosAzimuth = 1.0 - 2.0 * uv.x * uv.x;
  vec3 ray = vec3(sin(zenith) * cosAzimuth, sin(zenith) * sqrt(max(0.0, 1.0 - cosAzimuth * cosAzimuth)), cos(zenith));
  vec3 sun = vec3(sqrt(max(0.0, 1.0 - u_solarCosine * u_solarCosine)), 0.0, u_solarCosine);
  vec3 origin = vec3(0.0, 0.0, u_radius);
  float end = sphereInterval(origin, ray, TOP).y;
  vec2 ground = sphereInterval(origin, ray, GROUND);
  if (ground.x >= 0.0 && ground.y >= ground.x) end = min(end, ground.x);
  ${volume ? `end = min(end, ${AP_RANGE_KM}.0 * pow(slice / ${AP_SLICES - 1}.0, 2.0));` : ""}
  vec3 throughput;
  vec3 light = integrate(origin, ray, sun, 0.0, end, u_maxSamples, throughput);
  // Extinction is independent of solar azimuth. One extra column per slice
  // stores RGB transmittance for every zenith angle, including at sunset.
  out_FragColor = vec4(${volume ? "pixel.x >= u_planeSize.x ? throughput : light" : "light"}, 1.0);
}`;
}

/**
 * Hillaire 大气散射主后处理片段着色器。
 *
 * 结合深度缓冲与场景颜色重建世界方向，合成天空/空气透视 LUT 或直接积分的大气散射、
 * 太阳圆盘、月盘/月面纹理与月夜辉光，并输出线性 HDR 颜色供色调映射阶段处理。
 */
export const hillaireFragmentShader = `${scatteringGLSL}
${LOG_DEPTH_GLSL}
uniform highp sampler2D colorTexture;
uniform highp sampler2D depthTexture;
uniform highp sampler2D u_skyView;
uniform highp sampler2D u_aerialView;
uniform float u_skyWeight;
uniform float u_aerialWeight;
uniform float u_starBrightness;
uniform bool u_drawSun;
uniform bool u_drawMoon;
uniform vec3 u_worldToAtmosphere;
${moonGLSL}
in vec2 v_textureCoordinates;

void aerialSlice(vec2 uv, float slice, out vec3 light, out vec3 throughput) {
  vec2 size = vec2(textureSize(u_aerialView, 0));
  float height = size.y / ${AP_SLICES}.0;
  vec2 pixel = clamp(uv, 0.0, 1.0) * vec2(size.x - 2.0, height - 1.0) + 0.5;
  pixel.y += slice * height;
  light = texture(u_aerialView, pixel / size).rgb;
  throughput = texture(u_aerialView, vec2(size.x - 0.5, pixel.y) / size).rgb;
}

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
  float weight = skyPixel ? u_skyWeight : u_aerialWeight;
  if (!skyPixel && end > ${AP_RANGE_KM}.0) weight = 0.0;
  if (weight > 0.0) {
    vec3 up = normalize(origin);
    vec2 uv = viewUv(up, ray, sun, horizonAngle(length(origin)));
    if (skyPixel) {
      // Avoid filtering across the geometric horizon, where ground occludes the sky.
      float rowCount = float(textureSize(u_skyView, 0).y);
      uv.y = min(uv.y, (floor(rowCount * 0.5) - 1.0) / (rowCount - 1.0));
      radiance = texture(u_skyView, lutUv(u_skyView, uv)).rgb;
      transmittance = boundaryTransmittance(length(origin), dot(up, ray));
    } else {
      float slice = sqrt(end / ${AP_RANGE_KM}.0) * ${AP_SLICES - 1}.0;
      vec3 light0, light1, trans0, trans1;
      aerialSlice(uv, floor(slice), light0, trans0);
      aerialSlice(uv, ceil(slice), light1, trans1);
      radiance = mix(light0, light1, fract(slice));
      transmittance = mix(trans0, trans1, fract(slice));
      // Match the direct path continuously across the last two depth planes.
      weight *= 1.0 - smoothstep(${AP_SLICES - 3}.0, ${AP_SLICES - 1}.0, slice);
    }
  }
  if (weight < 1.0) {
    vec3 directTrans;
    vec3 directLight = integrate(origin, ray, sun, start, end, 40.0, directTrans);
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
  // Lunar scattering is already exposure-scaled, independent of the solar sky gain.
  out_FragColor = vec4(background * transmittance + 13.0 * radiance + 0.25 * moonGlow, 1.0);
}
`;
