# @charonx/dsh-media-station

> 面向 **DeepSeek Harness (dsh)** 的个人轻量自媒体内容创作工作台插件（本地闭环）。

以底稿为中心，解决单篇文章从打磨、AI 味检测到多平台衍生与图片归集的核心摩擦：

1. **底稿居中 + 选区弹框改写**：直接编辑 Markdown 底稿，划选任意段落或句子弹出修改意见框，针对局部调用宿主模型改写。
2. **可视化 Diff 与自动快照**：局部改写提供词级红删绿增 Diff 确认；每次接受改写或手动存档自动在 `.history/` 留档，支持任意历史版本逐行对比与回滚。
3. **固定 `dbs` 写作步骤轨**：侧边栏固化打磨、质检、包装三阶段 `dbs` 写作 Skill，动态读取本地 `skills/dbs/subskills/<name>/SKILL.md` 执行；`dbs-ai-check` 支持点击命中条目直接高亮定位底稿原句。
4. **本地闭环多平台成品**：基于同一份底稿产出可直接复制的**公众号行内样式 HTML**（内置 `dbs-wechat-html` 6 套精选风格与实时预览）、**小红书版**、**公众号图文（小绿书）版**。
5. **图片产物统一归集与可配置生图**：文章目录 `assets/` 平铺预览与上传，支持从知识库既有图片目录一键归集，并支持在设置中配置 Gemini 或 OpenAI-compatible 生图接口（密钥仅存本机 `~/.dsh/media-station/settings.json`，权限 `0600`，前端脱敏不回显）。

## 目录结构约定（`repos/knowledge/30_Outputs/drafts`）

每篇文章一个独立文件夹（同时兼容扫描既有单文件 `.md` 并支持一键升级）：

```text
<draftsDir>/<article-slug>/
├── draft.md            # 主底稿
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
