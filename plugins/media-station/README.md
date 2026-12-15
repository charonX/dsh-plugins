# @charonx/dsh-media-station

> 面向 **DeepSeek Harness (dsh)** 的个人轻量自媒体内容创作与知识库工作台插件（本地闭环）。

插件顶部提供**双视角切换**（「创作台」与「知识库」），打通从知识沉淀、盘料起草到底稿打磨、多平台成型的完整闭环：

## 视角一：创作台（Studio）

以底稿为中心，解决单篇文章从打磨、AI 味检测到多平台衍生与图片归集的核心摩擦：

1. **底稿居中 + 选区弹框改写**：直接编辑 Markdown 底稿，划选任意段落或句子弹出修改意见框，针对局部调用宿主模型改写。
2. **可视化 Diff 与自动快照**：局部改写提供词级红删绿增 Diff 确认；每次接受改写或手动存档自动在 `.history/` 留档，支持任意历史版本逐行对比与回滚。
3. **写作步骤轨**：侧边栏固化 0 写底稿 + 打磨、质检、包装阶段。0 写底稿打开采访面板，加载 `home-repos/skills/interview-writing` 多轮追问并按作者原话成文；打磨/质检/包装动态读取本地 `skills/dbs/subskills/<name>/SKILL.md` 执行，`dbs-ai-check` 支持点击命中条目直接高亮定位底稿原句。
4. **本地闭环多平台成品**：基于同一份底稿产出可直接复制的**公众号行内样式 HTML**（内置 `dbs-wechat-html` 6 套精选风格与实时预览）、**小红书版**、**公众号图文（小绿书）版**。
5. **图片产物统一归集与可配置生图**：文章目录 `assets/` 平铺预览与上传，支持从知识库既有图片目录一键归集，并支持在设置中配置 Gemini 或 OpenAI-compatible 生图接口（密钥仅存本机 `~/.dsh/media-station/settings.json`，权限 `0600`，前端脱敏不回显）。

## 视角二：知识库（Knowledge Studio）

替代旧独立本地预览服务，提供全库统一预览、图谱洞察、健康体检与混合检索能力：

1. **概览与图谱**：统计全库各层文档规模，渲染可交互的 Wiki + 个人层图谱（支持节点检索高亮、边类型过滤、主题社区聚类、桥接枢纽与跨界连接洞察，双击节点直接打开文档）。
2. **全库统一预览与编辑（文档读写）**：按层级（`wiki` / `me` / `outputs` / `raw` / `inbox` / `memory` / `root`）浏览与过滤全库 Markdown 文档；右侧提供元数据（Frontmatter）、出链、未编译/死链、反链与目录大纲导航；支持源码/阅读排版模式直接落盘保存（保存 `20_Wiki/` 文档时自动同步 `20_Wiki/index.md` 与 `00_Home.md` 统计），并支持「以此起草」一键创建草稿进入创作台或将 Inbox 文档归档到 `10_Raw`。
3. **健康检查与 Inbox 分诊**：聚合 `wiki-lint`、`draft-lint`、`raw-ledger` 与待编译概念优先级榜，支持一键同步 `20_Wiki/index.md`、写入并打开健康报告，以及 Inbox 文章 Dry-run 预览与分诊归档。
4. **混合检索与选题盘料**：支持全库关键词 + 图谱扩展混合检索（`wiki-search`）以及面向写作的四层素材盘料装配（`wiki-assemble`），命中条目可直接打开文档。

## 知识库 CLI（`lib/cli.js`）

插件内置 TypeScript Vault Core CLI，可在 `home-repos` 根或 `repos/knowledge` 内直接调用：

```sh
# 1. Wiki 健康检查与索引同步（刷新 20_Wiki/index.md 与 00_Home.md 统计表）
node repos/dsh/plugins/media-station/lib/cli.js wiki-lint --root repos/knowledge --sync-index
node repos/dsh/plugins/media-station/lib/cli.js wiki-lint --wiki-dir repos/knowledge/20_Wiki --output repos/knowledge/30_Outputs/health --sync-index --json

# 2. 混合检索（关键词 + 图谱扩展）
node repos/dsh/plugins/media-station/lib/cli.js wiki-search "<query>" --root repos/knowledge [--scope all|wiki|me|raw|outputs|inbox|memory] [--limit 20] [--json]

# 3. 写作选题盘料装配（--out 限写到 scratch/tasks/ 或绝对/安全路径，避免污染 drafts/）
node repos/dsh/plugins/media-station/lib/cli.js wiki-assemble "<topic>" --root repos/knowledge [--limit 24] [--out <path>] [--json]

# 4. 草稿目录与 frontmatter 契约检查
node repos/dsh/plugins/media-station/lib/cli.js draft-lint --root repos/knowledge [--json] [--output <path>]

# 5. Inbox 分诊列表与轻归档到 10_Raw/articles|clips
node repos/dsh/plugins/media-station/lib/cli.js inbox-triage --root repos/knowledge --list
node repos/dsh/plugins/media-station/lib/cli.js inbox-triage --root repos/knowledge --archive "<file1.md>" [--dest articles|clips] [--dry-run] [--json]
node repos/dsh/plugins/media-station/lib/cli.js inbox-triage --root repos/knowledge --archive-before YYYY-MM-DD --exclude-channel note [--dry-run]

# 6. 原始资料引用台账
node repos/dsh/plugins/media-station/lib/cli.js raw-ledger --root repos/knowledge [--json] [--output <path>]
```

在 `repos/knowledge` 目录内执行时可省略 `--root repos/knowledge`，路径改为 `node ../dsh/plugins/media-station/lib/cli.js <subcommand>`。

## 目录结构约定（`repos/knowledge/30_Outputs/drafts`）

每篇文章一个独立文件夹（同时兼容扫描既有单文件 `.md` 并支持一键升级）：

```text
<draftsDir>/<article-slug>/
├── draft.md            # 主底稿
├── interview.md        # 采访实录（逐轮作者原话 + 采访者回复）
├── interview.json      # 采访面板结构化会话状态
├── .history/           # 版本快照 JSON
├── assets/             # 本篇封面与配图
├── checks/             # AI 味检测与 Skill 运行记录
└── platforms/
    ├── wechat.html     # 公众号粘贴安全行内样式 HTML
    ├── xiaohongshu.md  # 小红书版本
    └── wechat-tuwen.md # 公众号图文（小绿书）版本
```

## 开发与验证

```sh
pnpm typecheck
pnpm build
pnpm test
```

校验宿主兼容（在 `repos/dsh` 根目录执行）：

```sh
./check-plugins-against-harness.sh plugins/media-station
```
