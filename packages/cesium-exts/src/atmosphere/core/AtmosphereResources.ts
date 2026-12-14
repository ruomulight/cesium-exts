/**
 * 大气模型或渲染器持有的资源句柄，由所有者负责释放。
 */
export interface AtmosphereResources {
  /**
   * 释放底层 GPU / CPU 资源。
   *
   * 实现应保证幂等，并允许在初始化失败或重复调用时安全执行。
   */
  destroy(): void;
}
