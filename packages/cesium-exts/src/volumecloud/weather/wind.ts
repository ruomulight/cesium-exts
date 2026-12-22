import { Cartesian3, JulianDate, Matrix3, Quaternion, type Scene } from "cesium";

import type { CloudSettings } from "../core/CloudOptions";

import { GROUND_RADIUS } from "../../atmosphere/hillaire/atmosphereMedium";

// 在首次渲染位置建立东/北基向量。整颗行星按同一旋转平流，跨极点、经度边界都连续。
// 对时间增量积分，时钟暂停、倒放和实时调风速时不跳到新的绝对偏移。
export function trackWind(scene: Scene, scale: Cartesian3, result: Matrix3, settings: () => Readonly<CloudSettings>) {
  const up = new Cartesian3();
  const east = new Cartesian3();
  const north = new Cartesian3();
  const axis = new Cartesian3();
  const delta = new Quaternion();
  const rotation = Quaternion.clone(Quaternion.IDENTITY);
  let previous: JulianDate | undefined;
  return scene.preRender.addEventListener((_scene: Scene, time: JulianDate) => {
    if (!previous) {
      Cartesian3.multiplyComponents(scene.camera.positionWC, scale, up);
      Cartesian3.normalize(up, up);
      Cartesian3.cross(Math.abs(up.z) > 0.999999 ? Cartesian3.UNIT_X : Cartesian3.UNIT_Z, up, east);
      Cartesian3.normalize(east, east);
      Cartesian3.cross(up, east, north);
      previous = JulianDate.clone(time);
      return;
    }
    const seconds = JulianDate.secondsDifference(time, previous);
    JulianDate.clone(time, previous);
    const { windDirection, windSpeed } = settings();
    if (!seconds || !windSpeed) return;
    const angle = (windDirection * Math.PI) / 180;
    Cartesian3.multiplyByScalar(north, Math.sin(angle), axis);
    Cartesian3.multiplyByScalar(east, -Math.cos(angle), up);
    Cartesian3.add(axis, up, axis);
    Quaternion.fromAxisAngle(axis, (-seconds * windSpeed) / (1000 * GROUND_RADIUS), delta);
    Quaternion.multiply(rotation, delta, rotation);
    Quaternion.normalize(rotation, rotation);
    Matrix3.fromQuaternion(rotation, result);
  });
}
