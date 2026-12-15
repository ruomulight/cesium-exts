import "cesium";

declare module "cesium" {
  interface Texture {
    isDestroyed(): boolean;
    copyFrom(options: {
      source: ArrayBufferView | ImageData | HTMLImageElement | HTMLCanvasElement | HTMLVideoElement;
    }): void;
    destroy(): void;
  }
}
