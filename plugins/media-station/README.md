# @charonx/dsh-media-station

> 面向 **DeepSeek Harness (dsh)** 的个人轻量自媒体内容创作与知识库工作台插件（本地闭环）。

插件顶部提供**多视角切换**（「选题」「创作台」「知识库」），打通从选题承接、知识沉淀、盘料起草到底稿打磨、多平台成型的完整闭环：

## 视角一：创作台（Studio）

创作台以底稿为中心，AI 协作全部发生在 DSH 原生会话中。插件不再内置直连模型的采访、选区改写、AI 质检或平台文案生成表单，也不保存模型选择；模型与 reasoning effort 在会话输入框中选择。

### 选题（Topics）

- 独立于底稿的「选题」视角，选题可来源于底稿拆分、知识库素材、链接或用户想法；skill 在任意会话中调用 `media_station_save_topics` 写入，或在「选题」视角手动新建/编辑。
- 选题存为 `30_Outputs/topics/<YYYY-MM-DD-slug>.md`，一题一文件；正文字段承载切入角度、目标受众、来源、标签与素材提纲。
- 「立项写底稿」会新建一份底稿（把选题标题、角度、受众、来源与正文带入 draft.md），回写选题的 `status: drafted` 与 `article` 字段，并预填 `/draft-writing` 快捷指令；重复立项返回已关联的底稿。

### 会话与右侧 dock

- 一篇 bundle 底稿对应一个 DSH session，映射保存在 `~/.dsh/media-station/ai-sessions.json`。会话 cwd 必须是 home-repos 工作区根，host 会校验存活会话的 cwd。
- 右侧 dock 默认「会话」tab，嵌入 DSH 原生 Conversation（显示思考、流式输出、工具调用与截断提示）。切换底稿切换 session；切到「产物」「快照」tab 不卸载会话。会话缺失时可重建，「在主页打开」可跳到主会话视图。
- 快捷指令分为「写底稿 / 打磨 / 质检 / 包装」，只把一条以 `/<skill-id>` 开头的消息预填进 composer（带底稿路径、可选采访实录与选区引用），不会自动发送或直接调用模型。其中「写底稿」统一调用 `draft-writing`：先盘知识库已有材料，缺作者原话再用采访补缺。
- 会话 turn 结束后插件 reconcile 外部 `draft.md` 修改并补快照；编辑器有未保存改动时显示冲突栏，由用户选择加载会话版本或保留本地并另存快照。
- reconcile 的快照基线保存在当前 host 进程内存，且只在会话面板挂载时随会话 turn 结束触发；host 重启后首次打开底稿会以当时内容建立基线，重启期间的外部写入不会自动补快照。
- 每篇文章会话创建后，插件会尝试用文章标题命名该会话，便于在左侧会话列表识别。

### 宿主工具与技能

- 全局注册、按当前 session 绑定解析文章的工具：`media_station_current_article`、`media_station_save_draft`、`media_station_save_platform_copy`。未绑定 session 的调用返回明确错误；`save_draft` 会写入快照。
- 选题工具 `media_station_list_topics` 与 `media_station_save_topics` 不要求 session 绑定文章；`save_topics` 按「标题 + 来源」去重，重复调用会更新已有选题而不是产生副本。会话已绑定底稿且未显式给出来源时，来源默认记为当前底稿 slug。
- `skills/dbs/subskills/<id>/SKILL.md` 的 8 个 dbs 子技能注册为运行时技能（`modelInvocable: false`、`userInvocable: true`），可通过 composer 的 `/` 菜单调用。
- `/draft-writing`、`/dbs` 由项目 skill 发现机制从 `home-repos/.dsh/skills`（指向 `skills/`）发现；会话 cwd 为 home-repos 根时生效。
- 要求 DSH >= `0.2.3-alpha.3`，以提供共享 Conversation 嵌入与 session 创建能力。

### 编辑器、快照与平台成品

1. **直接编辑与选区联动**：直接编辑 Markdown 底稿；选区会同步到会话快捷指令（`draft-writing` 不附选区）。
2. **可视化 Diff 与快照**：手动存档、手动快照、版本历史、逐行对比与回滚；回滚前自动备份。每轮会话结束后的 reconcile 也会为外部修改补快照。
3. **公众号 HTML**：保留内置 6 套风格的确定性渲染，支持实时预览与复制富文本。
4. **小红书 / 小绿书**：在「会话」中由 AI 技能生成，再粘贴到「产物」tab 保存或复制；插件不再调用模型生成平台文案。
5. **图片产物**：文章 `assets/` 平铺预览、上传与知识库图片归集；设置仅保留生图接口与默认画幅（密钥仅存本机 `~/.dsh/media-station/settings.json`，权限 `0600`，前端脱敏不回显）。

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
├── interview.md        # 采访实录（可选，由 draft-writing skill/会话写入）
├── .history/           # 版本快照 JSON
├── assets/             # 本篇封面与配图
├── platforms/
│   ├── wechat.html     # 公众号粘贴安全行内样式 HTML
│   ├── xiaohongshu.md  # 小红书版本
│   └── wechat-tuwen.md # 公众号图文（小绿书）版本
├── interview.json      # 旧版采访面板结构化状态；保留在磁盘，不再写入或读取
└── checks/             # 旧版 AI 味检测与 Skill 运行记录；仅兼容读取，不再写入
```

旧数据不会被删除或迁移；新会话的对话记录保存在 DSH session 中。

## 选题目录约定（`repos/knowledge/30_Outputs/topics`）

每个选题一个 Markdown 文件，文件名 `<YYYY-MM-DD-slug>.md`，与底稿契约一致由 Git 持久化：

```text
<topicsDir>/<topic-slug>.md
```

frontmatter 字段：`title`（必填）、`status`（`candidate` / `planned` / `drafted` / `archived`）、`source`、`angle`、`audience`、`article`（立项后的底稿 slug）、`tags`；正文为 Markdown 素材与提纲。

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
