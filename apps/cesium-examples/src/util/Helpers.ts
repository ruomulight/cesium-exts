/**
 * 将用户代码嵌入运行模板。
 *
 * 执行以下处理：
 * 1. 移除用户代码中的 `import * as Cesium from "cesium"` 语句，
 *    因为 bucket.html 已通过常规 <script> 标签加载 Cesium.js，Cesium 作为全局对象可用。
 * 2. 使用注释替换 import 语句以保持行号对齐，使编辑器中的行号与实际执行行号一致。
 * 3. 在末尾注入一行移除 `body.sandcastle-loading` 类的代码，
 *    使 bucket.html 中的 `#loadingOverlay` 隐藏、`#toolbar` 显示。
 *
 * @param code         - 用户编写的原始 TypeScript/JavaScript 代码。
 * @param addExtraLine - 若为 `true`，在模板最前面插入一个空行，
 *                       用于在编辑器中对齐光标或保留原始行号偏移。
 * @returns 包裹了运行时样板代码的完整可执行字符串。
 */
export function embedInSandcastleTemplate(code: string, addExtraLine: boolean) {
  // 移除用户代码中的 Cesium import 语句
  // 因为 bucket.html 已通过 <script> 标签加载了 Cesium 全局对象
  // 使用注释替换以保持行号对齐
  const processedCode = code.replace(
    /^import\s+\*\s+as\s+Cesium\s+from\s+(['"])cesium\1;?\s*$/gm,
    "// Cesium is loaded as global by bucket.html"
  );

  return `${addExtraLine ? "\n" : ""}${processedCode}
// 用户代码执行完毕，隐藏 loading overlay 并显示 toolbar
document.body.classList.remove("sandcastle-loading");
`;
}
