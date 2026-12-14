// ECEF disc projection and rough diffuse reflection match the core atmosphere stage.
// Only the atmospheric light path uses ellipsoid-scaled coordinates.

/**
 * 月球相关的 GLSL 片段：包含月盘投影、粗糙漫反射、月面纹理采样及月夜散射辉光函数。
 *
 * 依赖调用方在作用域内提供 `u_worldToAtmosphere`、`integrate`、`czm_sunDirectionWC` 等符号。
 */
export const moonGLSL = `
uniform vec3 u_moonDirection;
uniform mat3 u_moonFixedToECEFInv;
uniform float u_moonPhase;
uniform float u_moonRadius;
uniform float u_moonRadiance;
uniform vec3 u_moonTint;
uniform float u_moonSkyScale;
uniform bool u_hasMoonSurface;
uniform highp sampler2D u_moonSurface;

vec3 lunarDisc(vec3 view, vec3 sunlight, float angle, float pixelAngle, vec3 background) {
  float mask = 1.0 - smoothstep(u_moonRadius - pixelAngle, u_moonRadius, angle);
  if (mask <= 0.0) return background;
  // 手动模式下让光源在视线与屏幕右方向构成的平面内转动，盈月右亮，亏月左亮。
  if (u_moonPhase >= 0.0) {
    vec3 right = czm_inverseViewRotation[0];
    right = normalize(right - u_moonDirection * dot(right, u_moonDirection));
    float cycle = 2.0 * PI * u_moonPhase;
    sunlight = cos(cycle) * u_moonDirection + sin(cycle) * right;
  }
  vec3 offset = view * dot(view, u_moonDirection) - u_moonDirection;
  float radius = sin(u_moonRadius);
  float chord = sqrt(max(0.0, radius * radius - dot(offset, offset)));
  vec3 normal = (offset - view * chord) / radius;
  float nl = dot(normal, sunlight);
  float nv = dot(normal, -view);
  float s = dot(sunlight, -view) - nl * nv;
  float t = mix(1.0, max(max(nl, nv), 0.1), smoothstep(0.0, 0.1, s));
  float diffuse = max(nl, 0.0) * (0.2466 + 0.1314 * s / t);
  vec3 albedo = vec3(1.0);
  if (u_hasMoonSurface) {
    vec3 fixedNormal = u_moonFixedToECEFInv * normal;
    vec2 uv = vec2(atan(fixedNormal.y, -fixedNormal.x) / (2.0 * PI),
                   asin(clamp(fixedNormal.z, -1.0, 1.0)) / PI) + 0.5;
    albedo = textureLod(u_moonSurface, uv, 0.0).rgb;
  }
  // Hillaire uses normalized solar irradiance and linear HDR output.
  float power = 2.5e-6 * u_moonRadiance / (PI * u_moonRadius * u_moonRadius);
  return mix(background, albedo * u_moonTint * (diffuse * power), mask);
}

vec3 lunarGlow(vec3 origin, vec3 ray, vec3 sun, float angle, float start, float end) {
  if (u_moonSkyScale <= 0.0 || end <= start) return vec3(0.0);
  vec3 up = normalize(origin);
  vec3 moon = normalize(u_moonDirection * u_worldToAtmosphere);
  float night = 1.0 - smoothstep(-0.1045, -0.0175, dot(up, sun));
  float rise = smoothstep(-0.05, 0.02, dot(up, moon));
  if (night * rise <= 0.0) return vec3(0.0);
  float elongation = u_moonPhase < 0.0
    ? acos(clamp(dot(u_moonDirection, czm_sunDirectionWC), -1.0, 1.0))
    : 2.0 * PI * min(u_moonPhase, 1.0 - u_moonPhase);
  float phase = (sin(elongation) - elongation * cos(elongation)) / PI;
  float aureole = 1.0 + 15.0 * exp(-angle / 0.06);
  vec3 throughput;
  vec3 glow = integrate(origin, ray, moon, start, end, 16.0, throughput);
  return glow * (2.5e-6 * u_moonSkyScale * night * rise * phase * aureole);
}
`;
