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
export type GalleryCategory = "cesium" | "openlayers";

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

/** Gallery 示例项的完整数据结构。 */
export interface GalleryItem extends EditorContent {
  /** 示例所属画廊，与 gallery 下的目录对应 */
  category: GalleryCategory;
  /** URL 示例标识；OpenLayers 示例带分类前缀 */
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
