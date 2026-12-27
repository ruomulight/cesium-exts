import {
  type Context,
  PixelDatatype,
  PixelFormat,
  Sampler,
  Texture,
  Texture3D,
  TextureMinificationFilter,
  TextureWrap
} from "cesium";

import { createCloudNoise } from "../weather/noise";
import { type CloudWeatherMap, createWeatherMap } from "../weather/weatherMap";

export function createCloudTextures(context: Context, seed: number, map: CloudWeatherMap = createWeatherMap(seed)) {
  const repeat = TextureWrap.REPEAT;
  const size = 64;
  const noise = new Texture3D({
    context,
    source: { width: size, height: size, depth: size, arrayBufferView: createCloudNoise(seed, size) },
    sampler: new Sampler({ wrapS: repeat, wrapT: repeat, wrapR: repeat }),
    pixelFormat: PixelFormat.RG,
    pixelDatatype: PixelDatatype.UNSIGNED_BYTE,
    flipY: false
  });
  let weather: Texture | undefined;
  try {
    weather = new Texture({
      context,
      width: map.width,
      height: map.height,
      source: { width: map.width, height: map.height, arrayBufferView: map.pixels },
      sampler: new Sampler({ wrapS: repeat, minificationFilter: TextureMinificationFilter.LINEAR_MIPMAP_LINEAR }),
      pixelFormat: PixelFormat.RGBA,
      pixelDatatype: PixelDatatype.UNSIGNED_BYTE,
      flipY: false
    });
    weather.generateMipmap();
    return {
      noise,
      weather,
      destroy() {
        if (weather && !weather.isDestroyed()) weather.destroy();
        if (!noise.isDestroyed()) noise.destroy();
      }
    };
  } catch (error) {
    weather?.destroy();
    noise.destroy();
    throw error;
  }
}
