import { useCallback, useEffect } from "react";

import type { EditorContent, EditorSource, GalleryCategory } from "@/types/sandcastle";

import { getExampleSource, getGalleryItems } from "@/util/gallery";
import { decodeBase64Data, makeCompressedBase64String } from "@/util/Helpers";

/** 有效的示例 ID 优先于分享代码，旧链接默认使用 Cesium。 */
export function readInitialEditor(): { category: GalleryCategory; source?: EditorSource } {
  const { searchParams, hash } = new URL(window.location.href);
  const id = searchParams.get("id");
  if (id) {
    const example = getGalleryItems().find(item => item.name === id);
    if (example) return { category: example.category, source: getExampleSource(example) };
  }

  const category = searchParams.get("editor") === "openlayers" ? "openlayers" : "cesium";
  if (hash.length > 1) {
    try {
      return { category, source: { ...decodeBase64Data(hash.slice(1)), hash } };
    } catch {
      // 分享数据损坏时使用对应编辑器的默认模板。
    }
  }
  return { category };
}

/** 示例 ID 已包含分类。独立的 OpenLayers 编辑器使用查询参数，保留原有的 Cesium 链接格式。 */
function setEditorParam(url: URL, category: GalleryCategory, galleryId?: string) {
  if (category === "openlayers" && !galleryId) url.searchParams.set("editor", category);
  else url.searchParams.delete("editor");
}

export function useUrlSharing(category: GalleryCategory, { galleryId, hash }: EditorSource) {
  // 切换编辑器时一起恢复预览对应的示例或分享链接。
  useEffect(() => {
    const url = new URL(window.location.href);
    if (galleryId) url.searchParams.set("id", galleryId);
    else url.searchParams.delete("id");
    setEditorParam(url, category, galleryId);
    url.hash = hash ?? "";
    if (url.href !== window.location.href) window.history.replaceState(null, "", url);
  }, [category, galleryId, hash]);

  /** 分享草稿时只携带编辑器类型和代码，不修改当前地址栏。 */
  return useCallback(
    (draft: EditorContent) => {
      const url = new URL(window.location.href);
      url.search = "";
      setEditorParam(url, category);
      url.hash = makeCompressedBase64String(draft);
      return copyText(url.href);
    },
    [category]
  );
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // 非安全上下文中 Clipboard API 可能不可用。
    const textArea = document.createElement("textarea");
    textArea.value = text;
    textArea.style.position = "fixed";
    textArea.style.opacity = "0";
    document.body.appendChild(textArea);
    try {
      textArea.select();
      return document.execCommand("copy");
    } catch {
      return false;
    } finally {
      textArea.remove();
    }
  }
}
