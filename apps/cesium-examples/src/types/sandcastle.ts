/**
 * Sandcastle 相关的类型定义
 */

/**
 * Sandcastle示例的YAML配置结构
 */
export interface SandcastleYamlConfig {
  /** 旧版ID（用于兼容） */
  legacyId?: string;
  /** 示例标题 */
  title: string;
  /** 示例描述 */
  description: string;
  /** 分类标签 */
  labels?: string[];
  /** 缩略图文件名 */
  thumbnail?: string;
}

/** 与 gallery 下的分类目录对应。 */
const galleryCategories = ["cesium", "openlayers"] as const;
export type GalleryCategory = (typeof galleryCategories)[number];

export function isGalleryCategory(value: unknown): value is GalleryCategory {
  return galleryCategories.some(category => category === value);
}

/** 画廊与正在预览的编辑器可以属于不同分类。 */
export type ActiveView = "editor" | GalleryCategory;

export interface EditorContent {
  code: string;
  html: string;
}

/** 来源只跟随已运行的内容，编辑草稿时保持不变。 */
export interface EditorSource extends EditorContent {
  galleryId?: string;
  hash?: string;
}

/** 打开示例和分享链接时，编辑器类型与源码一起加载。 */
export interface EditorEntry {
  category: GalleryCategory;
  source: EditorSource;
}

/** Gallery 示例项的完整数据结构。 */
export interface GalleryItem extends EditorContent {
  /** 示例所属画廊，与 gallery 下的目录对应 */
  category: GalleryCategory;
  /** URL 示例标识，格式为 引擎/示例目录名 */
  name: string;
  /** 示例标题 */
  title: string;
  /** 示例描述 */
  description: string;
  /** 分类标签 */
  labels: string[];
  /** 缩略图URL */
  thumbnailUrl: string;
}
