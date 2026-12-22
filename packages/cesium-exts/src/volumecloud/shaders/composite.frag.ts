import { shared } from "./common";

/** 深度感知的四点重建，避免低分辨率云颜色扩散到前景物体。 */
export const cloudCompositeShader = `${shared}
uniform highp sampler2D colorTexture;
uniform highp sampler2D u_cloud;
uniform float u_shadow;

vec4 reconstructCloud(vec2 uv) {
  ivec2 size = textureSize(u_cloud, 0);
  vec2 pixel = uv * vec2(size) - 0.5;
  vec2 fraction = fract(pixel);
  ivec2 first = ivec2(floor(pixel));
  float center = texture(depthTexture, uv).r;
  vec4 total = vec4(0.0);
  vec4 unfiltered = vec4(0.0);
  float sum = 0.0;
  for (int i = 0; i < 4; ++i) {
    ivec2 offset = ivec2(i & 1, i >> 1);
    ivec2 coord = clamp(first + offset, ivec2(0), size - 1);
    vec2 tap = (vec2(coord) + 0.5) / vec2(size);
    float depth = texelFetch(depthTexture, depthPixel(tap), 0).r;
    vec2 weights = mix(1.0 - fraction, fraction, vec2(offset));
    vec4 value = texelFetch(u_cloud, coord, 0);
    float w = weights.x * weights.y * (1.0 - smoothstep(0.002, 0.018, abs(center - depth)));
    unfiltered += value * weights.x * weights.y;
    total += value * w;
    sum += w;
  }
  // 掠过地平线时附近深度可全部不符，只有远景允许回退到普通插值。
  if (sum < 1e-5) return viewRay(uv).end > 80.0 ? unfiltered : vec4(0.0);
  return total / sum;
}

// 沿地表到太阳的射线投影同一天气场。远处空气透视及夜侧不施加投影。
float groundShadow(CloudRay view) {
  if (u_shadow <= 0.0 || view.end >= 120.0) return 1.0;
  vec3 point = view.origin + view.direction * view.end;
  float radius = length(point);
  float cosine = dot(point, view.sun) / radius;
  if (cosine <= 0.0 || radius >= GROUND + u_top) return 1.0;
  float start = max(0.0, sphereInterval(point, view.sun, GROUND + u_bottom).y);
  float end = sphereInterval(point, view.sun, GROUND + u_top).y;
  float depth = 0.0;
  for (int i = 0; i < 3; ++i) {
    vec3 p = u_wind * (point + view.sun * mix(start, end, (float(i) + 0.5) / 3.0));
    depth += cloudDensity(p, weatherAt(p), view.end, false);
  }
  float strength = u_shadow * smoothstep(0.0, 0.2, cosine) * (1.0 - smoothstep(5.0, 120.0, view.end));
  return 1.0 - strength * (1.0 - exp(-depth * u_density * (end - start) * (7.0 / 3.0)));
}

void main() {
  vec4 scene = texture(colorTexture, v_textureCoordinates);
  out_FragColor = scene;
  if (!u_enabled) return;
  vec4 cloud = reconstructCloud(v_textureCoordinates);
  float shadow = groundShadow(viewRay(v_textureCoordinates));
  out_FragColor = vec4(cloud.rgb + (1.0 - cloud.a) * shadow * scene.rgb, scene.a);
}
`;
