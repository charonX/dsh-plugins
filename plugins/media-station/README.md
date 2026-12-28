# @charonx/dsh-media-station

> 面向 **DeepSeek Harness (dsh)** 的个人轻量自媒体内容创作与知识库工作台插件（本地闭环）。

插件顶部采用**双域切换**（「创作」|「知识库」），打通从知识沉淀、选题孵化、底稿打磨到独立排版分发的完整闭环：

## 域一：创作（Create）

「创作」下按创作流横向编排为 **「选题 › 底稿 › 排版分发」** 三个阶段；底稿、选题与平台文案全部防抖自动保存，危险动作收进 `···` 菜单并支持撤销或原地二次确认。

### 选题（Topics）

- 独立的「选题」阶段，支持按「待写 / 已转底稿 / 已归档 / 全部」筛选与自动保存；选题可来源于底稿拆分、知识库文档一键「转为选题」、链接、用户想法或任意会话中调用 `media_station_save_topics` 写入。
- 选题存为 `30_Outputs/topics/<YYYY-MM-DD-slug>.md`，一题一文件；正文字段承载核心角度、目标读者、灵感来源、标签与素材提纲。
- 「开始写底稿」会先自动保存选题再新建底稿（把标题、角度、受众、来源与正文带入 draft.md），回写选题的 `status: drafted` 与 `article` 字段，并直接跳入底稿编辑与 `/draft-writing` 会话；重复立项返回已关联底稿。归档支持浮层「撤销」，永久删除需原地二次确认。

### 底稿（Drafts）与纯净写作态

- 底稿列表保留单一「新建底稿」入口，卡片展示状态、更新时间、标题、字数、已适配平台与「去排版」快捷入口。
- 点进文章进入沉浸式写作态（横向二级栏让位给单行文档栏），右侧协作区为 **「AI 助手 | AIGC 检测 | 历史版本」** 三个同级 Tab；一篇 bundle 底稿对应一个 DSH session，映射保存在 `~/.dsh/media-station/ai-sessions.json`。若当前绑定会话被用于其他任务，可在面板头部直接点击「新建会话」解绑并开启全新会话（原会话仍保留在 DSH 左侧列表，且浮层支持「撤销」），或在 `···` 菜单中「解绑当前会话」。
- 底稿编辑防抖自动保存，切换文章或跳转排版前自动刷盘；空稿时右侧「AI 助手」提供「基于知识库素材起草初稿」一键启动，选区同步到会话快捷操作，顶部支持「源码」切换、「存一版」与「去排版分发 →」。
- 会话 turn 结束后插件 reconcile 外部 `draft.md` 修改并补快照；编辑器有未同步冲突时由用户选择采用 AI 版本或保留当前修改（备份 AI 版本）。
- **AIGC 检测**：在「设置 → AIGC 检测」填入腾讯云 EdgeOne Makers 的网关 Base URL 与 API Key（默认 `https://ai-gateway.edgeone.link`，优先读取环境变量 `MAKERS_MODELS_KEY`，密钥仅存本机且不回传页面），在编辑页右侧点击「开始检测」。插件先刷盘当前底稿，再以 `is_merge: false` 调用朱雀文本检测 `zhuque-text`，把逐段 `label`（`0` 人工 / `1` AI / `2` 疑似 AI）、置信度与位置写入 `checks/aigc-check.json`；右侧列出整体 AI 置信度、三类占比和按风险排序的段落，点击「定位」跳回原文，阅读排版里用错误色 / 警告色标出 AI / 疑似 AI 段落。底稿修改后旧报告会显示已过期并不再高亮。结果仅供辅助判断；同步调用 45 秒超时、不自动重试，也不包含图片检测。

### 排版分发（Publish）与配图

- 独立全屏「排版分发」阶段，顶部支持作品下拉切换与「改底稿文字」回跳。进入后是 **「说清楚 → 看方案 → 出成品」** 三步：第 1 步填写发布简报（渠道、读者 / 场景、看完记住什么、篇幅、硬约束），也可点「AI 先帮我拟一份简报」走 `/publish-brief` 按底稿预填四项；`生成内容方案` 把 `/publish-plan` 发给当前文章会话；第 2 步读回 AI 写回的方案（主心骨、标题、内容骨架 / 3:4 页序、推荐风格与理由），可写修改意见；**确认方案后**才发对应生成 Skill（公众号 → `wechat-layout`，小红书 / 小绿书 → `xiaohongshu-note` + `social-cards` 套图指令）并在第 3 步回到现有成品、校验与复制。简报和方案按文章 × 渠道存 `publish-prep.json`；方案请求超时 45 秒转可重试的失败态。方案或成稿内容生成期间，发布区顶部操作、步骤切换、频道切换与各生成 / 编辑入口统一锁定并显示大字号状态条，完成后自动恢复。
- 渠道选择收进第 1 步「发到哪」的三张选择卡；第 2 / 3 步可点步骤条回简报换渠道。风格 / 色板在方案阶段只给 1 个推荐 + 「换一个」，不再在首屏常驻铺开。
- **公众号**：实时渲染内置风格并宽屏预览，支持封面展示与一键「复制公众号排版」（即时状态反馈）。
- **小红书 / 小绿书**：合并为一个 3:4 发布渠道，文案与套图只生成一份；空白态提供「让 AI 生成」一键在右侧「AI 助手」预填 `/xiaohongshu-note`（渠道、底稿与卡片目录）并写回（复用同一文章持久会话，切换不中断），正文编辑自动保存。新数据统一写入 `platforms/xiaohongshu.md` 与 `cards/xiaohongshu/`；旧 `wechat-tuwen` 文件、方案、简报与卡片保留读取兼容，API 写入会自动归并到 `xiaohongshu`。
- 排版分发中的右侧 **「配图 | AI 助手」** 栏默认收起，「配图」与「AI 助手」从顶部右上角按需展开，展开后可用栏内「收起」回到全宽预览；集中管理本篇 `assets/` 图片上传、知识库选图归集、内置生图（密钥仅存本机 `~/.dsh/media-station/settings.json`，权限 `0600`）与删除二次确认。
- 「配图」面板提供 **Gemini 配图（AI 助手）**：填写可选需求、画幅和分辨率后，会把 `/gemini-image` 指令连同底稿、`assets` 路径预填到当前文章的绑定会话；确认发送后由 AI 助手通过本机已登录的 `ego-browser` 调用 `gemini-image` 生成图片，会话结束后工作台自动刷新配图。`social-cards` 的「允许 AI 生成插画」策略也会在缺图时走同一条生图链路。

### 宿主工具与技能

- 全局注册、按当前 session 绑定解析文章的工具：`media_station_current_article`、`media_station_save_draft`、`media_station_save_platform_copy`、`media_station_save_publish_plan`、`media_station_save_publish_brief`。未绑定 session 的调用返回明确错误；`save_draft` 会写入快照，`save_publish_plan` 写回当前渠道的内容方案（确认前不改成品），`save_publish_brief` 回填第 1 步的四项简报。
- 选题工具 `media_station_list_topics` 与 `media_station_save_topics` 不要求 session 绑定文章；`save_topics` 按「标题 + 来源」去重，重复调用会更新已有选题而不是产生副本。会话已绑定底稿且未显式给出来源时，来源默认记为当前底稿 slug。
- `skills/dbs/subskills/<id>/SKILL.md` 的 8 个 dbs 子技能注册为运行时技能（`modelInvocable: false`、`userInvocable: true`），可通过 composer 的 `/` 菜单调用。
- `/draft-writing`、`/dbs` 由项目 skill 发现机制从 `home-repos/.dsh/skills`（指向 `skills/`）发现；`/xiaohongshu-note` 等排版分发 Skill 也走同一机制，会话 cwd 为 home-repos 根时生效。
- 要求 DSH >= `0.2.3-alpha.3`，以提供共享 Conversation 嵌入与 session 创建能力。

## 域二：知识库（Knowledge）

与「创作」对称的横向四项导航（**「图谱概览 | 文档 | 检索 | 整理与体检」**），专注输入与长期沉淀，文档编辑自动保存，图谱节点与文档均支持一键「转为选题」或「以此起草」直达创作域：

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
│   ├── xiaohongshu.md  # 小红书 / 小绿书统一版本
│   └── wechat-tuwen.md # 旧版小绿书兼容数据，不再单独生成
├── interview.json      # 旧版采访面板结构化状态；保留在磁盘，不再写入或读取
└── checks/
    ├── aigc-check.json # 最近一次朱雀 AIGC 文本检测报告（按段落保存）
    └── ai-check.json   # 旧版 AI 味检测与 Skill 运行记录；仅兼容读取，不再写入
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
