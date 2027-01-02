import { useReducer } from "react";

import type { EditorContent, EditorSource, GalleryCategory, GalleryItem } from "@/types/sandcastle";

import { readInitialEditor } from "@/hooks/useUrlSharing";
import { getExampleSource } from "@/util/gallery";

import openLayersHtml from "../../gallery/openlayers/basic-map/index.html?raw";
import openLayersCode from "../../gallery/openlayers/basic-map/main.js?raw";

/**
 * 默认 Javascript 代码模板。
 * 使用 Cesium 自带 Natural Earth II，关闭 geocoder / baseLayerPicker，避免请求 ion。
 */
const cesiumCode = `import * as Cesium from "cesium";

const viewer = new Cesium.Viewer("cesiumContainer", {
  infoBox: false,
  baseLayerPicker: false,
  geocoder: false,
  baseLayer: Cesium.ImageryLayer.fromProviderAsync(
    Cesium.TileMapServiceImageryProvider.fromUrl(
      Cesium.buildModuleUrl("Assets/Textures/NaturalEarthII")
    )
  )
});

viewer.camera.setView({
  destination: Cesium.Cartesian3.fromDegrees(106.738108, 33.006706,30000000)
});
`;

/**
 * 默认 HTML 代码模板
 */
const cesiumHtml = `<div id="cesiumContainer" class="fullSize"></div>
<div id="loadingOverlay"><h1>Loading...</h1></div>
`;

interface EditorState {
  draft: EditorContent;
  committed: EditorSource;
}

interface CodeState {
  category: GalleryCategory;
  editors: Record<GalleryCategory, EditorState>;
  runNumber: number;
  highlightedLine: number | null;
}

type EditorAction =
  | { type: "selectEditor"; category: GalleryCategory }
  | { type: "updateDraft"; field: keyof EditorContent; value: string }
  | { type: "run" }
  | { type: "loadExample"; item: GalleryItem }
  | { type: "highlight"; line: number };

function createEditor(committed: EditorSource): EditorState {
  const { code, html } = committed;
  return { draft: { code, html }, committed };
}

function createInitialState(): CodeState {
  const { category, source } = readInitialEditor();
  const editors = {
    cesium: createEditor({ code: cesiumCode, html: cesiumHtml }),
    openlayers: createEditor({ code: openLayersCode, html: openLayersHtml })
  };
  if (source) editors[category] = createEditor(source);
  return { category, editors, runNumber: 1, highlightedLine: null };
}

/** 只切换引擎时复用上次运行的内容，不执行或覆盖尚未提交的草稿。 */
function startPreview(state: CodeState, category: GalleryCategory, source?: EditorSource): CodeState {
  return {
    category,
    editors: source ? { ...state.editors, [category]: createEditor(source) } : state.editors,
    runNumber: state.runNumber + 1,
    highlightedLine: null
  };
}

function reducer(state: CodeState, action: EditorAction): CodeState {
  const { category, editors } = state;
  const { draft, committed } = editors[category];

  switch (action.type) {
    case "selectEditor":
      return action.category === category ? state : startPreview(state, action.category);

    case "updateDraft": {
      const { field, value } = action;
      if (draft[field] === value) return state;
      const editor = { draft: { ...draft, [field]: value }, committed };
      return { ...state, editors: { ...editors, [category]: editor } };
    }

    case "run": {
      // 未修改时保留示例 ID 或分享链接。
      const unchanged = draft.code === committed.code && draft.html === committed.html;
      return startPreview(state, category, unchanged ? undefined : draft);
    }

    case "loadExample":
      return startPreview(state, action.item.category, getExampleSource(action.item));

    case "highlight":
      return { ...state, highlightedLine: action.line };
  }
}

export function useCodeState() {
  const [{ category, editors, runNumber, highlightedLine }, dispatch] = useReducer(
    reducer,
    undefined,
    createInitialState
  );
  return [{ ...editors[category], category, runNumber, highlightedLine }, dispatch] as const;
}
