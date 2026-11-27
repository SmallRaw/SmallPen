# SmallPen 全面重构、减负与架构抽象任务书

> 本文档可直接分派给多人并行执行，覆盖两条独立战线：
> - **Part A（U1–U4）· 上游 Penpot 补丁瘦身**：把对 Penpot 上游代码的侵入压到最低，降低频繁 rebase 到 `upstream/develop` 的冲突率。
> - **Part B（C1–C6）· SmallPen 自身核心代码清理与抽象**：清理 0.1 JSON 时代残留的大量死代码与多代重叠实现，把 ~7.3 万行核心业务代码收口到清晰、可维护的模块边界。

---

## 0. 全局代码体检现状

### 0.1 上游侵入面（相对 `upstream/develop`，已完成第一轮收口）
执行 `cd smallpen && npm run check:footprint` 可随时查看实时基线：
- **上游外新增文件**：5 个（`.github/workflows/smallpen.yml` + 4 个 `common/src/app/common/render_wasm/*`）
- **修改的上游文件**：111 个，总改动 `+2,369 / -870` 行（其中真正改到上游业务源码约 ~1,400 行）
- **已归零的高冲突区**：`frontend/translations/*.po`（已改为 `smallpen/translations/` overlay）、`exporter/`（3 个文件已完全还原）、`docs/adr/`（已归拢）。

### 0.2 SmallPen 自身核心代码体量（零 rebase 冲突区，但历史包袱集中在此）

| 模块 | 文件数 | 代码行数 | 主要痛点 |
| :--- | :---: | :---: | :--- |
| `smallpen/packages/core/src` | 54 | **29,493** | 含 7,587 行 `package.mjs`、~20 种已无生产调用的 0.1 Operation、3 个废弃领域模型、3 代重叠的 Design System 实现、11 个碎片化 Token 文件 |
| `smallpen/packages/penpot-adapter/src` | 3 | **9,006** | `changes.mjs` 单文件 7,522 行 / 180 个函数；内联 ~270 行 2D 矩阵算法；与 `html-format`、`projection.cljs` 重复维护三遍属性映射 |
| `smallpen/apps/cli/bin` | 18 | **8,595** | 0.2 仅剩 7 个读/检命令，但保留了大量 0.1 写命令回执、多级分组路由与复杂参数框架（`smallpen.mjs` 3,521 行） |
| `smallpen/packages/local-package/src` | 21 | **6,433** | 职责相对清晰（文件读写、写锁、缓存、渲染），以小幅清理为主 |
| `smallpen/apps/background/src` | 11 | **3,461** | `server.mjs` 1,767 行；含无调用方的 1 代 `/v1/ui/catalog`、`/v1/ui/design-system` 路由 |
| `smallpen/apps/web/src` & `desktop/src` | 13 | **2,427** | 相对轻薄 |
| `frontend/src/app/main/smallpen*` | 53 | **13,821** | `projection.cljs` 2,901 行、`smallpen.cljs` 1,669 行、`ui/tokens/matrix.cljs` 1,508 行 + 1,004 行 SCSS |
| **生产代码小计** | **173** | **~73,236** | — |
| 测试代码（`smallpen/test` + `frontend/.../smallpen`） | 149 | **~44,734** | 大量测试仍在构造 0.1 JSON fixture 并覆盖已废弃的 Operation |

---

## 1. 任务总览与多人并行分派建议

| 编号 | 战线 | 任务主题 | 优先级 | 预计净减负 | 可并行分组 |
| :--- | :---: | :--- | :---: | :---: | :---: |
| **U1** | 上游 | 收口前端能力开关与事件拦截（消除重缩进与散落补丁） | P0 | 上游 -4~10 文件 | 组 1（前端） |
| **U2** | 上游 | 收口前端上游 `.scss` 侵入与 Token 表单 / History 补丁 | P1 | 上游 -6~10 文件 | 组 1（前端） |
| **U3** | 上游 | 消除 `render_wasm/api.cljs`（-302 行）热点并分离上游通用修复 | P0 | 上游消除最大冲突源 | 组 2（渲染） |
| **U4** | 上游/CI | 补齐 CI 门禁、修复 WIP i18n/Stylelint 报错与 Git 3 层提交栈 | P0 | 锁死边界防回退 | 组 2（工程） |
| **C1** | 核心 | 砍掉 `core` 中 ~20 种无生产调用的 0.1 Operation、Intent Actions 与废弃 3 领域（`requirements`/`scenarios`/`contexts`） | P0 | **-4,500 ~ -6,500 行** | 组 3（Core） |
| **C2** | 核心 | 收敛 3 代重叠的 Design System 实现（淘汰 1 代孤儿路由与画布模型） | P0 | **-1,500 ~ -2,000 行** | 组 3（Core） |
| **C3** | 核心 | 统一属性映射表（Codec Table）+ 抽离几何矩阵库 + 拆解 `penpot-adapter`（9k 行） | P1 | 消除 3 处重复映射与漂移 | 组 4（Adapter） |
| **C4** | 核心 | 精简 0.2 CLI（8.6k 行 → ~4k 行）并按 7 个命令拆模块 | P1 | **-3,500 ~ -4,500 行** | 组 4（CLI） |
| **C5** | 核心 | 整合碎片化 Token 模块（JS 11 文件 + CLJS 11 文件）并拆分 `matrix.cljs` | P1 | 文件数减半，边界清晰 | 组 1/3 |
| **C6** | 核心 | 拆分剩余巨型文件（`package.mjs`、`smallpen.cljs`、`projection.cljs`、`server.mjs`）并统一 0.2 测试 fixture | P2 | 单文件 < 1,000 行，测试提速 | 组 3/4 |

> **协作铁律**：
> 1. **先做减法（C1/C2/C4），再做拆分与抽象（C3/C5/C6）**——不要把死代码搬进新文件里。
> 2. **只做渐进重构，严禁推倒重写**：每完成一个小步就跑全量测试，保证 0.2 HTML 读写、渲染、撤销重做、本地保存始终绿灯。
> 3. **前端上游改动约束**：`smallpen/enabled?` 为 `false` 时，Penpot 上游行为必须 100% 不变（由 `frontend-tests.smallpen.upstream-inert-test` 守卫）。
> 4. **测试命令规范**：禁止把测试输出直接管道给 `head`/`tail`/`grep`，须先重定向到 `/tmp/*.txt` 再读取。

---

# Part A · 上游 Penpot 补丁瘦身（降低 Rebase 冲突）

## U1 · 收口前端能力开关与事件拦截（P0）

### 现状问题
1. `:plugins` / `:mcp` / `:comments` / `:presence` / `:remote-history` 的 `(smallpen/capability-enabled? ...)` 散落在 7 个上游 UI 文件中，且多处套 `(when ...)` 导致上游 10~30 行 Hiccup 整体重缩进（rebase 极易冲突）。
2. DS 只读页的编辑拦截（`app.main.smallpen.edit-policy`）分散在 `drawing.cljs`、`edition.cljs`、`media.cljs`、`transforms.cljs`、`clipboard.cljs` 等 5+ 个 `data/workspace/*` 文件里。

### 具体任务
1. **在边界关闭原生 feature/flag**：在 `frontend/src/app/main/features.cljs` / `app/config.cljs` 于 SmallPen 初始化时统一关闭 `:mcp` 与 `"plugins/runtime"`，删除 `main_menu.cljs`（6 处）和 `top_toolbar.cljs`（2 处）中重复的 `:plugins`/`:mcp` 判断。
2. **消除上游 Hiccup 整块重缩进**：
   - `frontend/src/app/main/ui/workspace.cljs`（第 106–127 行）
   - `frontend/src/app/main/ui/workspace/main_menu.cljs`（第 422 行 `display-comments`）
   - `frontend/src/app/main/ui/workspace/top_toolbar.cljs`（第 394、412 行）
   - `frontend/src/app/main/ui/workspace/colorpicker/color_inputs.cljs`（第 312 行 `input*`）
3. **Potok 事件拦截集中化**：在 `app.main.store` 或 SmallPen 启动时的事件派发边界统一拦阻被禁止的事件类型，尽量把 `drawing.cljs`、`media.cljs`、`shortcuts.cljs`、`edition.cljs`、`transforms.cljs` 恢复为 0~2 行改动。

### 验收标准
- 上述 4 个 UI 文件无大段上游代码块重缩进；`data/workspace/*` 至少减少 4 个上游修改文件。
- `frontend` 全量 CLJS 单元测试（含 `upstream-inert-test`、`shell-test`、`dse-test`）与 `smallpen` `npm run test:ci` 全部通过。

---

## U2 · 收口前端上游 `.scss` 侵入与 Token 表单 / History 补丁（P1）

### 现状问题
1. 6 个上游 `.scss` 文件仅因 `[data-smallpen-compact]` 紧凑样式而被改动（共 +49 行）：`title_bar.scss`、`assets/colors.scss`、`assets/common.scss`、`assets/components.scss`、`assets/file_library.scss`、`assets/typographies.scss`。
2. `generic_form.{cljs,scss}`（+58/-22、+36）、`modals.{cljs,scss}`（+23/-9、+11）、`history.cljs`（+34/-15）、`sidebar.cljs`（+68/-23）的上游改动仍偏重。

### 具体任务
1. 把 6 个上游 `.scss` 中的 `[data-smallpen-compact]` 覆写统一集中到 `frontend/src/app/main/smallpen/ui/compact_overrides.scss`（通过 `data-*` 属性或 CSS 变量覆盖），将这 6 个上游 `.scss` 文件还原为 **0 改动**。
2. 将 `generic_form.cljs` 中的 SmallPen 逻辑（`value-only?` / `value-context` / 提示条）抽离到 `frontend/src/app/main/smallpen/ui/token_modal.cljs`。
3. 评估在 `sidebar.cljs` 入口处对 `(smallpen/enabled?)` 切换 SmallPen History 包装组件，减少对 `sidebar/history.cljs` 内部的 8 处侵入。
4. 将 `sidebar.cljs` 新增的右侧栏折叠逻辑抽成独立子组件。

### 验收标准
- 6 个 `[data-smallpen-compact]` 上游 `.scss` 文件归零；`generic_form.cljs` / `history.cljs` / `sidebar.cljs` diff 缩减 50% 以上。
- `cd frontend && pnpm run build:app:assets && pnpm run lint:scss` 与前端全量测试通过。

---

## U3 · 消除 `render_wasm/api.cljs`（-302 行）冲突热点并分离上游通用修复（P0）

### 现状问题
1. `frontend/src/app/render_wasm/api.cljs` 被删减了 302 行（抽到了 `common/src/app/common/render_wasm/api/{geometry,layout,text_layout}.cljs`），而该文件是 Penpot 上游改动最频繁的核心文件之一，rebase 冲突成本极高。
2. 底层引擎/框架的纯 Bugfix 混在 SmallPen 分支中：`render-wasm/src/`（5 文件）、`common/`（10 文件）、`ds/controls/select.cljs`、`modifiers.cljs`、`shape_layout.cljs`、`custom_stroke.cljs`。

### 具体任务
1. **消除 `api.cljs` 大段删减**：
   - 方案 A（推荐）：还原 `frontend/src/app/render_wasm/api.cljs` 的大段删减（只保留 `precision/size-preserving-range` 必要修复），将 `headless.cljs` 所需布局/几何序列化迁入 `frontend/src/app/main/smallpen/wasm/`，并加一份 FFI 签名一致性单测防止漂移。
   - 方案 B（若坚持单份共享）：将 4 个 `common/src/app/common/render_wasm/*` 整理成独立上游 PR 提给 `penpot/penpot`。
2. **分流上游通用 Bugfix**：对 `render-wasm/`、`common/`、`select.cljs`、`modifiers.cljs`、`shape_layout.cljs`、`custom_stroke.cljs` 逐项标记“可提上游 PR 的通用修复”与“SmallPen 定制扩展（如 `:typography-overrides`）”，为后续 Git 分层提交做准备。

### 验收标准
- `frontend/src/app/render_wasm/api.cljs` 删除行数降至 `< 20`（方案 A）；重建 `smallpen-render` + `build:app:renderer` 后，`smallpen` 全量渲染测试与 `render-wasm` Rust 测试全绿。

---

## U4 · 补齐 CI 门禁、清理 WIP 检查报错与 Git 分层提交栈（P0）

### 具体任务
1. **修复当前 WIP 中的 19 处硬编码中文**（运行 `cd smallpen && npm run check:i18n` 可直接定位）：
   - `frontend/src/app/main/smallpen/component_preview.cljs`（18 处）
   - `frontend/src/app/main/smallpen/ui/toolbar.cljs`（1 处）
   - 全部改为 `(tr "smallpen.preview.*")` 并补齐 `smallpen/translations/{en,zh_CN,zh_Hant}.po`。
2. **清理 47 个未使用的 SmallPen 翻译词条告警**：核对 `check:i18n` 输出的 47 个未引用词条，删除已废弃的旧词条。
3. **修复 8 处 SmallPen SCSS Stylelint 报错**：
   - `frontend/src/app/main/smallpen/dse.scss`（2 处空行）
   - `frontend/src/app/main/smallpen/token_import.scss`（6 处：`px` → `px2rem`、`25%` → `0.25`、注释空行）
4. **CI 接入守门**：在 `.github/workflows/smallpen.yml` 中加入 `npm run check:footprint` 和 `npm run check:i18n`，并在 `smallpen/scripts/check-upstream-footprint.mjs` 中为修改文件数/行数加上预算上限。
5. **下次 rebase 前整理 3 层 Git Patch Stack**（开启 `git config rerere.enabled true`）：
   - Layer 1: `upstream-fixes`（可回馈上游的引擎/布局 Bugfix）
   - Layer 2: `smallpen-hooks`（对上游文件的极简钩子，压成单个 commit 一次解冲突）
   - Layer 3: `smallpen-workspace`（`smallpen/`、`frontend/src/app/main/smallpen/**`、`frontend/test/frontend_tests/smallpen/**`，rebase 永远 0 冲突）

### 验收标准
- `cd smallpen && npm run check:i18n`：**0 errors, 0 warnings**。
- `cd frontend && pnpm run lint:scss`：**0 errors**。
- `cd smallpen && npm run check:footprint && npm run check:skills && npm run check:web-capabilities && npm run pack:check` 全绿。

---

# Part B · SmallPen 自身核心代码清理、抽象与重构

## C1 · 彻底清理 0.1 废弃 Operation、Intent Actions 与 3 个废弃领域模型（P0，减负最大）

### 核心诊断（已核实）
1. **超过一半的 Operation 已无任何生产调用方**：
   - 0.2 改成 HTML 后，AI CLI 不再调用 Operation Batch；当前唯一的生产调用方是 `penpot-adapter/src/{changes,variants}.mjs`（仅使用约 **25 种** Operation）。
   - 以下 **~20+ 种 Operation** 在生产代码中 **0 调用**，仅在 `package.mjs`（7,587 行）、`operation-schema.mjs`（1,346 行）、`capabilities.mjs` 和 0.1 旧测试里空转：
     - 废弃领域：`put-context-file`、`delete-context-file`、`put-requirement-file`、`delete-requirement-file`、`put-scenario`、`delete-scenario`
     - 旧细粒度 Token 写操作（编辑器现统一走 `replace-token-library` + `set-token-value` + `set-active-token-themes`）：`put-token`、`remove-token`、`deprecate-token`、`put-token-set`、`put-set-token`、`put-token-theme`、`delete-token-set`、`delete-token-theme`
     - 旧 CLI 写操作：`put-screen`、`put-variant`、`delete-variant`、`put-interaction`、`delete-interaction`、`set-token-binding`、`clear-token-binding`、`set-default-screen`、`put-library`、`remove-library`、`set-foundation-dependency`
2. **0.1 CLI Intent Action 声明表已全军废弃（0 调用方）**：
   - `smallpen/packages/core/src/theme-authoring.mjs`（`THEME_INTENT_ACTIONS`，45 行）
   - `smallpen/packages/core/src/local-authoring.mjs` 中的 `COMPONENT_EDIT_ACTIONS`
   - `smallpen/packages/core/src/token-authoring.mjs` 中的 `TOKEN_INTENT_ACTIONS`、`tokenIntentOperations`
   - `smallpen/packages/core/src/prototype-flow.mjs` 中的 `INTERACTION_INTENT_ACTIONS`
3. **3 个 0.1 领域模块在 0.2 HTML 格式中完全不用**（`html-format/package-decode.mjs:1129` 写死 `requirements: [], scenarios: []`；`package-encode.mjs:325` 仅校验 `contexts/requirements/scenarios` 为空）：
   - `smallpen/packages/core/src/requirements-domain.mjs`（208 行）
   - `smallpen/packages/core/src/scenarios-domain.mjs`（284 行）
   - `smallpen/packages/core/src/contexts.mjs`（251 行）
   - 以及它们在 `package.mjs`、`design-read.mjs`、`design-projection.mjs`（`projectScenario`）、`design-validation.mjs`、`catalog.mjs`、`workspace-view.mjs`、`read-output.mjs` 中的全部串联代码。

### 具体任务
1. 核对 `penpot-adapter/src/{changes,variants}.mjs` 与 `apps/background/` 实际发出的 Operation 白名单（确保不误删任何 App 编辑/撤销路径使用的 Operation）。
2. 删除白名单之外的全部 0.1 废弃 Operation 处理器（`package.mjs`）、Schema 定义（`operation-schema.mjs`）、能力声明（`capabilities.mjs`，并重跑 `npm run build:web-capabilities`）和 0.1 Intent Action 表。
3. 删除 `requirements-domain.mjs`、`scenarios-domain.mjs`、`contexts.mjs` 及其全部下游引用（注意：保留 0.2 的 Penpot Token Themes 与页面 `platform` 版本，不要误删）。
4. 清理 `shadows.mjs` 中除 `token-import.mjs` 外的旧 `{x, y}` 兼容分支；删除不再需要测试这些 0.1 废弃能力的旧单元测试。

### 验收标准
- `packages/core/src/` 净减少 **4,500~6,500 行**代码。
- `cd smallpen && npm run build:web-capabilities && npm run check:web-capabilities && npm run build:skills && npm run test:full` 全绿。

---

## C2 · 收敛 3 代重叠的 Design System 实现（P0）

### 核心诊断（已核实）
仓库中目前同时存在 **3 代 Design System 实现**，合计 **3,639 行**：
1. **第 1 代（已成孤儿的独立 UI 后端模型，共 ~1,500 行）**：
   - `smallpen/packages/core/src/design-system.mjs`（263 行，`enumerateWorkbenchCombinations` / `createWorkbenchPreview`）
   - `smallpen/packages/core/src/design-system-canvas.mjs`（681 行，`buildCanvasScene` / `layoutCanvasScene`）
   - `smallpen/packages/core/src/catalog.mjs`（367 行，`createCatalog`）
   - 仅被 `smallpen/apps/background/src/server.mjs` 的 `GET /v1/ui/design-system` 和 `GET /v1/ui/catalog` 调用，**`frontend/` 和 `apps/web/` 中已无任何调用方**！
2. **第 2 代（生成进 Penpot 的虚拟 DS Page，共 ~2,340 行）**：
   - `smallpen/packages/core/src/design-system-page.mjs`（1,594 行）+ `design-system-labels.mjs`（226 行）+ `component-samples.mjs`（178 行）+ `frontend/src/app/main/smallpen/dse.cljs`（341 行）
   - 被 CLI `view --design-system` 和 Penpot 内的 DS Page 共享使用。
3. **第 3 代（当前在研的组件预览工作台，共 ~356 行）**：
   - `smallpen/apps/background/src/design-system-workbench.mjs`（146 行）+ `frontend/src/app/main/smallpen/component_preview.cljs`（210 行）。

### 具体任务
1. **先砍第 1 代孤儿代码**：确认无外部消费者依赖 `/v1/ui/design-system` 和 `/v1/ui/catalog` 后，删除 `design-system.mjs`、`design-system-canvas.mjs`、`catalog.mjs`（保留仍在别处复用的 `aggregateTokenInventory` / `tokenInventoryRows` 若有调用则迁入 `tokens-domain.mjs`）、`workspace-view.mjs` 中的 `createCatalogWorkspace` / `createDesignSystemWorkspace`，以及 `server.mjs` 对应路由和旧测试（`design-system-canvas-*.test.mjs`、`design-system-catalog.test.mjs` 等）。
2. **统一第 2 代与第 3 代的数据源抽象**：
   - 明确产品决策：第 3 代“组件预览页”是否要替代第 2 代“生成进 Penpot 的 DS Page”？（若替代，可进一步退场 `dse.cljs` 与 `edit-policy.cljs` 中大量的 DS Page 锁页补丁，并顺带砍掉前端近 10 个上游文件的 DS Page 钩子！）
   - 若二者短期并存，抽象一份共享的 **Design System Inventory / Specimen 读取层**，避免 `design-system-page.mjs` 与 `design-system-workbench.mjs` 重复遍历 Token 组合与组件变体家族。

### 验收标准
- 第 1 代孤儿代码彻底移除（净减 ~1,500+ 行）；Design System 只有一套清晰的数据模型来源。
- `cd smallpen && npm run test:full` 与前端 `dse-test` / `ds-real-refs-test` / `panorama-probe-test` 全部通过。

---

## C3 · 消除三处重复属性映射，抽象共享 Codec 与几何库，拆解 `penpot-adapter`（P1）

### 核心诊断
目前每次编辑保存都经过多层结构转换，且 **fills / strokes / shadows / typography / layout / corners / transforms / tokenBindings** 的字段映射与默认值归一在 **三个地方各自手写了一遍**：
1. `smallpen/packages/core/src/html-format/{node-decode,node-encode,vocabulary}.mjs`（HTML ↔ Canonical）
2. `smallpen/packages/penpot-adapter/src/changes.mjs`（**7,522 行 / 180 个函数**，Penpot Change → Operation Batch）
3. `frontend/src/app/main/smallpen/projection.cljs`（**2,901 行**，Canonical → Penpot File Data）

同时，`changes.mjs` 第 1672–1940 行自己内联了 ~270 行 2D 仿射矩阵运算（`multiplyMatrix`、`invertMatrix`、`boxMatrix`、`placementFromMatrix`、`relativePlacement` 等）。

### 具体抽象方案
1. **抽离 2D 几何与矩阵纯模块**：将 `changes.mjs` 中第 1672–1940 行的矩阵与相对坐标计算提取为 `smallpen/packages/core/src/geometry.mjs`，配合独立单测，供 `penpot-adapter`、`design-projection`、`layout-inspection` 共享。
2. **建立声明式节点属性规范（Single Source of Truth）**：
   - 在 `packages/core/src/node-schema.mjs` 中集中声明：支持的节点类型、每个属性（fill/stroke/shadow/radius/layout/textStyle/opacity/rotation/tokenBinding）的规范键名、Penpot 属性名、HTML 映射名、默认值与精度归一规则。
   - 用数据驱动表替代 `changes.mjs` 里长达 420 行的 `compileAttribute` 超大 `switch` 和 `projection.cljs` 里的手工对照表，并加一条往返属性契约测试（Canonical → Penpot → Adapter → Canonical 零漂移）。
3. **按职责拆解 `penpot-adapter/src/changes.mjs`（7,522 行 → 6~7 个小模块）**：
   - `compile-paint.mjs`（fills / gradients / strokes / media refs）
   - `compile-text.mjs`（textStyle / typography overrides / plain & rich text content）
   - `compile-geometry.mjs`（基于 `core/geometry.mjs` 的 selrect / transform / parent-relative placement）
   - `compile-tokens.mjs`（appliedTokens / token bindings / detach）
   - `compile-structure.mjs`（add / delete / move / reorder nodes & pages / canvases）
   - `compile-components.mjs`（component mains / instances / overrides，与 `variants.mjs` 对齐）
   - `changes.mjs` 仅保留顶层编译管线编排（< 400 行）。
4. **中期架构评估（可选，需团队评审后启动）**：既然 0.2 规范格式是 HTML，评估是否将编辑器保存从“把 Penpot 增量反编译为 25 种 Operation Batch”演进为更薄的“Node/Tree Diff Patch → 校验 → 原子写 HTML”，以彻底消除中间层的复杂度。

### 验收标准
- `changes.mjs` 拆分为职责清晰的独立模块，单文件 < 1,000 行；2D 矩阵算法有独立单元测试。
- `adapter-*.test.mjs`、`geometry-*.test.mjs`、`web-projection.test.mjs`、`frontend-tests.smallpen.projection-test` 全绿。

---

## C4 · 精简 0.2 CLI（8,595 行 → ~4,000 行）并按命令拆分（P1）

### 核心诊断
0.2 的公开 CLI 已经收口为 **7 个读/检命令**（`init`、`check`、`view`、`export`、`changes`、`token list`、`token export` + `help`/`schema`/`version`），但 `smallpen/apps/cli/bin/` 仍有 18 个文件 **8,595 行**（仅 `smallpen.mjs` 就 3,521 行），里面堆满了 0.1 写命令时代遗留的重型通用基础设施：
- `command-tree.mjs`（275 行）：为几十个嵌套写命令设计的递归多级分组路由（如今 `COMMAND_GROUPS` 只剩 `token` 1 个组、2 个动作！）
- `command-contract.mjs`（807 行）+ `schema.mjs`（~250 行）：保留了 `exactlyOne`、`atLeastOne`、`valuesWhen`、write operation schema 查询等 0.2 已不再触发的校验分支
- `smallpen.mjs` 中的 `compactWriteReceipt`、`publicGuidance` 清洗写回执的逻辑（`reverseEdit`、`inverseBatchHash`、`reuseReminders`、`warningSummary` 等）
- `design-output.mjs`（1,186 行）与 `inspection-output.mjs`（1,041 行）中的重复格式化逻辑

### 具体任务
1. **删除 0.1 写命令专用基础设施**：清理 `smallpen.mjs` 中仅服务于写回执的 `compactWriteReceipt` 死分支、清理 `command-contract.mjs` 中未使用的 `exactlyOne` / `atLeastOne` / `valuesWhen` / `conflictsWith` 规则引擎、简化 `command-tree.mjs` 为扁平路由表。
2. **按命令拆分 `smallpen.mjs`（3,521 行）**：
   - `commands/init.mjs`
   - `commands/check.mjs`（含 `--revert`、`--render`、`--draft`）
   - `commands/view.mjs`（按名称查看 page / component / token / canvas / design-system）
   - `commands/export.mjs`（PNG / wireframe / spec / offline HTML review）
   - `commands/changes.mjs`
   - `commands/token.mjs`（`list` / `export`）
   - `lib/args.mjs`（参数解析）+ `lib/output.mjs`（stdout 预算、临时文件、JSON/文本输出）
   - `smallpen.mjs` 仅保留 CLI 入口分发与错误兜底（< 200 行）。
3. **合并 `design-output.mjs` 与 `inspection-output.mjs` 的公共格式化辅助函数**。

### 验收标准
- `apps/cli/bin/` 总行数降至 4,000~5,000 行以内，单文件 < 800 行。
- `cli-*.test.mjs`、`npm-cli.test.mjs`、`skill-*.test.mjs`、`npm run check:skills`、`npm run pack:check` 全绿。

---

## C5 · 整合碎片化 Token 模块与拆分 `matrix.cljs`（P1）

### 核心诊断
Token 相关逻辑目前在 JS 侧分散在 **11 个文件**、CLJS 侧分散在 **11 个文件**（合计 22 个文件、6,000+ 行），小碎片文件与巨型 UI 文件并存：
- JS 碎片：`theme-authoring.mjs`（45 行，废弃）、`simple-authoring.mjs`（33 行，仅 1 个函数）、`token-attributes.mjs`（114 行）、`token-advice.mjs`（203 行）、`token-authoring.mjs`（249 行）、`token-themes.mjs`（292 行）、`projection-values.mjs`（346 行）、`effective-tokens.mjs`（464 行）、`tokens-domain.mjs`（540 行）、`token-import.mjs`（832 行）、`html-format/tokens-codec.mjs`。
- CLJS 巨型文件：`frontend/src/app/main/smallpen/ui/tokens/matrix.cljs`（**1,508 行**）+ `matrix.scss`（**1,004 行**）。

### 具体任务
1. **收敛 JS Token 模块为清晰 4 层**：
   - `tokens/schema.mjs`：规范类型表（20 种 Canonical Token Type）、Penpot 属性绑定映射（合并 `token-attributes.mjs`）。
   - `tokens/resolver.mjs`：主题选择、激活集合、有效值求值与绑定应用（合并 `token-themes.mjs` + `effective-tokens.mjs` + `projection-values.mjs` + `simple-authoring.mjs` 的 `tokenOptionValues`）。
   - `tokens/codec.mjs`：CSS 编解码与外部 DTCG/Tokens Studio 导入（对齐 `html-format/tokens-codec.mjs` + `token-import.mjs`）。
   - 删除废弃的 `theme-authoring.mjs` 与无用导出；评估 `token-advice.mjs` 是否仍有生产调用（若仅剩旧测试可并入或移除）。
2. **拆分 `frontend/src/app/main/smallpen/ui/tokens/matrix.cljs`（1,508 行）**：
   - `ui/tokens/matrix_cell.cljs`（单元格展示、内联编辑、引用自动补全）
   - `ui/tokens/matrix_header.cljs`（Token Domain 页签、Variant 列管理）
   - `ui/tokens/combination_dialog.cljs`（`combination-dialog*` 独立出来供 `quick_panel.cljs` 直接引用）
   - `ui/tokens/matrix.cljs`（主表骨架与状态编排，< 500 行）。

### 验收标准
- Token 模块职责无重叠，`matrix.cljs` 拆至 < 500 行。
- `smallpen` 所有 `token*.test.mjs`、`layout-token-binding.test.mjs`、`stroke-token-binding.test.mjs`、`penpot-applied-tokens.test.mjs` 与前端 `matrix-test` / `matrix-data-test` / `quick-panel-test` 全绿。

---

## C6 · 拆分剩余巨型核心文件并清理 0.1 测试 Fixture（P2）

### 具体任务
1. **拆分 `smallpen/packages/core/src/package.mjs`**（在完成 C1 减负后，按加载/校验/节点操作/组件操作/页面操作/Token 操作拆为 5~6 个子文件，每个 < 800 行）。
2. **拆分 `frontend/src/app/main/smallpen.cljs`（1,669 行）**：
   - `smallpen/runtime.cljs`（启用状态、能力配置、Desktop/Web 运行时检测）
   - `smallpen/rpc.cljs`（28 个 `rp/cmd!` 本地拦截与分发）
   - `smallpen/sync.cljs`（SSE 监听、串行写队列 `write-queue`、外部修订重载与冲突处理）
   - `smallpen/media.cljs`（本地媒体/字体上传与解析）
   - `smallpen.cljs` 作为精简门面（Facade）重新导出公开 API，避免改动现有调用方。
3. **拆分 `frontend/src/app/main/smallpen/projection.cljs`（2,901 行）**：
   - 拆为 `projection/shapes.cljs`、`projection/tokens.cljs`、`projection/components.cljs`、`projection/pages.cljs`、`projection/design_system.cljs`。
4. **拆分 `smallpen/apps/background/src/server.mjs`（1,767 行）**：
   - 拆为 `http-guard.mjs`（loopback Host/Origin 安全检查）、`routes/sessions.mjs`、`routes/workspace.mjs`、`routes/commits.mjs`、`routes/media.mjs`、`routes/events.mjs`。
5. **测试集瘦身与 0.2 Fixture 统一**：
   - 盘点 `smallpen/test/`（126 个文件，37,751 行）中只构造 0.1 JSON fixture（`manifest.json` + `tokens/dtcg.json` + `screens/*.json`）且重复覆盖同一能力的旧测试，迁移有价值的断言到 0.2 HTML package fixture，删除过时重复测试，目标将全量测试耗时从 ~55s 压缩至 ~25s 内。

### 验收标准
- 全仓库 SmallPen 生产源码单文件均控制在 ~1,000 行以内。
- 遵守 `smallpen/test/architecture.test.mjs` 边界约束（`packages/core/src` 零 `node:*` 依赖）。
- 全量测试（SmallPen + Frontend CLJS + Common JVM）100% 通过。

---

## 2. 推荐推进节奏

```
第 1 周（并行，高 ROI 止血）：
  - 组 1：U1（前端开关与事件拦截收口）
  - 组 2：U3（render_wasm/api.cljs 冲突热点）+ U4（CI 门禁 + WIP i18n/SCSS 清理）
  - 组 3：C1（砍掉 0.1 废弃 Operation & 3 个废弃领域模型）+ C2（砍掉 1 代孤儿 Design System）

第 2 周（并行，核心抽象与减重）：
  - 组 1：U2（上游 SCSS 与 Token 表单/History 收口）+ C5（Token 模块整合与 matrix 拆分）
  - 组 3：C4（0.2 CLI 精简与按命令拆分）
  - 组 4：C3（属性映射表抽象 + 几何库抽离 + penpot-adapter 拆分）

第 3 周（收尾与固化）：
  - C6（剩余巨型文件拆分 + 0.1 测试 fixture 清理）
  - 全量 E2E / Render Parity / Desktop Smoke 验证 + 整理 3 层 Git Patch Stack 准备下次 rebase
```

---

## 3. 常用验证命令速查

```bash
# 1. 上游侵入面守门
cd smallpen && npm run check:footprint

# 2. SmallPen 静态门禁（i18n / Skill / Capabilities / Pack）
cd smallpen && npm run check:i18n && npm run check:skills && npm run check:web-capabilities && npm run pack:check

# 3. SmallPen 全量测试
cd smallpen && npm run test:full > /tmp/smallpen-test.txt 2>&1

# 4. Frontend 全量 CLJS 单元测试（需 JDK 24+）
JAVA_HOME="$HOME/.local/share/mise/installs/java/zulu-24.32.13.0" PATH="$JAVA_HOME/bin:$PATH" bash -c '
  cd frontend &&
  clojure -M:dev:shadow-cljs compile test > /tmp/fe-compile.txt 2>&1 &&
  node target/tests/test.js --log-level warn > /tmp/fe-test.txt 2>&1
'

# 5. 重建前端资源与 SmallPen 渲染运行时（修改 frontend/smallpen/wasm 或 common/render_wasm 后必跑）
JAVA_HOME="$HOME/.local/share/mise/installs/java/zulu-24.32.13.0" PATH="$JAVA_HOME/bin:$PATH" bash -c '
  cd frontend &&
  pnpm run build:app:assets &&
  clojure -M:dev:shadow-cljs release smallpen-render &&
  pnpm run build:app:renderer
'

# 6. Common JVM 单元测试
JAVA_HOME="$HOME/.local/share/mise/installs/java/zulu-24.32.13.0" PATH="$JAVA_HOME/bin:$PATH" bash -c '
  cd common && clojure -M:dev:test > /tmp/common-test.txt 2>&1
'
```
