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

/** 空气透视体积 LUT 在竖直图集中打包的深度切片数量。 */
export const AP_SLICES = 32;
/** 空气透视 LUT 覆盖的最远距离（千米）。 */
export const AP_RANGE_KM = 128;

export const scatteringGLSL = `
uniform highp sampler2D u_transmittance;
uniform highp sampler2D u_multipleScattering;
uniform bool u_useMultipleScattering;
const float GROUND = ${GROUND_RADIUS}.0;
const float TOP = ${TOP_RADIUS}.0;
const float HORIZON = ${HORIZON_DISTANCE};
const float AP_RANGE = ${AP_RANGE_KM}.0;
const float AP_LAST = ${AP_SLICES - 1}.0;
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

// 天空表以地平线分界。空气透视表只把能在覆盖范围内到达地表的方向分给地表半区。
float viewSplitAngle(float radius, bool aerial) {
  float rho2 = max(0.0, (radius - GROUND) * (radius + GROUND));
  float projection = sqrt(rho2);
  if (aerial && projection > AP_RANGE) projection = 0.5 * (rho2 / AP_RANGE + AP_RANGE);
  return acos(clamp(-projection / radius, -1.0, 1.0));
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
      float stepLength = next - previous;
      vec3 tau = extinction * stepLength;
      vec3 segment = exp(-tau);
      vec3 source = sunTransmittance(radius, sunCosine) * (rayleigh * phaseR + mie * phaseM) +
        multipleScattering(height, sunCosine) * (rayleigh + mie);
      vec3 weight = mix((1.0 - segment) / max(extinction, vec3(1e-12)),
        stepLength * (1.0 - 0.5 * tau), lessThan(tau, vec3(0.001)));
      radiance += transmittance * source * weight;
      transmittance *= segment;
      previous = next;
    }
  }

  return radiance;
}
`;
