import { Cartesian3, JulianDate, Matrix3, Quaternion, type Scene } from "cesium";

import type { CloudSettings } from "../core/CloudOptions";

// 在首次渲染位置建立东/北基向量。整颗行星按同一旋转平流，跨极点、经度边界都连续。
// 对时间增量积分，时钟暂停、倒放和实时调风速时不跳到新的绝对偏移。
export function trackWind(
  scene: Scene,
  scale: Cartesian3,
  radiusMeters: number,
  settings: () => Readonly<CloudSettings>
) {
  const rotation = Matrix3.clone(Matrix3.IDENTITY);
  const shearAxis = new Cartesian3();
  const up = new Cartesian3();
  const east = new Cartesian3();
  const north = new Cartesian3();
  const axis = new Cartesian3();
  const delta = new Quaternion();
  const orientation = Quaternion.clone(Quaternion.IDENTITY);
  let previous: JulianDate | undefined;
  const destroy = scene.preRender.addEventListener((_scene: Scene, time: JulianDate) => {
    if (!previous) {
      Cartesian3.multiplyComponents(scene.camera.positionWC, scale, up);
      Cartesian3.normalize(up, up);
      Cartesian3.cross(Math.abs(up.z) > 0.999999 ? Cartesian3.UNIT_X : Cartesian3.UNIT_Z, up, east);
      Cartesian3.normalize(east, east);
      Cartesian3.cross(up, east, north);
    }
    const seconds = previous ? JulianDate.secondsDifference(time, previous) : 0;
    previous = JulianDate.clone(time, previous);
    const { windDirection, windSpeed } = settings();
    const angle = (windDirection * Math.PI) / 180;
    Cartesian3.multiplyByScalar(north, Math.sin(angle), axis);
    Cartesian3.multiplyByScalar(east, -Math.cos(angle), up);
    Cartesian3.add(axis, up, axis);
    if (seconds && windSpeed) {
      Quaternion.fromAxisAngle(axis, (-seconds * windSpeed) / radiusMeters, delta);
      Quaternion.multiply(orientation, delta, orientation);
      Quaternion.normalize(orientation, orientation);
      Matrix3.fromQuaternion(orientation, rotation);
    }
    // 剪切轴与云层采样点同处平流后的坐标系。暂停时也响应调风，仅限制剪切幅度。
    Matrix3.multiplyByVector(rotation, axis, shearAxis);
    Cartesian3.multiplyByScalar(shearAxis, Math.min(windSpeed / 12, 3), shearAxis);
  });
  return { rotation, shearAxis, destroy };
}
