import { useCallback, useEffect, useEffectEvent } from "react";

import type { EditorContent, EditorEntry, EditorSource, GalleryCategory } from "@/types/sandcastle";

import { isGalleryCategory } from "@/types/sandcastle";
import { buildPreviewUrl, createShareHash, parseShareHash } from "@/util/editorUrl";
import { findExampleEntry } from "@/util/gallery";
import { getBaseUrl } from "@/util/getBaseUrl";

const EDITOR_KEY = "cesium-web-editor";

function readPreferredEditor(): GalleryCategory {
  try {
    const stored = localStorage.getItem(EDITOR_KEY);
    if (isGalleryCategory(stored)) return stored;
  } catch {
    // 浏览器可能禁用了本地存储。
  }
  return "cesium";
}

export function rememberEditor(category: GalleryCategory) {
  try {
    localStorage.setItem(EDITOR_KEY, category);
  } catch {
    // 无法保存偏好时仍允许在当前页面切换。
  }
}

/** 示例和分享链接优先于旧版 editor 参数和本地偏好。 */
export function readInitialEditor(): { category: GalleryCategory; source?: EditorSource } {
  const { searchParams, hash } = new URL(window.location.href);
  const legacyEditor = searchParams.get("editor");
  return (
    findExampleEntry(searchParams.get("id")) ??
    parseShareHash(hash, legacyEditor) ?? {
      category: isGalleryCategory(legacyEditor) ? legacyEditor : readPreferredEditor()
    }
  );
}

export function useUrlSharing(
  category: GalleryCategory,
  { galleryId, hash }: EditorSource,
  onShareChange: (entry?: EditorEntry) => void
) {
  // 同一标签页打开分享链接或后退时，浏览器可能只更新 hash。
  const handleHashChange = useEffectEvent(() => {
    if (galleryId) return;
    const entry = parseShareHash(window.location.hash);
    if (entry || hash) onShareChange(entry);
  });

  useEffect(() => {
    window.addEventListener("hashchange", handleHashChange);
    return () => window.removeEventListener("hashchange", handleHashChange);
  }, []);

  useEffect(() => {
    const url = new URL(window.location.href);
    // 迁移旧版普通编辑器链接。示例和分享代码不会修改用户偏好。
    const legacyEditor = url.searchParams.get("editor");
    if (!galleryId && !hash && isGalleryCategory(legacyEditor)) rememberEditor(legacyEditor);

    const href = buildPreviewUrl(url.href, { galleryId, hash });
    if (href !== url.href) window.history.replaceState(window.history.state, "", href);
  }, [galleryId, hash]);

  return useCallback((draft: EditorContent) => copyText(getBaseUrl() + createShareHash(category, draft)), [category]);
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
