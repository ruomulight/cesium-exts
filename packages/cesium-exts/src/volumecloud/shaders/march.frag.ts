import { shared } from "./common";

/** 在云壳有效区间内前向积分。输出预乘辐射和不透明度，透明处不覆盖原场景。 */
export const cloudMarchShader = `${shared}
uniform float u_maxSteps;

#ifdef CLOUD_HISTORY
uniform highp sampler2D u_history;
uniform bool u_historyValid;
uniform vec3 u_cameraOffset;
uniform mat4 u_previousProjection;
uniform float u_frameJitter;

vec4 temporalCloud(vec4 current, vec3 direction, float distanceKm) {
  if (!u_historyValid) return current;
  vec3 previous = u_cameraOffset + u_wind * direction * distanceKm;
  vec4 clip = u_previousProjection * vec4(previous, 0.0);
  if (clip.w <= 0.0 || any(greaterThanEqual(abs(clip.xy), vec2(clip.w)))) return current;
  vec2 uv = clip.xy / clip.w * 0.5 + 0.5;
  uv -= depthCenter(v_textureCoordinates) - v_textureCoordinates;
  vec4 old = textureLod(u_history, uv, 0.0);
  // 削弱大视差、遮挡变化及亮度突变处的历史，避免快速穿云时出现拖影。
  float motion = length(u_cameraOffset) / max(0.05, distanceKm);
  float moving = smoothstep(0.0003, 0.015, motion);
  float confidence = (1.0 - smoothstep(0.01, 0.12, motion)) *
    (1.0 - moving * smoothstep(0.18, 0.55, abs(current.a - old.a)));
  vec3 limit = 0.15 + current.rgb * 0.5;
  old.rgb = mix(old.rgb, clamp(old.rgb, current.rgb - limit, current.rgb + limit), moving);
  return mix(current, old, 0.88 * confidence);
}
#endif

float phaseHG(float cosine, float g) {
  return (1.0 - g*g) / pow(1.0 + g*g - 2.0*g*cosine, 1.5);
}

// 沿太阳方向以递增的步长估计光学厚度。只有近景头两个采样保留细节侵蚀。
float sunDepth(vec3 p, vec3 sun, vec3 weather, float distanceKm) {
  float depth = 0.0;
  float stepKm = 0.16;
  float offset = 0.0;
  for (int i = 0; i < 5; ++i) {
    if (i >= 2 && distanceKm > 100.0) break;
    vec3 samplePoint = p + sun * (offset + 0.5 * stepKm);
    if (length(samplePoint) > GROUND + u_top) break;
    depth += stepKm * cloudDensity(samplePoint, weather, distanceKm, i < 2 && distanceKm < 15.0);
    offset += stepKm;
    stepKm *= 1.9;
  }
  return depth * u_density * 7.0;
}

vec3 cloudLight(vec3 p, vec3 sun, vec3 weather, float distanceKm, float phase, float density) {
  float radius = length(p);
  float height = radius - GROUND;
  float cosine = dot(p, sun) / radius;
  float h = (height - u_bottom) / (u_top - u_bottom);
  vec3 sunlight = sunTransmittance(radius, cosine);
  vec3 sky = multipleScattering(height, cosine);
  float day = smoothstep(-0.12, 0.28, cosine);
  vec3 ambient = (vec3(0.0015, 0.0025, 0.005) + day * vec3(0.105, 0.155, 0.24) + 2.5 * sky)
    * (0.42 + 0.95 * h);
  if (max(sunlight.r, sunlight.b) < 0.001) return ambient;
  float tau = sunDepth(p, sun, weather, distanceKm);
  // 单次散射保留前后向相函数，多次散射近似逐阶降低消光与方向性。
  float direct = phase * exp(-tau);
  float multiple = 0.42 * mix(1.0, phase, 0.25) * exp(-0.39 * tau) + 0.18 * exp(-0.12 * tau);
  float powder = 1.0 - 0.36 * exp(-density * 8.0);
  return ambient + sunlight * (direct + multiple) * powder * (1.85 - 0.6 * weather.b);
}

struct CloudIntegral {
  vec3 light;
  float throughput;
  float distanceSum;
};

void marchSegment(CloudRay view, float start, float end, float jitter, float phase, inout CloudIntegral accum) {
  if (end <= start || accum.throughput < 0.01) return;
  float budget = mix(u_maxSteps, min(u_maxSteps, 24.0), smoothstep(10.0, 160.0, start));
  budget = mix(budget, 6.0, smoothstep(180.0, 1100.0, start));
  float span = end - start;
  float count = ceil(min(budget, max(6.0, span / 0.055)));
  // 接近水平的长射线优先采样相机附近。远处和空区域使用大步长。
  float bias = 0.96 * smoothstep(5.0, 45.0, span);
  vec3 origin = u_wind * view.origin;
  vec3 direction = u_wind * view.direction;
  vec3 sun = u_wind * view.sun;
  float previous = start;
  float index = 0.0;
  for (int i = 0; i < 128; ++i) {
    if (index >= count || accum.throughput < 0.01) break;
    float t = min(1.0, (index + 1.0) / count);
    float next = start + span * mix(t, t*t*t, bias);
    float distanceKm = mix(previous, next, jitter);
    vec3 p = origin + direction * distanceKm;
    vec3 weather = weatherAt(p);
    // 步长过大时滤去小于采样间隔的细节，避免掠射角方向的走样。
    float density = cloudDensity(p, weather, max(distanceKm, 48.0 * (next - previous)), true);
    if (density > 0.001) {
      float opacity = 1.0 - exp(-7.0 * u_density * density * (next - previous));
      float weight = opacity * accum.throughput;
      accum.light += weight * cloudLight(p, sun, weather, distanceKm, phase, density);
      accum.distanceSum += weight * distanceKm;
      accum.throughput *= 1.0 - opacity;
    }
    previous = next;
    index += 1.0;
    if (weather.r < 0.04 && index < count && span / count < 0.18) {
      index += 1.0;
      t = min(1.0, index / count);
      previous = start + span * mix(t, t*t*t, bias);
    }
  }
}

void main() {
  out_FragColor = vec4(0.0);
  if (!u_enabled) return;
  CloudRay view = viewRay(v_textureCoordinates);
  vec2 outer = sphereInterval(view.origin, view.direction, GROUND + u_top);
  float start = max(0.0, outer.x);
  float end = min(view.end, outer.y);
  if (end <= start) return;
  vec2 inner = sphereInterval(view.origin, view.direction, GROUND + u_bottom);
  if (inner.x <= start && inner.y >= end) return;
  float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  #ifdef CLOUD_HISTORY
  jitter = u_historyValid ? fract(jitter + u_frameJitter) : mix(0.5, jitter, 0.45);
  #else
  jitter = mix(0.5, jitter, 0.45);
  #endif
  float cosine = clamp(dot(view.direction, view.sun), -1.0, 1.0);
  float phase = mix(phaseHG(cosine, -0.27), phaseHG(cosine, 0.67), 0.72);
  CloudIntegral accum = CloudIntegral(vec3(0.0), 1.0, 0.0);
  // 外壳区间扣除内壳。掠地平线时可同时看到近侧和远侧云层。
  if (inner.y > inner.x) {
    marchSegment(view, start, min(end, inner.x), jitter, phase, accum);
    marchSegment(view, max(start, inner.y), end, jitter, phase, accum);
  } else {
    marchSegment(view, start, end, jitter, phase, accum);
  }
  float opacity = 1.0 - accum.throughput;
  if (opacity < 0.0001) {
    // 薄云可能被当前抖动序列漏采，保留上一帧的贡献并逐帧衰减。
    #ifdef CLOUD_HISTORY
    float entry = inner.x <= start ? max(start, inner.y) : start;
    out_FragColor = temporalCloud(vec4(0.0), view.direction, max(0.05, entry));
    #endif
    return;
  }

  // 以消光加权平均距离为代表点，只积分相机到云之间的大气。太空段不产生散射。
  float cloudDistance = accum.distanceSum / opacity;
  float entry = max(0.0, sphereInterval(view.origin, view.direction, TOP).x);
  vec3 transmittance;
  vec3 aerial = integrate(view.origin, view.direction, view.sun, entry, cloudDistance, 12.0, transmittance);
  out_FragColor = vec4(accum.light * transmittance + opacity * 13.0 * aerial, opacity);
  #ifdef CLOUD_HISTORY
  out_FragColor = temporalCloud(out_FragColor, view.direction, cloudDistance);
  #endif
}
`;
