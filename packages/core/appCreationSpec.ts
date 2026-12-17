/**
 * Single Source of Truth (SSOT) for Nolo App creation & UI design specification.
 *
 * Shared by:
 * - Internal Nolo `nolo-app` specialist skill (`packages/ai/skills/specialistSkills.ts`)
 * - External Outbound MCP static resource `nolo://guides/app-creation`
 *   (`packages/server/mcp-outbound/server.ts`)
 * - App templates metadata & starter baseline (`packages/app/constants/appTemplates.ts`,
 *   `packages/server/managedApps/workerTemplate.ts`)
 *
 * Clearly separates three layers so general design principles, Nolo platform
 * contracts, and user personal aesthetic preferences never conflict:
 * 1. General Design & Engineering Principles (11 framework-agnostic defaults)
 * 2. Nolo Platform Technical Conventions (theme tokens, SSR/Worker, Runtime SDK, edit guard)
 * 3. User Aesthetic Preferences & Skill Boundaries (brand/style freedom, unslop-ui, design-taste-frontend)
 */

export const APP_CREATION_GUIDE_RESOURCE_URI = "nolo://guides/app-creation" as const;

export interface AppDesignPrinciple {
  readonly number: number;
  readonly id: string;
  readonly title: string;
  readonly rule: string;
}

export const APP_DESIGN_PRINCIPLES: readonly AppDesignPrinciple[] = [
  {
    number: 1,
    id: "mobile-first-responsive",
    title: "Mobile-first 响应式布局",
    rule: "默认按 Mobile-first 设计，兼容手机、平板和桌面端；使用流体布局与合理断点，避免横向溢出与内容裁切。",
  },
  {
    number: 2,
    id: "light-dark-system-theme",
    title: "浅色 / 深色 / 跟随系统主题",
    rule: "默认支持浅色、深色及跟随系统主题（prefers-color-scheme + data-theme=\"light\"|\"dark\"）；已有主题机制优先复用，不另起炉灶。",
  },
  {
    number: 3,
    id: "semantic-design-tokens",
    title: "语义化 Design Tokens",
    rule: "使用语义化 Design Tokens 统一颜色、字体、字号、间距、圆角、阴影及交互状态（hover / active / focus / disabled），不散落魔法值。",
  },
  {
    number: 4,
    id: "centralized-styles",
    title: "样式集中管理",
    rule: "将主题变量与公共样式集中在 token / theme / 公共样式层，避免在业务组件中大量硬编码视觉参数。",
  },
  {
    number: 5,
    id: "component-reuse",
    title: "优先复用已有组件",
    rule: "优先复用项目已有组件、原语与样式类，不为每个页面或区块重复实现相同按钮、卡片、表单、弹窗或状态视图。",
  },
  {
    number: 6,
    id: "visual-hierarchy-whitespace",
    title: "清晰视觉层级与克制留白",
    rule: "保持清晰的排版层级和适当留白，突出核心内容与主操作，避免滥用渐变、重边框、嵌套卡片和无意义装饰。",
  },
  {
    number: 7,
    id: "purposeful-media-motion",
    title: "按场景克制使用 Icon、图片与动画",
    rule: "仅在有助于信息辨识、反馈或品牌表达时使用 Icon、图片和微动效，不添加干扰阅读的无意义装饰。",
  },
  {
    number: 8,
    id: "a11y-touch-safe-area-motion",
    title: "触屏、键盘、无障碍、安全区域与 Reduced Motion",
    rule: "保证 ≥44px 触控热区、完整键盘导航与 :focus-visible、语义化 HTML/ARIA 标签、env(safe-area-inset-*) 适配及 @media (prefers-reduced-motion: reduce) 降级。",
  },
  {
    number: 9,
    id: "complete-ui-states",
    title: "完整的交互与数据状态处理",
    rule: "完整处理 Loading、Empty、Error、Success、Disabled 等状态，提供明确反馈与可恢复操作（如重试或空态引导）。",
  },
  {
    number: 10,
    id: "inherit-existing-design-system",
    title: "修改已有 App 时继承原设计系统",
    rule: "迭代已有 App 时继承其现有设计系统、token 与组件结构，不因局部需求随意重构整个界面或连带改动未点名区域。",
  },
  {
    number: 11,
    id: "preserve-functionality-and-security",
    title: "不因视觉修改破坏功能、数据与安全隔离",
    rule: "任何视觉与布局调整都不得破坏已有业务逻辑、数据流、nolo.app.json 资源绑定或沙箱安全隔离。",
  },
] as const;

export const APP_CREATION_SPEC_MARKDOWN: string = [
  "# Nolo App 创建与 UI 设计规范（唯一真相源）",
  "",
  "> 适用于所有内部 Nolo Agent（`nolo-app`）与外部 MCP Agent（`nolo://guides/app-creation`）。",
  "> 本规范明确区分三层：**通用设计与工程原则**、**Nolo 平台技术规范**、**用户个人审美偏好**。",
  "> 不强制所有 App 使用相同 UI 框架或视觉风格；简单 App 优先保持轻量，不引入不必要依赖。",
  "",
  "## 一、通用设计与工程原则（11 条默认规范）",
  "",
  ...APP_DESIGN_PRINCIPLES.map((p) => `${p.number}. **${p.title}**：${p.rule}`),
  "",
  "## 二、Nolo 平台技术规范",
  "",
  "### 1. 技术栈与轻量原则",
  "- **默认统一使用 `nolo-react` + `nolo/router`（旧 `framework: \"worker\"` 已废弃）**：新建与迭代交互式 App 统一采用 Nolo React SSR/SSG + SPA（`framework: \"nolo-react\", renderMode: \"ssr\", ssrHydration: \"initialPath\"`）；仅单页纯静态展示页可保留轻量 `worker-html`（`index.ts` + `src/page.html`），禁止在新项目中使用已废弃的 `framework: \"worker\"` 手拼 HTML 路由。",
  "- Nolo React 多页面应用统一使用轻量独立的 `nolo/router`（与 bun-nolo 主站及外部独立部署 App 共享同一套零依赖 Router Core + React Adapter，不引入 React Router / TanStack Router / Next.js / Remix），在 `src/routes.tsx` 维护唯一共享路由表，同时供 `src/entry.server.tsx`（`renderNoloApp`）与 `src/entry.client.tsx`（`NoloRouter` + `readNoloAppManifest`）复用：静态路由构建期 SSG、动态路由（如 `/posts/:slug`）与 404 请求期 SSR、Hydration 后客户端 SPA 无刷新切页并同步每页 SEO `meta`；公共 `<Layout />`、全局状态与 `window.NoloAppSdk.connect()` 放在 `<Outlet />` 之外以保持连接与状态稳定；脱离 Nolo 平台独立部署时可直接使用同一套路由定义与标准 API（`BrowserRouter`、`StaticRouter`、`MemoryRouter`、`Link`、`NavLink`、`Outlet`、`useNavigate`、`useLocation`、`useParams`、`useSearchParams`）。",
  "- 简单 App 直接使用原生 CSS Custom Properties + 语义化 HTML 即可，不为了简单页面引入重型样式框架或冗余依赖。",
  "- `worker-html` 静态页面优先放在独立 `.html` 文件并通过文本导入（`import pageHtml from \"./src/page.html\"`），避免在 TS 模板字面量里手写大段内联 `<script>`；若在 TS 模板字面量中包含中文等非 ASCII 字符，严禁使用 `String.raw`（Bun 打包会将其编译为字面 `\\uXXXX` 导致页面乱码）。",
  "",
  "### 2. 主题与语义化 Token 约定",
  "- Nolo 平台样式基线位于 `packages/app/theme/theme-ui.css`（约定 `:root`、`:root[data-theme=\"dark\"]`、`:focus-visible` 与 `forced-colors`）。",
  "- 独立沙箱 App 应在集中样式表或最小 token 文件（如 `tokens.css` / `theme.ts`）定义语义化变量（颜色、排版、间距、圆角、阴影、动效），通过 `@media (prefers-color-scheme: dark)` 跟随系统，并支持 `data-theme=\"light\" | \"dark\"` 显式切换。",
  "- 需要明暗模式或与 Nolo 视觉体系对齐的 App 可直接使用内置 `@nolo/theme`（`resolveTheme` / `generateThemeCss` / `getThemeBootstrapScript`）与 `@nolo/theme/react`（`ThemeProvider` / `useTheme` / `useThemeTokens`），零第三方依赖且支持 SSR 防闪烁；轻应用亦可直接沿用 `bun-nolo` 默认 `nature` 主题基准值（浅色背景 `#FAFAF8` / 卡片 `#FFFFFF` / 次背景 `#F5F5F3` / 文字 `#1F2733` / 边框 `#E0DFDD` / 主色 `#1A5FA4`；深色背景 `#1C1B20` / 卡片 `#25242A` / 文字 `#ECE6DC` / 边框 `#353337` / 主色 `#6AA8EA`；圆角 `12px / 18px / 24px`；动效 `cubic-bezier(0.22, 1, 0.36, 1)`）；不强制覆盖 App 自定义品牌视觉风格。",
  "- 移动端页面声明 `viewport-fit=cover`，关键顶栏/底栏使用 `env(safe-area-inset-*)`；所有过渡动画遵循 `@media (prefers-reduced-motion: reduce)`。",
  "- 交互动效与移动端工程底线（零审美侵入）：只过渡明确属性（禁 `transition: all`）、禁 `ease-in`（默认用 `ease-out` 且非弹窗 `< 300ms`、退场快于进场）、禁 `scale(0)`（改 `scale(0.95) + opacity: 0`）、高频键盘操作零动画；可点控件提供 `:active` 按压反馈，动态数字用 `font-variant-numeric: tabular-nums`；移动端全屏用 `100svh`/`100dvh` 替代 `100vh`，悬停位移动画包在 `@media (hover: hover) and (pointer: fine)` 中，`prefers-reduced-motion: reduce` 下去位移保留淡入淡出。",
  "",
  "### 3. 官方数据读写与安全隔离（Runtime SDK / 资源绑定）",
  "- 读写 Nolo 表格、文档页面、附件、Agent 或读取当前应用用户身份时：",
  "  1. 在 `nolo.app.json` 中声明固定资源 `alias` 与最小权限 `operations`（`version` 固定为 `1`，`resources` 为对象映射，`operations` 可选 `\"read\"` / `\"query\"` / `\"write\"`），最小示例：",
  "     `{\"version\":1,\"resources\":{\"items\":{\"kind\":\"table\",\"operations\":[\"read\",\"query\",\"write\"],\"required\":true}}}`",
  "  2. 通过 `bind_app_resource` 将真实资源授权给该 `alias`（前端代码只引用 `alias`，绝不硬编码真实 `tableId` / `tenantId` / 用户 token）；若为已部署 App 新增未部署的 `alias`，传 `revisionScope: \"head\"` 再执行部署；",
  "  3. 在页面中加载 `/api/apps/sdk/nolo-app-sdk.js`，通过 `const nolo = await window.NoloAppSdk.connect()` 调用 `nolo.table(alias)`（`describe` / `query` / `get` / `insert` / `update` / `upsert`）、`nolo.page(alias)`、`nolo.space(alias)`（`query` / `get`，显式授权 `write` 后支持 `upload` 上传文件至绑定 Space）、`nolo.attachment(alias)`、`nolo.agent(alias)` 或 `nolo.auth.getUser()`。",
  "- 轻应用（`worker-html`）配图与静态资源：小图/图标优先内联 SVG 或 `data:image/webp;base64,...` 随 HTML 一起下发（避免私有 App 沙箱子路径 403 裂图）；大图走 `nolo.attachment(alias)` 资源绑定。",
  "- 公开网页收集表单（无需登录访客提交）走 `publicIntake` + `/api/table/public-submit`，不在公开代码中暴露私有凭据或内部 ID。",
  "- 使用 Runtime SDK 或 `nolo.app.json` 资源时，部署返回的 `deployment.url` 已由平台自动路由至 Trusted App Host，直接访问该 URL，不要手动拼接 `/host`。",
  "",
  "### 4. 已有 App 的局部修改保护",
  "- 修改已有 App 前先读取现有源码与样式结构（内部用 `appRead` / `appFileSearch` / `appFileRead`；外部 MCP 用 `get_app` / `read_app_source`）。",
  "- 局部视觉微调优先收敛在既有 token/theme/css 文件或命中的局部元素；不新增无关文件、不删除现有文件、不改未点名元素，也不触碰 `nolo.app.json`、事件逻辑与数据流（与 `appEditGuard` 守卫规则一致）。",
  "",
  "### 5. 多语言国际化（按需接入，不强制）",
  "- **单语言 App 不强制接入 i18n**：个人工具、内部看板或明确单语言页面直接写语义化文案，避免无谓的词典拆文件与间接层。",
  "- **多语言 / 面向海外用户的 App 统一使用内置 `@nolo/i18n`**（零依赖、与 Nolo 主站和官网同构，禁止另行安装 `i18next` / `react-i18next` / `next-intl`）：通过 `createI18n({ defaultLocale, locales, messages })`（`@nolo/i18n`）与 `I18nProvider` / `useT`（`@nolo/i18n/react`）接入；句中链接与富文本使用 `t.rich(key, { link: (c) => <a ...>{c}</a> })`，日期/货币格式化直接使用原生 `Intl`。",
  "",
  "### 6. 发布前预检与预览后验收（Pre-check & Post-check 纪律）",
  "- **修改已有 App 统一先走 preview（严禁未经预览直推 production）**：无论文案、样式还是结构改动，修改已有 App 必须先走 preview（MCP 调用 `deploy_app(target: \"preview\")`；CLI 执行 `nolo app deploy --app-id <id> --target preview`）→ 获取 `previewShareUrl` 并结合 `capture_app_screenshot({ appId, deploymentId })` 检查首屏样式、明暗主题与核心交互，必要时交付给用户预览确认 → 验收无误后再调用 `promote_app_deployment` / `nolo app deploy promote` 0ms 切上线。",
  "- **`nolo-react` SSR 首屏必须自带样式**：核心 `<style>` / CSS 变量必须在 SSR 首屏直接输出，禁止延迟到客户端 `useEffect` 才注入导致首屏无样式闪烁。",
  "- **3D 渲染优先使用平台内置托管 `three`**：直接 `import * as THREE from \"three\"` 及 `three/addons/controls/OrbitControls.js`、`three/addons/environments/RoomEnvironment.js`（过渡或纯静态 HTML 可用 `esm.sh`），禁止在无 importmap 时直接引用 `cdn.jsdelivr.net/npm/three.../examples/jsm/` 导致浏览器裸导入崩溃。",
  "- **3D 参数化 / 图生建模最佳实践（Assembly DSL）**：面对家具、结构件、工业品或实景图转 3D 场景，优先用结构化参数/装配 DSL（尺寸、材质、部件坐标、BOM 规则）驱动平台托管 `three` 实时生成可编辑几何体，并支持「节能 / PBR 棚拍 / 精渲」多档画质切换，避免依赖不可调参的黑盒网格。",
  "- **禁止在沙盒 App 中使用 `blob:` URL 动态加载 `<script>`**：改为标准模块导入或内联脚本，避免触发沙盒/CSP 拦截。",
  "- **对外公开/链接分享前检查只读表权限**：若 App 设为 `public` / `link` 且绑定了作者只读表/文档，调用 `configure_app_visibility({ appId, access, autoEnableSharedRead: true })` 一键开启只读共享，避免外部访客卡在数据加载态。",
  "",
  "## 三、用户个人审美偏好与既有 UI 技能边界",
  "",
  "- **用户审美优先于默认中性视觉**：本规范提供的是可用性、响应式、主题与工程底线，不限制品牌调性、配色方案、信息密度或行业美学。用户明确表达的个人审美偏好优先采用，但不得牺牲无障碍对比度、响应式布局、状态完整性和安全隔离。",
  "- **`unslop-ui`（内置按需技能）**：专注于既有页面的文案去冗余、装饰标签清理与图表噪音精简，默认不改视觉风格，与本规范互补而不重复。",
  "- **`motion-polish`（内置按需技能）**：专注于既有页面或 App 的交互动效物理感、触控反馈与布局稳定性审查，默认不改视觉风格与布局，与本规范互补而不重复。",
  "- **`design-taste-frontend`（本地可选参考）**：仅在需要 dashboard / settings / inbox 等界面排版与细节灵感时按需参考，不是强制门禁，也不覆盖本规范与用户约束。",
].join("\n");
