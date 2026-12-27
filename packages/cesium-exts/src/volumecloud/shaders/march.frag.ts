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
  float motion = length(u_cameraOffset) / max(0.05, distanceKm);
  vec2 size = vec2(textureSize(u_history, 0));
  float pixels = length((uv - v_textureCoordinates) * size);
  // 空射线只有云壳入口距离，仅在亚像素运动时补偿漏采。薄云边缘逐渐恢复历史权重。
  float edgeRejection = 0.0;
  if (current.a < 0.1) {
    // 单独估算平移视差，以免转动抵消屏幕位移。
    float parallax = motion * 0.5 * czm_projection[1][1] * size.y;
    float displacement = max(pixels, parallax);
    edgeRejection = (1.0 - smoothstep(0.0, 0.1, current.a)) * smoothstep(0.1, 1.0, displacement);
    if (edgeRejection >= 1.0) return current;
  }

  // 逆光时相近的不透明度也可能对应明暗不同的云面。统一衰减预乘颜色和不透明度，避免偏色。
  vec4 old = textureLod(u_history, uv, 0.0);
  const vec3 luma = vec3(0.2126, 0.7152, 0.0722);
  float y = dot(current.rgb, luma);
  float oldY = dot(old.rgb, luma);
  float contrast = abs(y - oldY) / (0.05 + max(y, oldY));
  float mismatch = max(smoothstep(0.12, 0.48, abs(current.a - old.a)), smoothstep(0.25, 0.8, contrast));
  float moving = max(smoothstep(0.0003, 0.015, motion), smoothstep(0.1, 2.0, pixels));
  float confidence = (1.0 - smoothstep(0.01, 0.12, motion)) * (1.0 - max(edgeRejection, moving * mismatch));
  return mix(current, old, mix(0.88, 0.62, moving) * confidence);
}
#endif

float phaseHG(float cosine, float g) {
  return (1.0 - g*g) / pow(1.0 + g*g - 2.0*g*cosine, 1.5);
}

// Michelic §5 的六点太阳射线。靠近日照面用短步，最后一步裁到局部云层边界。
float sunDepth(vec3 p, vec3 sun, CloudLayer layer, float footprint, float h, float cosine, float density) {
  float thickness = u_top - u_bottom;
  float remaining = (cosine >= 0.0 ? layer.ceiling - h : h) * thickness;
  float exitKm = remaining / max(0.001, abs(cosine));
  float column = density * min(5.0, 0.65 * exitKm);
  float extinction = u_density * EXTINCTION;
  if (footprint >= 1.25) return column * extinction;

  float stepKm = min(0.085, 0.04 * thickness * layer.ceiling);
  float offset = min(0.25 * stepKm, exitKm);
  float depth = offset * density;
  for (int i = 0; i < 6; ++i) {
    if (offset >= exitKm || depth * extinction > 18.0) break;
    stepKm = min(stepKm, exitKm - offset);
    float s = offset + 0.5 * stepKm;
    float d = layerDensity(p + sun * s, h + s * cosine / thickness, layer, footprint, false);
    depth += stepKm * max(0.0, d);
    offset += stepKm;
    stepKm *= 2.15;
  }
  return mix(depth, column, smoothstep(0.35, 1.25, footprint)) * extinction;
}

vec3 cloudLight(vec3 p, vec3 sun, CloudLayer layer, float radius, float footprint, vec3 phases, float density) {
  float height = radius - GROUND;
  float cosine = dot(p, sun) / radius;
  float h = (height - u_bottom) / (u_top - u_bottom);
  vec3 sunlight = sunTransmittance(radius, cosine);
  vec3 sky = multipleScattering(height, cosine);
  float day = smoothstep(-0.12, 0.28, cosine);
  float t = h / layer.ceiling;
  vec3 ambient = (vec3(0.0015, 0.0025, 0.005) + day * vec3(0.09, 0.15, 0.28) + 1.65 * sky)
    * (0.42 + 1.05 * t);
  if (max(sunlight.r, sunlight.b) < 0.001) return ambient;
  float tau = sunDepth(p, sun, layer, footprint, h, cosine, density);
  // Skybolt 的三阶多次散射，复用同一条光路，逐阶降低消光、反照率和方向性。
  float scattered = dot(phases, exp(-tau * vec3(1.0, 0.5, 0.25)));
  float powder = 1.0 - 0.65 * exp(-density * 5.5);
  float diffuse = 1.0 / (1.0 + tau);
  return ambient * (0.58 + 0.42 * diffuse) + sunlight * (1.78 * scattered * powder + 0.14 * diffuse);
}

// 每段使用整条射线的前向透射率加权。背景已经过大气处理，只需补回各段遮住的前景空气。
struct CloudSlice {
  vec3 light;
  float opacity;
  float distanceSum;
};

void addSample(inout CloudSlice slice, vec3 light, float weight, float distanceKm) {
  slice.light += weight * light;
  slice.opacity += weight;
  slice.distanceSum += weight * distanceKm;
}

vec3 aerialSliceLight(CloudRay view, CloudSlice slice) {
  if (slice.opacity <= 0.0) return vec3(0.0);
  float distanceKm = slice.distanceSum / slice.opacity;
  vec3 transmittance;
  vec3 aerial = cloudAerial(view.origin, view.direction, view.sun, distanceKm, transmittance);
  // 低空散射光也会被上方大范围云层遮挡。大气外的真空段不参与估算。
  vec3 middle = view.origin + view.direction * (0.5 * distanceKm);
  if (u_shadow > 0.0 && length(middle) < GROUND + u_top) {
    float below = 1.0 - smoothstep(u_bottom, u_top, length(middle) - GROUND);
    float cover = globalCover(weatherAt(u_wind * middle));
    aerial *= 1.0 - 0.55 * u_shadow * below * cover * (1.0 - exp(-u_density * 2.0));
  }
  return slice.light * transmittance + 13.0 * slice.opacity * aerial;
}

struct CloudIntegral {
  CloudSlice front;
  CloudSlice back;
  float split;
  float throughput;
};

void marchSegment(CloudRay view, float start, float end, float jitter, vec3 phases, inout CloudIntegral accum) {
  if (end <= start || accum.throughput < MIN_TRANSMITTANCE) return;
  if (accum.front.opacity > 0.0) accum.split = start;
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
  float pixelAngle = 2.0 / (czm_projection[1][1] * czm_viewport.w);
  float index = 0.0;
  float stride = 1.0;
  // 空区只合并完整的采样区间。小数步的偏移会累积到后续云体，在云底形成横纹。
  // 用与 4 互质的倍数打散跳步阈值，保留 2×2 像素内的四个分层样本。
  float skipThreshold = mix(0.07, 0.14, fract(7.0 * jitter));
  float lightEnd = -1.0;
  // 抖动复用距离，避免步长跨过固定阈值时整行像素同时改变采样频率。
  float reuse = min(mix(0.055, 0.165, jitter), 0.04 * (u_top - u_bottom));
  vec3 light = vec3(0.0);
  for (int i = 0; i < 128; ++i) {
    if (index >= count || accum.throughput < MIN_TRANSMITTANCE) break;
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
    float footprint = max(distanceKm * pixelAngle, min(0.30, 0.15 * stepKm));
    float radius = length(p);
    float h = (radius - GROUND - u_bottom) / (u_top - u_bottom);
    CloudLayer layer = cloudLayer(p, weather, footprint);
    float density = layerDensity(p, h, layer, footprint, true);
    if (density > 0.001) {
      float opacity = 1.0 - exp(-EXTINCTION * u_density * density * stepKm);
      float weight = opacity * accum.throughput;
      // 消光逐步积分。同一云团内相邻的短步共用一次入射光估计，穿过空隙后重新计算。
      if (distanceKm > lightEnd) {
        light = cloudLight(p, sun, layer, radius, footprint, phases, density);
        lightEnd = distanceKm + reuse * smoothstep(0.0, 1.5, distanceKm);
      }
      if (accum.front.opacity == 0.0) accum.split = distanceKm + 8.0;
      if (distanceKm < accum.split) addSample(accum.front, light, weight, distanceKm);
      else addSample(accum.back, light, weight, distanceKm);
      accum.throughput *= 1.0 - opacity;
    } else {
      lightEnd = -1.0;
    }
    // 只在等值面边界带以外合并两步，抑制穿过薄云轮廓时的漏采。
    stride = density < 0.0 && stepKm < stride * skipThreshold ? 2.0 : 1.0;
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
  // 每组 2×2 像素共用随机起点，组内错开四分之一步。单帧也要覆盖整个区间，
  // 否则掠射时相邻射线会反复漏掉步长两端的薄云。
  vec2 pixel = floor(gl_FragCoord.xy);
  vec3 seed = fract(floor(pixel * 0.5).xyx * vec3(0.1031, 0.1030, 0.0973));
  seed += dot(seed, seed.yzx + 33.33);
  float jitter = fract((seed.x + seed.y) * seed.z + dot(mod(pixel, 2.0), vec2(0.5, 0.25)));
  #ifdef CLOUD_HISTORY
  if (u_historyValid) jitter = fract(jitter + u_frameJitter);
  #endif
  float cosine = clamp(dot(view.direction, view.sun), -1.0, 1.0);
  float phase = mix(phaseHG(cosine, -0.23), phaseHG(cosine, 0.72), 0.74);
  // 柔化逆光方向的散射峰，避免薄云的亮部在色调映射后失去层次。
  float peak = max(phase - 1.0, 0.0);
  phase = min(phase, 1.0) + peak / (1.0 + 0.32 * peak);
  // phaseHG 以各向同性为 1，4π 归一化已并入光照强度。
  const vec3 orders = vec3(1.0, 0.5, 0.25);
  vec3 phases = orders * mix(vec3(1.0), vec3(phase), orders);
  // 仅给单次散射保留窄的前向峰。薄云有柔和的日辉，光路变厚后随消光衰减。
  phases.x += 3.2 * exp(-650.0 * (1.0 - cosine));
  CloudSlice emptySlice = CloudSlice(vec3(0.0), 0.0, 0.0);
  CloudIntegral accum = CloudIntegral(emptySlice, emptySlice, 0.0, 1.0);
  // 外壳区间扣除内壳。掠地平线时可同时看到近侧和远侧云层。
  if (inner.y > inner.x) {
    marchSegment(view, start, min(end, inner.x), jitter, phases, accum);
    marchSegment(view, max(start, inner.y), end, jitter, phases, accum);
  } else {
    marchSegment(view, start, end, jitter, phases, accum);
  }
  float opacity = 1.0 - accum.throughput;
  if (opacity < 0.0001) {
    #ifdef CLOUD_HISTORY
    float entry = inner.x <= start ? max(start, inner.y) : start;
    out_FragColor = temporalCloud(vec4(0.0), view.direction, max(0.05, entry));
    #endif
    return;
  }

  // Michelic 图 11–12 的分段耦合。近、远两段单独取空气透视，避免在云间空隙放置代表点。
  vec3 radiance = aerialSliceLight(view, accum.front) + aerialSliceLight(view, accum.back);
  out_FragColor = vec4(radiance, opacity);
  #ifdef CLOUD_HISTORY
  float cloudDistance = (accum.front.distanceSum + accum.back.distanceSum) / opacity;
  out_FragColor = temporalCloud(out_FragColor, view.direction, cloudDistance);
  #endif
}
`;
