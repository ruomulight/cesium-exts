/**
 * 返回随包发布的月面颜色图与位移图 URL。
 *
 * @returns 月球表面颜色图与位移图的资源地址
 */
export function defaultMoonTextures() {
  return {
    surface: new URL("./assets/moon/moon-surface.webp", import.meta.url).href,
    displacement: new URL("./assets/moon/moon-displacement.webp", import.meta.url).href
  };
}
