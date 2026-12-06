# AGENTS.md

本目录是 **DeepSeek Harness 插件开发工作区（dsh-plugins Monorepo）**。本仓库管理全部自建插件（位于 `plugins/`），并通过 pnpm workspace 统一管理依赖与构建；上游 `deepseek-harness` 保持源码独立检出，不纳入插件 Monorepo 版本追踪。

## Git Flow 与交付收口（强制规则，详见 [docs/git-flow.md](docs/git-flow.md)）

- **AI Native 为主，辅助硬编码**：涉及任务归属判断、目标仓库识别、worktree 规划、`feat-*` 分支命名、路由取舍与审查裁决等语义决策，交由 Agent / 管家依据仓库文档与上下文自主分析并填入工单；代码仅提供最小确定性原语（原子登记、沙箱授权、串行锁、审批门禁与门禁测试）。
- **适配多子仓规则**：不同子仓库遵循各自仓内的 `AGENTS.md` / `docs/git-flow.md`；通用流程与执行器不得把单个仓库的分支特例写死为全局前提。
- **`main` 仅接受 GitHub PR**：`main` 分支受 GitHub 分支保护。严禁任何本地或自动化直接 `git push origin main` 或执行 `local_merge_branch(targetBranch: "main")`。
- **新开 worktree 默认从 `main` 拉取**：特性分支统一以 `feat-<plugin>-<feature-summary>` 命名（英文小写短横线，体现具体功能，例如 `feat-dsh-manager-watchdog-heartbeat`），默认从最新 `main` 拉出。
- **`test` 为集成验收分支，人工发起 PR 入 `main`**：在 `dsh-plugins` 中开发测试并通过 `./check-plugins-against-harness.sh <plugin>` 后，经人工确认本地合入 **`test`**（`local_merge_branch(targetBranch: "test")`）；`test` 实测通过后由人工向 `main` 发起 GitHub PR 并合并。

## 目录与仓库角色

```
dsh/
├── AGENTS.md            # 工作区唯一权威说明（本文件），CLAUDE.md 为软链接
├── .gitignore           # 忽略上游 harness、node_modules 与产物
├── pnpm-workspace.yaml  # pnpm workspace 配置（packages: ['plugins/*']）
├── package.json         # Monorepo 根 package.json（定义跨插件 build/test/typecheck 脚本）
├── check-plugins-against-harness.sh  # harness 更新后校验全部插件（见「更新后的插件检查」）
├── dev.sh               # 工作区插件开发启动器（扫描 plugins/* → 构建 → 官方 HMR 热重载）
├── deepseek-harness/    # 上游 harness 源码 checkout（独立 .git，分支 master，remote origin）
└── plugins/             # 自建插件集中目录（Monorepo 包）
    ├── dsh-manager/         # 外部 Trigger 收集与工单管理看板（见其 README.md）
    ├── external-agents/     # 外部 Agent CLI 适配器
    ├── immersive-translate/ # Agent 驱动的沉浸式双语翻译（见其 docs/DESIGN.md）
    ├── media-station/       # 自媒体工作站插件（见其 README.md）
    ├── model-studio/        # 模型层工作室（供应商预设 / compat 编辑 / 方言探测，见其 docs/SPEC.md）
    ├── skills-manager/      # 技能库管理（Host + Web Client 半，见其 docs/DESIGN.md）
    └── system-dashboard/    # 系统监控大屏
```

| 仓库 / 目录 | 角色 | 改动方式 |
|---|---|---|
| `deepseek-harness/` | Cordis "一切皆插件" 的 agent harness 本体，`@deepseek-ai/dsh-*` 包集合，当前 `0.2.2-alpha.3` | 阅读、构建、本地开发；需要上游修复才动它，按该仓库 `AGENTS.md` 的 PR/规范流程 |
| `plugins/*` | 自建插件集合（Monorepo），以 npm bundle 形式安装进 dsh profile | 依赖 `@deepseek-ai/dsh-*`（peer/dev），使用根目录 pnpm 统一构建与测试 |

已有插件仓库的入口文档：`plugins/skills-manager/README.md`（用法与 API）、`plugins/skills-manager/docs/DESIGN.md`（方案与阶段）、`plugins/immersive-translate/docs/DESIGN.md`（翻译方案与取舍）、`plugins/model-studio/docs/SPEC.md`（模型层规格与数据来源）；`plugins/media-station` 尚未实现。

插件内**不要**复制或改写 harness 包源码；需要新增/修改上游能力时，在 `deepseek-harness/` 内开分支实现并走上游流程，插件侧继续通过公开扩展点接入。反之，harness 仓库里也不提交个人插件（官方 bundle 才进 `packages/bundle/`）。

## 环境

- Node.js >= 24.9（本机 v24.18.0），pnpm 11.28.5（由 `package.json` 的 `packageManager` 固定，必要时先 `corepack enable`），Git >= 2.26。
- 仅 ESM（`"type": "module"`），TypeScript `strict`，源码中相对导入带 `.ts` 后缀。
- 已安装的 Desktop 版：`/Applications/DeepSeek Harness.app`；home 为 `~/.dsh`，profile 位于 `~/.dsh/profiles/{web,desktop}`。
- Artifact 目录与 `node_modules` 都**不要**跨机器/跨仓库复用：插件仓库自己 `pnpm install`。

## deepseek-harness 仓库命令

以下命令都在 `deepseek-harness/` 内执行：

```sh
pnpm install            # 首次/依赖变更后
pnpm run build          # build:artifacts + build:check；源码启动前必须跑过一次
pnpm dsh web            # 从源码启动 Web UI（需已 build），或 pnpm run dev:web 边改边重建 client
pnpm run test           # 单元测试（CI 覆盖率门禁是 test:coverage）
pnpm run typecheck      # 类型检查
pnpm run lint           # oxlint
pnpm run hygiene        # 发布/依赖/workspace 一致性
pnpm run test:docs      # 文档快速门禁，doc-sync 为完整门禁
```

- 只有 `dsh` profile 能启动受支持的 Node 应用；不要新增 package bin / SDK argv 入口。
- `pnpm dsh <args>` 源码启动走 `node --import tsx/esm`，被它加载的模块必须保持 ESM。
- 真实 API 的 e2e/demo 依赖 `DEEPSEEK_API_KEY`（`deepseek-harness/.env` 或同目录 root `.env`）；无 key 时自动跳过。凭据永不入库。
- 文档与规范入口（改动前先读）：
  - `deepseek-harness/AGENTS.md`（仓库级硬规则：extension point、effect、session、类型、文案、提交检查）
  - `docs/architecture.md`、`docs/development.md`、`docs/testing.md`
  - `docs/cookbook/`（加 tool / 加 plugin / 加 LLM adapter / 持久化变更）
  - `docs/user/develop/`（外部插件教程：`basic/index.md`、`basic/tool.md`、`basic/config.md`、`basic/publish.md`）
  - `docs/defensive-patterns/README.md`（改 package 表面、生命周期、并发、子进程前必读）

## 插件仓库约定（bundle）

插件是 npm 包 + 配置层，两者都写在同一份 `package.json` 里：

```json
{
  "name": "dsh-media-station",
  "version": "0.1.0",
  "type": "module",
  "main": "lib/index.js",
  "exports": { ".": { "types": "./lib/types/index.d.ts", "default": "./lib/index.js" } },
  "files": ["lib/index.js", "cordis.patch.yml", "lib/types/**/*.d.ts"],
  "engines": { "dsh": ">=0.2.2-alpha.2 <0.3.0" },
  "dsh": { "bundle": { "patch": "./cordis.patch.yml" } },
  "dependencies": {},
  "peerDependencies": {
    "@deepseek-ai/cordis": "^4.0.6-alpha.1",
    "@deepseek-ai/dsh-tools": ">=0.2.2-alpha.2 <0.3.0"
  },
  "devDependencies": {
    "@deepseek-ai/cordis": "^4.0.6-alpha.1",
    "@deepseek-ai/dsh-tools": ">=0.2.2-alpha.2 <0.3.0"
  }
}
```

- **bundle vs profile**：bundle 是你要发布的包（`dsh.bundle.patch` 声明配置层）；profile 是用户运行时的组合（`dsh.profile.bundles` 有序列表，位于 `~/.dsh/profiles/<name>/package.json`）。不要手写 profile，用 `dsh plugin` 维护。
- **必须与宿主共用同一实例的 dsh 包**（`cordis`、`dsh-tools`、`dsh-agent` 等）同时放进 `peerDependencies` 和 `devDependencies`：peer 保证运行时用宿主那份，dev 供自己类型检查与独立测试。
- `cordis.patch.yml` 里用**包名**引用插件行，`config` 由插件自己的 Config schema 校验；patch 会整体替换目标行的 `config`，不是深合并。
- `engines.dsh` 声明支持的运行时区间；缺失时 dsh 退回检查 DSH peer 范围，不满足会拒绝安装/启动（`dsh plugin ... allow-version` 可豁免，需确认风险）。
- 插件模块导出 `name` / `inject` / `apply(ctx)`（也支持对象/class 形式）；所有注册走 `ctx.effect()` / `ctx.on()`，注册即 effect，disposer 自动回收。
- 面向用户/模型可见的行为要有测试；UI 文案走 locale 字典；配置项不能硬编码在插件里，部署差异走 `Config`。

### 插件开发核心硬规则（UI 规范与宿主能力复用）

1. **严格遵循 DSH 原生样式（严禁自建孤立视觉体系）**：
   - 所有 UI 组件必须消费 DSH 官方 Design Tokens（`var(--dsw-alias-*)`），严禁自写孤立色板或硬编码十六进制颜色（如 `#ffffff`、`#111827`、`#2563eb` 等）：
     - 容器与图层：`--dsw-alias-bg-layer-1`（大屏/底层容器）、`--dsw-alias-bg-layer-2`（卡片/弹窗/表单底色）、`--dsw-alias-bg-layer-3`（悬浮层/嵌套卡片）。
     - 文本与排版：`--dsw-alias-label-primary`（主标题与正文）、`--dsw-alias-label-secondary`（说明/辅助文本）、`--dsw-alias-label-tertiary`（占位/弱化文本）。
     - 边框与圆角：`--dsw-alias-border-l1` ~ `l4` 分级边框；`--dsw-radius-sm` (6px)、`--dsw-radius-md` (8px)、`--dsw-radius-lg` (12px)。
     - 品牌与状态：`--dsw-alias-brand-primary`（品牌蓝）、`--dsw-alias-label-primary-foreground`（品牌前景色）、`--dsw-alias-state-error-primary`、`--dsw-alias-state-warn-primary`、`--dsw-alias-state-success-primary`。
     - 投影与动效：`--dsw-elevation-panel`、`--dsw-elevation-overlay`。
   - 保证插件在 DSH 的深色与浅色模式之间无缝自适应切换，交互与视觉体验与宿主完全一致。
2. **保持专业极简排版（严禁在 UI 与文案中滥用 Emoji）**：
   - UI 界面、按钮、标签、状态提示、下拉菜单及日志中**严禁使用 Emoji 表情**（如 🚀、🐛、🌙、⚡、💬、🧠 等）。
   - 状态与层级区分统一使用文字标签、DSH 原生徽标、边框及语义状态颜色（`--dsw-alias-state-*`），保持与宿主一致的克制、严谨工业级风格。
3. **最大化复用 DSH 原生功能与接口（严禁脱离宿主重复实现）**：
   - 优先通过 Context 消费宿主已具备的各类核心服务与数据，严禁在插件内自编模拟数据或硬编码伪选项：
     - 模型目录与选择：消费 `ctx.sessionController.modelCatalog()`、`ctx.agentDefaultModel.currentSelection()`、`ctx.llm.listProviders()` / `listModels()`，动态读取宿主可用模型及默认配置，禁止手写固定下拉。
     - 工作区与会话：消费 `ctx.workspaceRegistry`、`ctx.sessions`、`ctx.sessionTitle` 等，动态读取工作区目录与会话历史，保持与左侧会话树联动。
     - Agent 执行与隔离：消费 `ctx.agents.create()`、`ctx.worktrees.create()`、`ctx.permissionPresets` 等，直接接入宿主真实调度与沙箱能力。
   - 依赖声明走动态感知与渐进降级（`ctx.get(...)` 或 `ctx.inject(['service'], ...)`），避免因强依赖声明阻塞插件初始化。

### 本地联调方式

工作区根目录的 `./dev.sh` 把下面第 2 种方式的日常循环串成一条命令：扫描本工作区自建插件 → 交互选择构建 → 检测 `dsh web` 是否在跑 → 在跑就触发 Host 半重载（改写 profile patch 里一行注释触发 profile 重新组合，实测无需重启），没跑就启动。客户端半由 `dsh-client-hmr` 自动热替换（构建产物变化后约 0.5s），无需刷新页面。

反向操作是 `./dev.sh --unlink <包名|扫描编号>`（可重复），或 `--unlink-unbuilt` 一次摘掉所有"已关联但从未构建成功"的插件；只改 profile 的依赖与 bundle 选择，不动插件仓库，之后用 `--link-missing` 或 `dsh plugin --profile <p> add <dir>` 重新关联。交互模式下，本轮构建失败且仍已关联的插件也会被问一句是否顺手摘掉。

已安装的 `link:` 插件**不需要反复卸载重装**：`dsh-hmr` 在 profile 重新组合时会替换磁盘上已变化的 link: 包。反例：把插件整仓目录写进 `hmr` 条目的 `root` 会以 `EMFILE: too many open files, watch` 让 hmr 条目不激活，不要这么做。

1. **最快（源码插件 + overlay）**：在 harness 内启动，patch 用**绝对路径**指向插件源码：
   ```sh
   cd deepseek-harness
   pnpm dsh web --patch ./path/to/cordis.yml   # 行内 name: /abs/path/to/plugin/src/index.ts
   ```
2. **接近真实（linked checkout 装进 profile）**：用同一个 `dsh` 运行时管理 profile：
   ```sh
   dsh plugin --profile dev add ./dsh-media-station
   dsh --profile dev --dump-config    # 确认出现 "# == dsh-media-station" 层
   dsh --profile dev
   ```
   源码运行对应 `pnpm dsh plugin --profile dev add ...` / `pnpm dsh --profile dev`（需已 build）。安装/启动 profile 用的运行时必须与安装插件时的运行时版本一致。
3. **发布前**：升 version + 校验 `engines.dsh`，`npm pack` 检查 `files` 里确实含 `lib/index.js`、`cordis.patch.yml`、类型声明，再发布（可选：给仓库打 `dsh-plugin` GitHub topic 便于发现）。

### 版本与兼容

- harness 的公开 API 是 **pre-stable**，minor 甚至 patch 都可能破坏；插件侧把 dsh 依赖收窄到实际验证过的区间，并在升级 harness 后重跑插件测试。
- 插件可见的一切"模型能看到的东西必须能从 session log 重建"：新增模型可见输入要加 session event。
- 工具注册用 `defineTool`（类型化，`parameters` 推断 args，`output.schema` + `output.render` 决定模型可见内容）；拦截用 `tools/pre-execute` 等 waterfall，**必须调用 `next()`** 才不会短路。

### harness 更新后的插件检查（必做）

`deepseek-harness/` 拉到新代码后，顺序固定：

1. `cd deepseek-harness && pnpm run build`。完成判据：构建门禁全 PASS；构建不过就不存在可信基线（源码启动与插件联调都读构建产物）。
2. `./check-plugins-against-harness.sh`。完成判据：summary 每行 `PASS`（尚未实现 client 半的仓库显示 `WIP`），失败行会带出报错尾部。
3. 按失败项改插件，回到第 2 步，直到全 `PASS`。
4. 起一次真实 UI（`pnpm dsh web` 或 Desktop），按下面清单点一遍——类型检查覆盖不到运行时服务形状。

**为什么必须用脚本而不是各仓库的 `pnpm typecheck`**：发布的 `@deepseek-ai/dsh-client-*` 不声明同级类型包依赖（`dsh-client-store`、`dsh-client-shortcuts`、`dsh-api-workspace-controller` 等），插件 tsconfig 开 `skipLibCheck` 时这些 import 解析失败被降级成 `any`，整条 slot 组合类型链失效 → 插件自己的类型门禁**假绿**。脚本把每个 `@deepseek-ai/*` 依赖 `link:` 到 checkout 的已构建产物，插件与宿主处于同一实例（与运行时一致），类型检查才有意义。这条假绿曾经掩盖过真实不兼容：组件把 `t` 标成 `(key: string) => string`，与宿主注入的 `TranslateNS<'ns'>` 冲突。

人工确认的运行时面（类型层面看不出来）：

- 左侧栏：插件面板图标仍出现、可点进内页、More 菜单能列出并 pin/unpin、窄屏 drawer 模式无遮挡。`sidebar.panellist` 现由 `sidebar.panel.icon` factory 声明，注册代码不变但断点位置换了。
- 主面板：进入插件页、切回会话都正常（`main` keyed 注册未变）。
- 宿主服务名与形状：`webServer.register`、`skills.registerProvider`、`workspaceRegistry.list`、`agents`/`worktrees`/`agentDefaultModel`/`sessionTitle`。插件里 `ctx.get(...) ?? (ctx as any).x` 的兜底会把缺失静默降级，必须真实调用一次。
- 依赖宿主数据的选择器（模型/权限/工作区）仍有值，不是空列表。

版本纪律：

- harness 升版只改插件的 `devDependencies`（类型基线）和 `dependencies`；`peerDependencies` 与 `engines.dsh` 下限保持「仍要支持的最旧运行时」，不要随手跟着抬——抬了旧 Desktop 会拒绝加载插件。
- `cordis` / `schemastery` 的 dev 版本跟 harness `vendor/` 走（当前 `~4.0.6-alpha.2`、`~3.18.6-alpha.2`）；peer 写成覆盖宿主实际版本的区间。
- 升级只动 `@deepseek-ai/*` 版本号，不顺手升 react / typescript / vitest。

## 工作流要求（对 agent）

1. 动手前先确认改哪个仓库：读该仓库相关 README / AGENTS / docs，`git status` 确认工作树干净后再改。
2. 最小改动。不做未被要求的重构、格式化、依赖升级；跨仓库改动先说明理由并确认。
3. 每个仓库独立提交，不把插件改动混进 harness 提交，反之亦然；遵循 `docs/git-flow.md`——严禁直接合入或推送到 `main`，开发分支/worktree 验证后经人工确认合并到 `test`，最终由人工向 `main` 发起 GitHub PR 并合并。
4. 收工前按改动面跑窄检查（类型 + 相关测试 + 该仓库的门禁），报告**实际执行过的命令**与结果，不臆测通过：
   - harness：`pnpm run typecheck`、定向 `pnpm vitest run <path>`、文档改动加 `pnpm run test:docs`
   - 插件仓库：`pnpm typecheck`、`pnpm test`（初次搭建后需先补上这两个脚本）
5. 不提交密钥、token、`.env`、`node_modules`、构建产物；日志与临时文件放各仓库忽略路径。
6. **注释纪律：AI 写码默认不写注释。** 只有五类允许存活：公开 API 的契约注释、指向 Issue/ADR 的外部决策链接、外部依赖/系统强制的非显然行为、经查证的 lint/类型抑制、License 头。禁止复述代码、叙述过程、为自家写法辩解的注释；能靠命名、类型、测试或重构消除的，一律改代码而不是加注释。文档（`docs/`、`README`、ADR）照常写清契约与失败行为。文件结尾保留且仅保留一个换行。
7. 面向用户的回复用中文；代码标识符、命令、路径保持原文。

## 新建插件项目 checklist

1. 目录名与包名统一：`dsh-<name>`（scope 视发布渠道自定），单独 `git init`。
2. `package.json`：`type: module`、`main`/`exports`/`types`、`files`、`dsh.bundle.patch`、`engines.dsh`、peer+dev 依赖、`scripts`（`build`/`typecheck`/`test`）。
3. `cordis.patch.yml`：`- insert:` 下按 `id` / `name` / `config` 写入插件行。
4. `src/index.ts` 导出 `name` / `inject` / `apply`；`tsconfig.json` 继承 harness 的 `tsconfig.base.json` 或自带等价 `strict` 配置。
5. `README.md`：用途、配置项、扩展点、已知限制；`LICENSE`；`.gitignore`（`node_modules/`、`lib/`、`*.log`、`.env`）。
6. 第一次跑通后再提交；提交信息说明该插件提供的能力与扩展点。

## 常见坑

- 忘记 `pnpm run build` 就 `pnpm dsh web`：源码启动使用已构建产物，会直接失败或行为陈旧。
- patch 里写相对路径引用 TS 源码：源码行必须绝对路径；包名行必须在 profile 的 `dependencies` 里解析得到。
- 在 profile 的 `cordis.patch.yml` 只覆盖部分 `config` 键：整段 config 被替换，需重述全部键。
- 把 `desktop` profile 当普通 profile：Electron 独占 `~/.dsh/profiles/desktop`，CLI 不能启动也不能改它的插件，只能用 Desktop 安装的命令在应用退出时管理。
- 用 `latest` 标签的 dsh 运行时安装 alpha 插件（或反之）导致版本不匹配：统一用同一运行时版本做安装与启动。
- 在插件里 `import '@deepseek-ai/dsh-xxx/src/...'` 之类深路径：只能依赖公开 `exports`。
- 在插件前端自建独立色板或硬编码十六进制颜色（如 `#ffffff`、`#111827`）：导致深浅色模式切换时视觉割裂/文字不可读，必须统一使用 `--dsw-alias-*` token。
- 在插件内写死模型、工作区、会话等下拉选项：必须通过 DSH 宿主服务（`ctx.llm` / `ctx.agentDefaultModel` / `ctx.workspaceRegistry` 等）动态读取。
- 插件仓库 `pnpm typecheck` 全绿不等于兼容宿主：`skipLibCheck` + 客户端类型包缺依赖会把组合类型降级成 `any`，用 `./check-plugins-against-harness.sh` 复核。
- 把 `engines.dsh` 下限跟着 `devDependencies` 一起抬高：插件在仍要支持的旧运行时（如 Desktop 自带版本）上会被拒绝加载。
- harness 构建产物过期（`src` 比 `lib/index.js` 新）时做联调：跑的是旧行为，排查方向全错；脚本会检测并拒绝在过期产物上给结论。
- 在 UI 文案、标签或状态中滥用 Emoji 表情：破坏原生整洁度与严谨专业风格，应统一使用纯文本标签或原生徽标。
