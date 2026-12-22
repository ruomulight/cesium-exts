import { cloudAerialGLSL, shared } from "./common";

/** 在云壳有效区间内前向积分。输出预乘辐射和不透明度，透明处不覆盖原场景。 */
export const cloudMarchShader = `${shared}
${cloudAerialGLSL}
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
  float pixels = length((uv - v_textureCoordinates) * vec2(textureSize(u_history, 0)));
  float moving = max(smoothstep(0.0003, 0.015, motion), smoothstep(0.1, 2.0, pixels));
  float confidence = (1.0 - smoothstep(0.01, 0.12, motion)) *
    (1.0 - moving * smoothstep(0.12, 0.48, abs(current.a - old.a)));
  vec3 limit = 0.15 + current.rgb * 0.5;
  old.rgb = mix(old.rgb, clamp(old.rgb, current.rgb - limit, current.rgb + limit), moving);
  return mix(current, old, mix(0.88, 0.62, moving) * confidence);
}
#endif

float phaseHG(float cosine, float g) {
  return (1.0 - g*g) / pow(1.0 + g*g - 2.0*g*cosine, 1.5);
}

// 从当前采样点开始，以递增步长估计到太阳的消光。局部切平面上近似高度。
float sunDepth(vec3 p, vec3 sun, CloudLayer layer, float distanceKm, float h, float cosine, float density) {
  // 远景已滤去小云团，沿太阳方向用剩余云厚近似光程，避免重复采样平均密度。
  float remaining = (layer.ceiling - h) * (u_top - u_bottom);
  float column = density * min(4.0, 0.65 * remaining / max(0.05, cosine));
  if (distanceKm >= 450.0) return column * u_density * EXTINCTION;

  float depth = 0.035 * density;
  float stepKm = 0.14;
  float offset = 0.035;
  float slope = cosine / (u_top - u_bottom);
  for (int i = 0; i < 4; ++i) {
    float s = offset + 0.42 * stepKm;
    float sampleHeight = h + s * slope;
    if (sampleHeight >= layer.ceiling || sampleHeight <= 0.0) break;
    depth += stepKm * layerDensity(p + sun * s, sampleHeight, layer, distanceKm, false);
    if (depth * u_density > 1.7) break;
    offset += stepKm;
    stepKm *= 2.65;
  }
  return mix(depth, column, smoothstep(120.0, 450.0, distanceKm)) * u_density * EXTINCTION;
}

vec3 cloudLight(vec3 p, vec3 sun, CloudLayer layer, float radius, float distanceKm, float phase, float density) {
  float height = radius - GROUND;
  float cosine = dot(p, sun) / radius;
  float h = (height - u_bottom) / (u_top - u_bottom);
  vec3 sunlight = sunTransmittance(radius, cosine);
  vec3 sky = multipleScattering(height, cosine);
  float day = smoothstep(-0.12, 0.28, cosine);
  float t = h / layer.ceiling;
  vec3 ambient = (vec3(0.0015, 0.0025, 0.005) + day * vec3(0.078, 0.135, 0.265) + 1.65 * sky)
    * (0.33 + 1.12 * t);
  if (max(sunlight.r, sunlight.b) < 0.001) return ambient;
  float tau = sunDepth(p, sun, layer, distanceKm, h, cosine, density);
  // 多次散射逐阶趋向各向同性。让透光的云缘和厚云底保留不同的天空补光。
  float direct = phase * exp(-1.55 * tau);
  float multiple = 0.41 * mix(1.0, phase, 0.12) * exp(-0.56 * tau) + 0.22 * exp(-0.115 * tau);
  float powder = 1.0 - 0.74 * exp(-density * 5.0);
  float occlusion = exp(-0.31 * tau);
  return ambient * (0.44 + 0.56 * occlusion) + sunlight * (direct + multiple) * powder * 2.35;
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
  // 近景用逐渐加大的间距。掠射时让额外光程集中在末端，避免出口距离的剧变影响近景。
  float bias = smoothstep(6.0, 35.0, span) * (1.0 - smoothstep(20.0, 130.0, start));
  float farSpan = max(0.0, span - 52.0) * bias;
  float curvedSpan = max(0.0, span - 4.0) * bias - farSpan;
  float linearSpan = span - curvedSpan - farSpan;
  vec3 origin = u_wind * view.origin;
  vec3 direction = u_wind * view.direction;
  vec3 sun = u_wind * view.sun;
  vec3 middle = origin + direction * (start + 0.5 * span);
  // 短射线在端点间插值，省去每步的经纬度转换。长射线和极区逐点计算。
  float weatherWeight = smoothstep(0.2, 0.35, weatherSpan(middle, span));
  vec3 firstWeather = vec3(0.0), lastWeather = vec3(0.0);
  if (weatherWeight < 1.0) {
    firstWeather = weatherAt(origin + direction * start);
    lastWeather = weatherAt(origin + direction * end);
  }
  float previous = start;
  float index = 0.0;
  float stride = 1.0;
  float lightEnd = -1.0;
  vec3 light = vec3(0.0);
  for (int i = 0; i < 128; ++i) {
    if (index >= count || accum.throughput < 0.01) break;
    index += stride;
    float t = min(1.0, index / count);
    float t3 = t*t*t;
    float t6 = t3*t3;
    float next = start + linearSpan * t + curvedSpan * t3 + farSpan * t6*t6;
    float distanceKm = mix(previous, next, jitter);
    vec3 p = origin + direction * distanceKm;
    vec3 weather = mix(firstWeather, lastWeather, (distanceKm - start) / span);
    if (weatherWeight > 0.0) weather = mix(weather, weatherAt(p), weatherWeight);
    // 步长过大时滤去小于采样间隔的细节，避免掠射角方向的走样。
    float stepKm = next - previous;
    float footprint = max(distanceKm, min(100.0, 30.0 * stepKm));
    float radius = length(p);
    float h = (radius - GROUND - u_bottom) / (u_top - u_bottom);
    CloudLayer layer = cloudLayer(p, weather, footprint);
    float density = layerDensity(p, h, layer, footprint, true);
    if (density > 0.001) {
      float opacity = 1.0 - exp(-EXTINCTION * u_density * density * stepKm);
      float weight = opacity * accum.throughput;
      // 消光逐步积分。同一云团内相邻的短步共用一次入射光估计，穿过空隙后重新计算。
      if (distanceKm > lightEnd) {
        light = cloudLight(p, sun, layer, radius, footprint, phase, density);
        lightEnd = distanceKm + min(0.125, 0.04 * (u_top - u_bottom));
      }
      accum.light += weight * light;
      accum.distanceSum += weight * distanceKm;
      accum.throughput *= 1.0 - opacity;
    } else {
      lightEnd = -1.0;
    }
    // 未命中时合并接下来的两步，仍按实际光程积分，避免漏掉稀薄云层。
    stride = density == 0.0 ? 2.0 - smoothstep(0.07, 0.14, stepKm / stride) : 1.0;
    previous = next;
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
  float phase = mix(phaseHG(cosine, -0.23), phaseHG(cosine, 0.72), 0.74);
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
  vec3 transmittance;
  vec3 aerial = cloudAerial(view.origin, view.direction, view.sun, cloudDistance, transmittance);
  out_FragColor = vec4(accum.light * transmittance + opacity * 13.0 * aerial, opacity);
  #ifdef CLOUD_HISTORY
  out_FragColor = temporalCloud(out_FragColor, view.direction, cloudDistance);
  #endif
}
`;
