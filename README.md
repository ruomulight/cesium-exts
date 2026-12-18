# cesium-exts

[简体中文](README_CN.md)

Based on **pnpm workspace + Turborepo + TypeScript**, this is a Cesium extension monorepo: it consolidates reusable Cesium capability extension libraries, accompanying Vite integration plugins, and a Sandcastle-style online example/debugging application.

## Project Positioning

- **Target Users**: Frontend and GIS developers who need to integrate CesiumJS into Vite / modern frontend toolchains.
- **Project scope**: The Vite plugin configures Cesium static assets and `CESIUM_BASE_URL`. The extension library provides interactive measurements, radar scans, animated glow walls, camera helpers, and terrain height maps.

## Repository Structure

```text
.
├── apps/
│   └── cesium-examples/          # React + Vite example application (Sandcastle style: Monaco Editor + iframe preview + gallery)
│       ├── gallery/cesium/       # Example entries (sandcastle.yaml + index.html + main.js + thumbnail.jpg)
│       ├── templates/bucket.html # Host template for the preview iframe
│       └── env/                  # .env / .env.development / .env.production
├── packages/
│   ├── cesium-exts/              # Core extension library (radar, glow wall, camera, terrain height maps)
│   ├── vite-cesium-plugin/       # Vite plugin: Cesium static asset hosting, CESIUM_BASE_URL injection, artifact copying
│   └── vite-cesium-sandcastle/   # Vite plugin: Sandcastle runtime (placeholders / bucket templates) + cesium-exts source linking
├── tooling/
│   ├── config-typescript/        # @repo/config-typescript: base / node / react presets
│   ├── config-eslint/            # @repo/config-eslint: base / react flat configs
│   └── config-prettier/          # @repo/config-prettier
├── scripts/                      # verify-commit.sh, lint-staged-eslint.mjs
├── pnpm-workspace.yaml           # Workspace scope + layered catalog version management
└── turbo.json                    # Task orchestration for build / check-types / lint / test / dev / clean
```

## Tech Stack

| Domain             | Selection                                                                                 |
| :----------------- | :---------------------------------------------------------------------------------------- |
| Language           | TypeScript (strict, `moduleResolution: bundler`)                                          |
| Package Manager    | pnpm 10 workspace + layered catalogs (`catalog:tooling` / `catalog:cesium`, etc.)         |
| Task Orchestration | Turborepo (`envMode: strict`)                                                             |
| Build              | Vite (example app), tsdown (library bundling, ESM + CJS + d.ts)                           |
| Example App UI     | React 19 + React Compiler, Tailwind CSS 4, Base UI, Monaco Editor                         |
| 3D Engine          | CesiumJS (declared as `peerDependency` in the library to avoid multiple Cesium instances) |
| Quality            | ESLint flat config (includes perfectionist import sorting), Prettier, husky + lint-staged |
| Release            | Changesets                                                                                |

## Environment Requirements

- Node.js **>= 22.22.1** (`.npmrc` enables `engine-strict`; installation will be rejected if the version does not match)
- pnpm **>= 10.12.1** (Repository fixes `packageManager: pnpm@10.12.1`)

## Quick Start

```bash
git clone https://github.com/ruomulight/cesium-exts.git
cd cesium-exts
pnpm install

# Start all dev tasks (currently only the example app has a dev task)
pnpm dev

# Or start only the example application
pnpm --filter cesium-examples dev
```

## Common Commands

```bash
pnpm build          # turbo build: builds libraries and example applications
pnpm check-types    # turbo check-types: tsc --noEmit type checking
pnpm lint           # turbo lint: ESLint checking
pnpm lint:fix       # ESLint auto-fix
pnpm format         # Prettier formats the entire repository
pnpm format:check   # Prettier check (suitable for CI)
pnpm test           # turbo test
pnpm clean          # Cleans build artifacts and cache
pnpm changeset      # Records change sets
pnpm release        # Build and publish with Changesets
```

Execute by package:

```bash
pnpm --filter cesium-exts build
pnpm --filter vite-cesium-plugin lint
```

## Integration in Your Own Project

### 1. Integrating Cesium in Vite

```ts
// vite.config.ts
import { defineConfig } from "vite";
import cesium from "vite-cesium-plugin";

export default defineConfig({
  plugins: [
    cesium({
      // false: Treats Cesium as an external dependency, loads via <script> and copies Cesium.js (default, faster build)
      // true : Recompiles Cesium into the artifact via the bundler
      rebuildCesium: false,
      // Whether to use minified Cesium in development (false uses CesiumUnminified for easier debugging)
      devMinifyCesium: false,
      // Static asset base path, will be injected as CESIUM_BASE_URL
      cesiumBaseUrl: "cesium/"
    })
  ]
});
```

**Plugin Responsibilities:** Serves `node_modules/cesium/Build/...` via `serve-static` during development; injects `CESIUM_BASE_URL`; copies `Assets`, `ThirdParty`, `Workers`, `Widgets` (and `Cesium.js` in non-rebuild mode) to the output directory after build; automatically injects `widgets.css` and `Cesium.js` tags into `index.html`.

### 2. Sandcastle Template Placeholder Replacement

```ts
import { defineConfig } from "vite";
import { cesiumExtsDev, cesiumSandcastle } from "vite-cesium-sandcastle";

export default defineConfig({
  plugins: [cesiumExtsDev(), cesiumSandcastle({ placeholder: "__CESIUM_BASE_URL__", cesiumBaseUrl: "/cesium/" })]
});
```

`cesiumSandcastle()` handles Sandcastle iframe templates (`__CESIUM_BASE_URL__`, Tweakpane, `bucket.html`). `cesiumExtsDev()` is optional: it source-links `cesium-exts` into the preview iframe (GLSL modules, Cesium singleton rewrite, HMR).

### 3. Using the Extension Library

```ts
import * as Cesium from "cesium";
import { flyToTarget, RadarScanPrimitive } from "cesium-exts";

const viewer = new Cesium.Viewer("cesiumContainer");

const radar = new RadarScanPrimitive(viewer, {
  positions: [{ longitude: 116.39, latitude: 39.91 }],
  radius: 1500,
  color: "#99ff00",
  speed: 1.0,
  scanAlpha: 0.8
});

flyToTarget(viewer, { targetPosition: Cesium.Cartesian3.fromDegrees(116.39, 39.91) });
```

- [Radar scan](apps/cesium-examples/gallery/cesium/radar-scan) demonstrates `RadarScanPrimitive`.
- [Glow wall](apps/cesium-examples/gallery/cesium/glow-wall) demonstrates animated textures with `GlowWallPrimitive`.
- [Terrain height map](apps/cesium-examples/gallery/cesium/terrain-height-map) demonstrates `createTerrainHeightMap`, which rasterizes terrain tile meshes into a floating-point texture over a geographic rectangle.

```ts
import { Rectangle } from "cesium";
import { createTerrainHeightMap } from "cesium-exts";

const heightMap = await createTerrainHeightMap(viewer, {
  rectangle: Rectangle.fromDegrees(116.3, 39.8, 116.5, 40.0)
});
try {
  const heights = heightMap.readHeights();
} finally {
  heightMap.destroy();
}
```

Split regions that cross the antimeridian before generating height maps. Use `sampleTerrainMostDetailed` for individual elevation queries.

`HeatLayer` wraps an experimental canvas heatmap engine. `WindLayer` is a placeholder.

### 4. Interactive measurements

Run `pnpm --filter cesium-examples dev` and append `?id=measurement` to the development URL to open the [offline terrain demo](apps/cesium-examples/gallery/cesium/measurement). Reuse one tool per Viewer.

```ts
import { MeasurementTool } from "cesium-exts";

const tool = new MeasurementTool(viewer, { sampleSpacing: 30, maxSamples: 512 });
const unsubscribe = tool.changed.addEventListener(({ type, result }) => {
  if (result) console.log(type, result.text, result.profile);
});
tool.start("profile");

async function exportMeasurements() {
  await tool.whenIdle();
  return JSON.stringify(tool.exportGeoJSON());
}

function dispose() {
  unsubscribe();
  tool.destroy();
}
```

Click to add points. Fixed counts finish automatically for `coordinate` (one), `distance`, `horizontal`, `height`, `triangle` (two) and `angle` (three). Right-click or press Enter to finish a `polyline`, `area` or `profile`. Backspace removes the last point and Escape cancels drawing or dragging. Drag completed nodes to edit them. Call `dispose()` before destroying the Viewer.

- Use `tool.add(mode, positions)` or `tool.setPositions(id, positions)` with Cartesian coordinates. Access `tool.results` and remove individual results with `tool.clear(id)` or all results with `tool.clear()`. Standalone calculations use `calculateMeasurement(mode, positions)` and `formatMeasurement(mode, values, units)`.
- `tool.setUnits({ length: "km", area: "ha", angle: "rad" })` and `tool.setStyle({ pointSize: 12, showSegments: false })` update the display. Raw measurements use meters, square meters and degrees. Heights are ellipsoidal. Area approximates the ellipsoidal footprint of a simple polygon and ignores relief.
- Pass `{ clampToGround: true }` to `start` or `add` for terrain sampling. Profiles always use terrain. The `sample` event reports the refined result after `finish` or `edit`. A `fallback` terrain status indicates loaded or interpolated elevations. Providers without availability data use `terrainLevel` (default 12). Add intermediate nodes for nearly antipodal geodesic segments.

## Key Entry Points (for Issue Location)

| File                                                | Purpose                                                            |
| :-------------------------------------------------- | :----------------------------------------------------------------- |
| `packages/cesium-exts/index.ts`                     | Library external export entry                                      |
| `packages/cesium-exts/tsdown.config.ts`             | Library bundling config (ESM/CJS, external cesium, d.ts)           |
| `packages/cesium-exts/types/cesium-extensions.d.ts` | Supplementary type declarations for Cesium internal rendering APIs |
| `packages/vite-cesium-plugin/src/index.ts`          | Cesium integration plugin main body                                |
| `apps/cesium-examples/vite.config.ts`               | Example app build and plugin assembly                              |
| `apps/cesium-examples/src/util/IframeBridge.ts`     | Communication bridge between editor and preview iframe             |
| `pnpm-workspace.yaml` / `turbo.json`                | Workspace and task orchestration configuration                     |

## Adding Examples

The gallery highlights the selected example. Copy its URL with the `?id=` parameter to share it.

Create under `apps/cesium-examples/gallery/cesium/<example-name>/`:

- `sandcastle.yaml`: Metadata such as title, tags, etc.
- `index.html`: DOM structure (can use `__CESIUM_BASE_URL__` placeholder)
- `main.js`: Example logic
- `thumbnail.jpg`: Thumbnail (can reuse `placeholder-thumbnail.jpg` if missing)

## Adding a Package

1. Create a package in `packages/<name>/`, set `type: "module"`.
2. `tsconfig.json` extends `@repo/config-typescript/base.json` (or `node.json` / `react.json`).
3. `eslint.config.js` reuses `@repo/config-eslint/base`.
4. Write external dependencies uniformly as `catalog:<group>`, internal dependencies as `workspace:*`.
5. Align script names with turbo tasks: `build`, `check-types`, `lint`, `test`, `clean`.

## Conventions

- The root directory only contains engineering orchestration and public configurations; `packages/*` produce reusable capabilities and do not reverse-depend on `apps/*`.
- Cesium is declared as a `peerDependency` in both libraries and plugins to prevent multiple Cesium instances in the application.
- Commit messages are verified by husky + `scripts/verify-commit.sh`, automatically executing Prettier and ESLint before committing.
