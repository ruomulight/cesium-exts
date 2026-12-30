# cesium-exts 开发指南

本指南适用于整个仓库。项目用 pnpm workspace 和 Turborepo 管理 Cesium 扩展库、两个 Vite 插件和一个 Sandcastle 示例应用。修改前先看 `git status --short`，保留已有改动。遇到文档和实现不一致时，用各包的 `package.json`、实际导出和可执行脚本核实行为。

## 先定位改动

| 要改什么                               | 从哪里开始                                                                                 | 需要一起检查什么                                                                                                 |
| -------------------------------------- | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| 扩展库的公共 API                       | [packages/cesium-exts/index.ts](packages/cesium-exts/index.ts)                             | 模块入口、导出类型、调用示例、构建产物和测试                                                                     |
| 雷达、发光墙、测量、地形、大气、体积云 | [packages/cesium-exts/src/](packages/cesium-exts/src/)                                     | 对应模块的资源释放和画廊示例                                                                                     |
| Cesium 静态资源、加载方式、基础路径    | [packages/vite-cesium-plugin/src/index.ts](packages/vite-cesium-plugin/src/index.ts)       | 开发服务和生产环境的脚本、样式、Worker 请求                                                                      |
| 源码热更新、导入改写、iframe 模板      | [packages/vite-cesium-sandcastle/src/](packages/vite-cesium-sandcastle/src/)               | [应用插件配置](apps/cesium-examples/vite.config.ts) 和 [bucket 模板](apps/cesium-examples/templates/bucket.html) |
| 画廊、Monaco 编辑器、预览与分享        | [apps/cesium-examples/src/App.tsx](apps/cesium-examples/src/App.tsx)                       | `src/hooks/`、`src/components/`、`src/util/`                                                                     |
| 新增或修改可运行示例                   | [apps/cesium-examples/gallery/cesium/](apps/cesium-examples/gallery/cesium/)               | [示例发现逻辑](apps/cesium-examples/src/util/gallery.ts) 和 `?id=<目录名>`                                       |
| 共享配置、依赖或任务                   | [tooling/](tooling/)、[pnpm-workspace.yaml](pnpm-workspace.yaml)、[turbo.json](turbo.json) | 实际使用这些配置的包和应用                                                                                       |

根目录负责工程编排和共享配置。`packages/*` 可以被应用使用，不能反向依赖 `apps/*`。把可复用的逻辑放进库，把面板、演示数据和场景预设留在示例中。

## 环境与命令

以下命令均从仓库根目录执行。使用 Node.js `>=22.22.1` 和 pnpm，`packageManager` 固定为 `pnpm@10.12.1`。首次安装运行 `pnpm install`，只按现有锁文件安装可用 `pnpm install --frozen-lockfile`。已有可用依赖时无须重复安装。`.npmrc` 开启了严格引擎检查，运行脚本时也可能自动补装未同步的依赖。

| 目的                         | 命令                                                                                            |
| ---------------------------- | ----------------------------------------------------------------------------------------------- |
| 启动示例，使用终端打印的地址 | `pnpm --filter cesium-examples dev` 或 `pnpm dev`                                               |
| 核心库类型检查、静态检查     | `pnpm -C packages/cesium-exts check-types`、`pnpm -C packages/cesium-exts lint`                 |
| 检查 Cesium 插件             | `pnpm --filter vite-cesium-plugin check-types`、`pnpm --filter vite-cesium-plugin lint`         |
| 检查 Sandcastle 插件         | `pnpm --filter vite-cesium-sandcastle check-types`、`pnpm --filter vite-cesium-sandcastle lint` |
| 检查示例应用                 | `pnpm --filter cesium-examples check-types`、`pnpm --filter cesium-examples lint`               |
| 构建并预览示例应用           | 先运行 `pnpm --filter cesium-examples build`，再运行 `pnpm --filter cesium-examples preview`    |
| 跨包检查                     | `pnpm check-types`、`pnpm lint`、`pnpm build`、`pnpm test`                                      |
| 检查格式                     | 指定文件用 `pnpm exec prettier --check AGENTS.md`，全仓用 `pnpm format:check`                   |

### 核心库测试

根工作区和核心库都叫 `cesium-exts`。只操作核心库时用 `-C` 明确目录。**大多数测试导入 `../dist/index.mjs`，改源码后先重新构建**，否则可能验证到旧代码。根目录的 `pnpm test` 由 Turbo 自动安排前置构建。直接运行包脚本时按以下顺序执行。

```sh
pnpm -C packages/cesium-exts build
pnpm -C packages/cesium-exts test
```

构建后也可单独运行 `node --test packages/cesium-exts/test/measure-geometry.test.mjs`。测试放在 [test/](packages/cesium-exts/test/)，使用 `node:test` 和 `node:assert/strict`。优先从构建入口验证公共 API，内部纯函数可参考 `volumecloud-noise.test.mjs` 直接导入源码。涉及浏览器或网络的逻辑参考 `measure-tool.test.mjs`、`measure-terrain.test.mjs`，用最小场景和可控的瓦片响应复现问题，测试结束后恢复全局对象和监听器。

### 按改动选择验证范围

- 只改**文档**时，检查改动文件的 Prettier 格式、相对链接、命令和 API 名称。
- 改动**核心库**时，运行库的类型检查、lint、构建和相关测试。修复缺陷时尽量补可复现的回归用例。涉及渲染或交互时再运行对应示例。
- 改动**应用或画廊**时，检查应用并打开目标示例。画廊的 JS 以原文加载，应用的 TypeScript 检查无法验证它是否能在 iframe 中执行。
- 两个 **Vite 插件**都只有 `check-types` 和 `lint` 脚本。改动后用示例应用验证开发服务和生产构建，尤其是资源路径、导入和热更新。
- 改动**共享配置或依赖**时，对受影响的工作区运行检查。影响面较大时用跨包命令。当前只有核心库声明了 `test` 脚本。

## 编码与依赖约定

- 沿用所在模块的 TypeScript、ESM 和中文注释风格。对公开参数说明单位、默认值、取值范围、异步行为和资源归属。注释重点解释坐标变换、算法假设和兼容性处理。
- 核心库使用[独立的严格配置](packages/cesium-exts/tsconfig.json)，开启 `noUncheckedIndexedAccess` 和 `exactOptionalPropertyTypes`。处理索引越界，区分省略可选属性和显式传入 `undefined`。应用与插件开启 `erasableSyntaxOnly`，避免在这些包中引入需要运行时转换的 TS 语法。
- 纯类型使用 `import type` 或内联 `type`，由 ESLint 的 perfectionist 规则处理导入分组和排序。根目录没有统一的 ESLint 入口，单文件检查在所属包执行，例如 `pnpm -C packages/cesium-exts exec eslint src/measure/MeasurementTool.ts`。
- [Prettier 配置](tooling/config-prettier/src/index.ts)使用 2 空格、120 列、双引号、分号、无尾逗号和 LF。需要修复时只格式化本次改动的文件，避免 `pnpm format`、`pnpm lint:fix` 引入无关差异。
- 工作区依赖用 `workspace:*` 或 `workspace:^`。新增外部依赖优先复用 `pnpm-workspace.yaml` 的 `catalog:<group>`。版本变更用 pnpm 同步 `pnpm-lock.yaml`，检查锁文件差异。Cesium 版本以 `catalogs.cesium` 为准。
- 新包使用 `"type": "module"`，按运行环境选择 `@repo/config-typescript` 的预设，复用 `@repo/config-eslint`。按需提供与 Turbo 同名的脚本。修改环境变量时留意 Turbo 的 `envMode: "strict"` 和应用的 `env/` 目录，不要将令牌写入示例、分享链接或提交内容。

## 开发核心库

以下路径相对 `packages/cesium-exts/`。

### 模块与公共 API

1. 在对应领域实现功能。新图元参考 `src/effect/radar/` 和 `src/effect/wall/`，将选项类型、图元实现和着色器分开。无状态函数放在 `src/utils/<领域>/`。
2. 从模块的 `index.ts` 具名导出，再由包根 `index.ts` 显式导出值和类型。工具函数还要经过 `src/utils/index.ts`。应用通过 `"cesium-exts"` 导入，避免依赖未公开的内部路径。
3. 改动公共接口时搜索已有调用方，核对参数默认值、单位、返回类型、事件和销毁行为。同步相关示例、测试和中英文使用说明。`src/visualization/heatmap/engine/` 目前没有包根导出，`WindLayer` 仍是占位实现。
4. 区分入口与构建产物。[包清单](packages/cesium-exts/package.json)的主入口指向 `index.ts`，另有 `./version` 和 `./package.json` 子路径。[tsdown 配置](packages/cesium-exts/tsdown.config.ts)生成 ESM、CJS 和声明文件，并复制月球贴图和扩展声明。新增运行时资源时同时验证源码加载和打包后的相对路径。

### Cesium 与 GPU 资源

- 应用提供 Cesium。直接依赖 Cesium 的库和插件将其声明为 peer，核心库打包保持外部化。运行时代码使用从 `"cesium"` 静态导入的命名空间或具名成员，方便预览环境重用同一份引擎。
- 优先使用 Cesium 公开 API。依赖内部渲染接口时核实当前安装版本，在 [types/cesium-extensions.d.ts](packages/cesium-exts/types/cesium-extensions.d.ts) 集中补充必要声明。升级 Cesium 时复查这些声明、着色器内置变量和实际渲染。
- 直接挂载到 Viewer 的工具通常采用 `constructor(viewer, options)` 和可重复调用的 `destroy()`。只清理自己创建的图元、数据源、事件、后处理阶段、纹理和帧缓冲。注意集合移除时是否已自动销毁资源，恢复接管前的相机输入与场景设置。
- 处理初始化失败、异步任务未完成就销毁、连续创建与卸载的情况。避免过期回调重新挂载对象。逐帧代码复用临时对象和 GPU 资源，避免无条件重建纹理、编译着色器或同步读回。

### 交互测量

- 在 `src/measure/` 中，`modes.ts` 定义节点数量，`core/` 负责几何计算与格式化，`interaction/` 负责输入和绘制。增加模式时同时检查 `types.ts`、`MeasurementTool.ts`、`terrain.ts` 和 `geojson.ts`。
- 原始值使用米、平方米和度，显示单位由格式化层处理。贴地预览只查询已加载的地形，提交后的采样状态从 `pending` 变为 `sampled` 或 `fallback`。导出最终结果前等待 `tool.whenIdle()`。验证在采样期间编辑、清除或切换地形源时，旧结果不会覆盖新状态。

### 地形高度图

- WebGL 和 WebGPU 共用 `src/utils/terrain/resolveTiles.ts`。矩形按弧度传入，跨日期变更线时先拆分。保持两个后端的行列方向和通道含义一致，首行在南侧，R 为椭球高，A 为覆盖标记。未覆盖处读回 `NaN`。
- WebGL 用 `readHeights()`，WebGPU 用 `readHeightsAsync()`。在 `finally` 中销毁高度图，传入的 `GPUDevice` 由调用方管理。

### 大气与体积云

- 每个 Scene 同时只允许一个活动的 `AtmosphereSystem`。用 `const clouds = new CloudPrimitive(options)` 创建云层，再交给 `new AtmosphereSystem(viewer, { clouds })` 挂载，不要再加入 `scene.primitives`。处理 `atmosphere.ready` 的成功、失败与取消，在 Viewer 销毁前调用 `atmosphere.destroy()`。
- 修改渲染顺序时一起检查 `src/atmosphere/hillaire/`、`src/volumecloud/rendering/` 和对应着色器。留意深度遮挡、时域历史失效、近景步进和轨道视角之间的过渡。管线说明见[体积云文档](packages/cesium-exts/src/volumecloud/README.md)。`src/volumecloud/doc/` 存放参考资料，检索和格式化代码时可排除该目录。

## 开发示例和预览

以下路径相对 `apps/cesium-examples/`。应用使用 React、Vite、Tailwind CSS 和 Monaco，`@/` 指向应用的 `src/`。开发预览直接加载核心库源码，无须先构建库。

### 添加画廊示例

1. 在 `gallery/cesium/<example-name>/` 建立目录。参考 [glow-wall](apps/cesium-examples/gallery/cesium/glow-wall/) 的结构。目录名是 `?id=` 的值，保持唯一，改名会影响已有分享链接。画廊通过 `import.meta.glob` 自动发现示例。
2. `sandcastle.yaml` 中的 `title` 和 `description` 必须是字符串，`labels` 可填字符串数组。为卡片提供 `thumbnail.jpg`。加载器按此固定文件名取图，缺图时回退到公共占位图。
3. `index.html` 写非空的 DOM 和样式片段，例如 `<div id="cesiumContainer" class="fullSize"></div>`。`main.js` 写可由浏览器直接执行的 JavaScript。两个文件以原文读取，缺失或为空时该条目会被跳过。
4. 在脚本中使用 `import * as Cesium from "cesium"` 和 `import { ... } from "cesium-exts"`。可从 `"tweakpane"` 导入面板组件。增加其他裸模块导入时需解决 iframe 的模块映射和生产部署路径，单在应用中安装依赖无法使其在预览中可用。
5. 示例图片放在示例目录内，在 `main.js` 里用 `"./arrow.png"` 这样的字面路径。`src/util/gallery.ts` 只在脚本中替换 png、jpg、jpeg、gif、webp、svg 路径，排除 `thumbnail.jpg`。示例 HTML 由 iframe 注入，不能依赖宿主模板的占位符替换。

### 调试编辑器与插件

- 如果**编辑后预览内容不对**，先检查 `src/hooks/useCodeState.ts` 中的草稿和已运行内容。仅输入文本不应重载场景。分享链接的生成与恢复由 `src/hooks/useUrlSharing.ts` 和 `src/util/Helpers.ts` 处理，分别检查画廊 `?id=` 和自定义代码的 URL hash。
- 如果 **iframe 没有执行代码**，检查 `src/components/Bucket/Bucket.tsx` 与 `src/util/bucket-client.ts` 的通信。iframe 就绪后发出 `bucketReady`，父页面再发送 `runCode`。保留 `src/util/IframeBridge.ts` 的消息来源校验、DOMPurify 对 HTML 的清理、控制台回传和卸载时的监听器清理。
- 如果**源码改动没有生效**，检查 `vite-cesium-sandcastle` 的 `exts-dev.ts` 是否发送 `cesium-exts:update`，以及 Bucket 是否重跑预览。库源码和示例脚本共用 `imports.ts` 的 `rewriteCesiumImports`，将导入改写为对 `globalThis.Cesium` 的引用。修改导入规则时验证两条路径。
- 如果**只有生产预览报缺少导出**，检查 `templates/bucket.html` 中的 import map 是否位于模块脚本之前。插件的 `shared.ts` 注册独立入口，保留 `preserveEntrySignatures: "strict"` 以免库导出被移除。`sandcastle.ts` 把带哈希的 `cesium-exts` 和 `bucket-client` 地址写回模板。修改入口时同步检查 `vite.config.ts`、模板引用和插件的匹配逻辑。

### 浏览器验证

从终端给出的地址打开对应的 `?id=`。先确认示例可加载，再按改动检查以下场景。

| 改动           | 重点验证                                                                                                      |
| -------------- | ------------------------------------------------------------------------------------------------------------- |
| 测量           | `?id=measurement` 使用离线模拟地形。检查加点、撤销、完成、拖动取消、相机恢复和切换地形后的结果。              |
| 图元与贴图     | 用 `?id=radar-scan`、`?id=glow-wall` 检查参数更新、多实例、贴图请求和重复运行。                               |
| 大气与体积云   | 对照 `?id=atmosphere` 与 `?id=volumecloud`，固定时间和视角比较地面、穿云、轨道视角及移动后的残影。            |
| 地形与 WebGPU  | `?id=terrain-height-map` 依赖在线地形。`?id=terrain-runoff` 还需要支持 WebGPU 的浏览器和 HTTPS 或 localhost。 |
| 编辑器或通信   | 切换示例，修改 JS 和 HTML 后运行，检查控制台、重复运行和通过分享链接恢复代码。                                |
| 插件或资源路径 | 分别在 dev 和 preview 打开同一示例，检查浏览器控制台、网络请求和开发时的热更新。                              |

插件遇到部分文件复制错误时只记录日志。默认生产配置下，检查 `dist/templates/bucket.html` 中不再残留 `__CESIUM_BASE_URL__`、`__CESIUM_EXTS_URL__`、`__TWEAKPANE_URL__` 或 `../src/util/bucket-client.ts`。确认引用的 JS 文件、`dist/public/tweakpane.min.js` 和 `dist/cesium/` 下的 `Cesium.js`、`Assets`、`ThirdParty`、`Widgets`、`Workers` 均存在。

## 交付与提交

- 回看 `git status --short` 和 `git diff --check`，单独检查新增文件。不要手改或提交 `dist/`、`.turbo/`、`node_modules/` 等生成内容。说明实际运行的检查和结果，区分构建验证与浏览器实测，注明网络、设备或环境造成的验证缺口。
- 对外行为变化时核对 [README.md](README.md)、[README_CN.md](README_CN.md) 和[示例应用说明](apps/cesium-examples/README.md)。仅修改适用的段落，保留各文件的语言。
- 需要提交时，Husky 的 `pre-commit` 运行 lint-staged，按文件类型执行 Prettier 和所属工作区的 ESLint 自动修复。首行遵循 [scripts/verify-commit.sh](scripts/verify-commit.sh) 的 `type(scope): message` 或 `type: message`，例如 `fix(measure): 修复取消拖动后相机输入未恢复的问题`。
- 发布相关任务使用 Changesets。执行前核实仓库的 Changesets 配置与发布范围。`pnpm run version` 会更新版本，`pnpm release` 会构建并发布，日常验证无需执行。
