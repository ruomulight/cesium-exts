import { deflate, inflate } from "pako";

import {
  type EditorContent,
  type EditorEntry,
  type EditorSource,
  type GalleryCategory,
  isGalleryCategory
} from "../types/sandcastle.ts";

const SHARE_PREFIX = "#2:";

/** 分享链接只编码引擎和草稿，不携带原示例 ID 或其他地址参数。 */
export function createShareHash(category: GalleryCategory, { code, html }: EditorContent): string {
  const json = JSON.stringify({ category, code, html });
  const bytes = deflate(json, { raw: true, level: 9 });
  const base64 = btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(""));
  return SHARE_PREFIX + base64.replace(/=+$/, "");
}

function parseLegacyData(json: string, editor: string | null) {
  // 旧版压缩前去掉了数组首尾的 [" 和 "]，第三项为已停用的 base URL。
  const [code, html] = JSON.parse(`["${json}"]`);
  return { category: isGalleryCategory(editor) ? editor : "cesium", code, html };
}

/** 读取分享数据，只有旧格式才需要将原查询参数中的引擎写入新 hash。 */
export function parseShareHash(hash: string, legacyEditor: string | null = null): EditorEntry | undefined {
  if (hash.length < 2) return;

  try {
    const current = hash.startsWith(SHARE_PREFIX);
    const base64 = current ? hash.slice(SHARE_PREFIX.length) : hash.replace(/^#(1:)?/, "");
    const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
    const json = inflate(bytes, { raw: true, toText: true });
    const { category, code, html } = current ? JSON.parse(json) : parseLegacyData(json, legacyEditor);
    if (!isGalleryCategory(category) || typeof code !== "string" || typeof html !== "string") return;

    const normalizedHash = current ? hash : createShareHash(category, { code, html });
    return { category, source: { code, html, hash: normalizedHash } };
  } catch {
    // 损坏或不支持的分享数据不影响打开普通编辑器。
    return;
  }
}

/** 保留部署路径和无关参数，只同步当前预览对应的示例或分享链接。 */
export function buildPreviewUrl(href: string, { galleryId, hash }: Pick<EditorSource, "galleryId" | "hash">): string {
  const url = new URL(href);
  url.searchParams.delete("editor");
  url.searchParams.delete("id");
  if (galleryId) {
    // 分段编码以保留引擎和示例名之间的斜杠。
    const id = galleryId.split("/").map(encodeURIComponent).join("/");
    url.search += `${url.search ? "&" : "?"}id=${id}`;
  }
  url.hash = galleryId ? "" : (hash ?? "");
  return url.href;
}
