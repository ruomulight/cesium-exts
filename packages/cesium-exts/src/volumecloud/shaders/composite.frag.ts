import { shared } from "./common";

/** 深度感知重建，避免低分辨率云颜色扩散到前景物体。 */
export const cloudCompositeShader = `${shared}
uniform highp sampler2D colorTexture;
uniform highp sampler2D u_cloud;
uniform bool u_historyValid;
uniform float u_orbitWeight;

// 整球视角下，沿可见云壳的厚度估算光学厚度。直接在全分辨率合成，
// 让小于一个步进像素的锋面和碎云也能保留。
vec4 orbitalCloud(CloudRay view) {
  vec2 outer = sphereInterval(view.origin, view.direction, GROUND + u_top);
  float entry = outer.x;
  float exitKm = min(view.end, -dot(view.origin, view.direction));
  if (outer.y <= entry || exitKm <= entry) return vec4(0.0);
  vec2 inner = sphereInterval(view.origin, view.direction, GROUND + u_bottom);
  if (inner.y > inner.x) exitKm = min(exitKm, inner.x);
  float span = max(0.0, exitKm - entry);
  float distanceKm = entry + 0.5 * span;
  vec3 point = view.origin + view.direction * distanceKm;
  float radius = length(point);
  vec3 up = point / radius;
  float facing = max(0.0, -dot(up, view.direction));
  float pixelKm = 2.0 * distanceKm / (czm_projection[1][1] * czm_viewport.w);
  vec3 p = u_wind * point;
  float footprint = pixelKm * inversesqrt(max(0.05, facing));
  float lod = log2(max(1.0, weatherSpan(p, footprint)));
  vec3 weather = weatherAt(p, lod);
  float cover = globalCover(weather);
  if (cover <= 0.0) return vec4(0.0);

  // 在同一球面风场上补充小于天气纹素的结构，远处逐渐滤去。
  vec2 flow = textureLod(u_noise, p / 960.0, 0.0).rg - 0.48;
  vec3 displaced = p + vec3(flow, flow.x - flow.y) * 70.0;
  vec2 detail = textureLod(u_noise, displaced / 270.0, 0.0).rg - 0.48;
  float variation = (flow.x + detail.x + 0.5 * detail.y) * (1.0 - smoothstep(18.0, 70.0, footprint));
  if (footprint < 13.0) {
    vec2 fine = textureLod(u_noise, p / 57.0 + flow.xyx * 0.25, 0.0).rg - 0.48;
    variation += (fine.r + fine.g) * (1.0 - smoothstep(2.0, 13.0, footprint));
  }
  if (footprint < 3.5) {
    vec2 small = textureLod(u_noise, p / 15.0 + detail.yxy * 0.2, 0.0).rg - 0.48;
    variation += (small.r + small.g) * (1.0 - smoothstep(0.5, 3.5, footprint));
  }
  float strength = mix(1.4, 0.45, smoothstep(3.0, 17.0, footprint));
  cover = clamp(cover + variation * cover * (1.0 - cover) * strength, 0.0, 1.0);

  // 掠射时限制等效光程，向地平线逐渐隐入大气。太阳和视线各查一次透射率表。
  float opticalDepth = u_density * min(span, 3.0 * (u_top - u_bottom)) * cover * cover * (0.08 + 0.54 * weather.b);
  float opacity = (1.0 - exp(-opticalDepth)) * smoothstep(0.0, 0.34, facing);
  float cosine = dot(up, view.sun);
  vec3 direct = sunTransmittance(radius, cosine) * boundaryTransmittance(radius, facing);
  float day = smoothstep(-0.1, 0.28, cosine);
  vec3 diffuse = day * vec3(0.09, 0.13, 0.22);
  vec3 light = diffuse + direct * (0.04 + max(0.0, cosine)) * (0.17 + 3.35 * cover * cover * cover);
  return vec4(opacity * light, opacity);
}

vec4 reconstructCloud(vec2 uv, float center, float distanceKm) {
  ivec2 size = textureSize(u_cloud, 0);
  ivec2 pixel = depthPixel(uv);
  // 首帧、跳转视角或未开启时域累积时，用稍大的深度感知滤波核抑制单帧抖动。
  if (!u_historyValid) {
    vec2 pos = uv * vec2(size);
    vec4 total = vec4(0.0);
    float sum = 0.0;
    for (int y = -1; y <= 1; ++y) {
      for (int x = -1; x <= 1; ++x) {
        ivec2 coord = clamp(ivec2(pos) + ivec2(x, y), ivec2(0), size - 1);
        vec2 tap = vec2(coord) + 0.5;
        float depth = texelFetch(depthTexture, depthPixel(tap / vec2(size)), 0).r;
        vec2 d = tap - pos;
        float w = exp(-0.94 * dot(d, d)) * (1.0 - smoothstep(0.002, 0.018, abs(center - depth)));
        total += w * texelFetch(u_cloud, coord, 0);
        sum += w;
      }
    }
    if (sum > 1e-5) return total / sum;
    if (distanceKm <= 80.0) return vec4(0.0);
  }
  if (all(equal(size, textureSize(depthTexture, 0)))) return texelFetch(u_cloud, pixel, 0);

  // 按积分射线实际选中的深度像素插值，消除半分辨率下的半像素偏移。
  // 任意缩放率下相邻射线的间距可能不同，两个对角点就能确定四个采样位置。
  ivec2 first = ivec2(floor(uv * vec2(size) - 0.5));
  ivec2 lo = max(first, ivec2(0));
  ivec2 hi = min(first + 1, size - 1);
  ivec2 a = depthPixel((vec2(lo) + 0.5) / vec2(size));
  ivec2 b = depthPixel((vec2(hi) + 0.5) / vec2(size));
  vec2 t = clamp(vec2(pixel - a) / vec2(max(b - a, ivec2(1))), 0.0, 1.0);
  vec4 weights = vec4(1.0 - t.x, t.x, 1.0 - t.x, t.x) * vec4(1.0 - t.y, 1.0 - t.y, t.y, t.y);
  vec4 depths = vec4(texelFetch(depthTexture, a, 0).r, texelFetch(depthTexture, ivec2(b.x, a.y), 0).r,
                     texelFetch(depthTexture, ivec2(a.x, b.y), 0).r, texelFetch(depthTexture, b, 0).r);
  vec4 filtered = weights * (1.0 - smoothstep(0.002, 0.018, abs(center - depths)));
  float sum = dot(filtered, vec4(1.0));
  // 掠过地平线时附近深度可全部不符，只有远景允许回退到普通插值。
  if (sum >= 1e-5) weights = filtered / sum;
  else if (distanceKm <= 80.0) return vec4(0.0);
  return weights.x * texelFetch(u_cloud, lo, 0) + weights.y * texelFetch(u_cloud, ivec2(hi.x, lo.y), 0) +
         weights.z * texelFetch(u_cloud, ivec2(lo.x, hi.y), 0) + weights.w * texelFetch(u_cloud, hi, 0);
}

// 沿地表到太阳的射线投影同一天气场。远景只保留天气系统尺度的遮蔽。
float groundShadow(CloudRay view, vec3 point, float radius) {
  float b = dot(point, view.sun);
  if (b <= 0.0 || radius >= GROUND + u_top) return 1.0;
  // 朝阳面只需要正向出射根。用平方差求根，避免太阳高悬时大数相减。
  vec2 shells = GROUND + vec2(u_bottom, u_top);
  vec2 c = max(vec2(0.0), (shells - radius) * (shells + radius));
  vec2 limits = c / (sqrt(b * b + c) + b);
  float stepKm = (limits.y - limits.x) / 3.0;
  vec3 middle = u_wind * (point + view.sun * (0.5 * (limits.x + limits.y)));
  vec3 weather = weatherAt(middle);
  float strength = u_shadow * smoothstep(0.0, 0.2, b / radius);
  float below = 1.0 - smoothstep(u_bottom, u_top, radius - GROUND);
  float ambient = globalCover(weather) * below * (1.0 - exp(-u_density * 2.0));
  float farWeight = smoothstep(5.0, 120.0, view.end);
  if (farWeight >= 1.0) return 1.0 - strength * 0.36 * ambient;
  vec3 delta = (u_wind * view.sun) * stepKm;

  // 仅在三个采样点都足够接近时复用中点的天气。
  bool reuse = weatherSpan(middle, 2.0 * stepKm) < 0.125;
  float tau = 0.0;
  for (int i = 0; i < 3; ++i) {
    vec3 p = middle + (float(i) - 1.0) * delta;
    vec3 sampleWeather = reuse || i == 1 ? weather : weatherAt(p);
    // 三点稀疏采样会放大单个密度峰，压低消光来软化投影边缘。
    tau += 0.4 * EXTINCTION * u_density * stepKm * cloudDensity(p, sampleWeather, 0.06 * stepKm);
    if (tau > 5.3) break; // 剩余透射率低于 0.5%
  }
  float shadow = 0.85 * (1.0 - exp(-tau)) + 0.15 * ambient;
  return 1.0 - strength * mix(shadow, 0.36 * ambient, farWeight);
}

void main() {
  vec4 scene = texture(colorTexture, v_textureCoordinates);
  out_FragColor = scene;
  if (!u_enabled) return;
  float depth = texelFetch(depthTexture, depthPixel(v_textureCoordinates), 0).r;
  CloudRay view = viewRay(v_textureCoordinates, depth);
  float cameraRadius = length(view.origin);
  // 云顶之上望向太空或擦过云壳时，既没有云也没有地面投影。
  if (cameraRadius > GROUND + u_top && (dot(view.origin, view.direction) >= 0.0 ||
      length(cross(view.origin, view.direction)) > GROUND + u_top)) return;
  vec3 point = view.origin + view.direction * view.end;
  float radius = length(point);
  // 两端都在云底以下时，整段视线都在内球内，只需处理投影。
  vec4 cloud = vec4(0.0);
  if (max(cameraRadius, radius) > GROUND + u_bottom) {
    if (u_orbitWeight < 1.0) cloud = reconstructCloud(v_textureCoordinates, depth, view.end);
    if (u_orbitWeight > 0.0) cloud = mix(cloud, orbitalCloud(view), u_orbitWeight);
  }
  // 在时域累积和上采样之后消除早停残留，避免高亮日盘透过厚云。
  // 在阈值附近平滑过渡，同步调整预乘颜色，保持云本身的亮度。
  float transmission = 1.0 - cloud.a;
  if (transmission < 3.0 * MIN_TRANSMITTANCE) {
    transmission *= smoothstep(MIN_TRANSMITTANCE, 3.0 * MIN_TRANSMITTANCE, transmission);
    cloud.rgb *= (1.0 - transmission) / cloud.a;
  }
  float shadow = 1.0;
  if (u_shadow > 0.0 && radius < GROUND + u_top && transmission > 0.0) shadow = groundShadow(view, point, radius);
  out_FragColor = vec4(cloud.rgb + transmission * shadow * scene.rgb, scene.a);
}
`;
