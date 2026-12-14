/**
 * 把运行时 cesium 导入改写成对全局对象 `globalThis.Cesium` 的引用。
 *
 * - 命名空间导入：`import * as Cesium from "cesium"` → `const Cesium = globalThis.Cesium`。
 * - 默认导入：`import Cesium from "cesium"` → `const Cesium = globalThis.Cesium`。
 * - 命名导入：拆解为解构赋值，自动忽略 `type` 导入与行内注释。
 *
 * 改写保持行结构，以便源码堆栈行号大致对齐；`import type` 不会被匹配，交给 ES 编译器删除。
 *
 * @param code - 原始 ES 模块源码
 * @returns 替换 cesium 导入后的源码
 */
export function rewriteCesiumImports(code: string): string {
  return code
    .replace(
      /^([ \t]*)import\s+(?:\*\s+as\s+)?(\w+)\s+from\s+["']cesium["'][ \t]*;?[ \t]*(?=\r?$|\/\/)/gm,
      "$1const $2 = globalThis.Cesium;"
    )
    .replace(
      /^([ \t]*)import\s+\{([^}]+)\}\s+from\s+["']cesium["'][ \t]*;?[ \t]*(?=\r?$|\/\/)/gm,
      (full, indent, spec) => {
        const destructure = namedImportsToDestructure(String(spec));
        return indent + destructure + "\n".repeat(full.split("\n").length - 1);
      }
    );
}

/**
 * 将 import 花括号内的命名导入列表转换为解构赋值语句。
 *
 * 支持 `foo as bar` 重命名与 `type Foo` 类型导入过滤。
 *
 * @param spec - import 花括号内的原始内容
 * @returns 解构赋值语句；没有可保留的运行时绑定，或缺少绑定时返回空字符串
 */
function namedImportsToDestructure(spec: string): string {
  const bindings: string[] = [];

  for (const raw of spec.replace(/\/\*[^]*?\*\/|\/\/[^\n]*/g, "").split(",")) {
    const part = raw.trim();
    if (!part || part.startsWith("type ")) {
      continue;
    }
    const renamed = /^(\w+)\s+as\s+(\w+)$/.exec(part);
    if (renamed) {
      bindings.push(`${renamed[1]}: ${renamed[2]}`);
      continue;
    }
    if (/^\w+$/.test(part)) {
      bindings.push(part);
    }
  }

  if (bindings.length === 0) {
    return "";
  }
  return `const { ${bindings.join(", ")} } = globalThis.Cesium;`;
}
