# `@charonx/dsh-manager` Glossary

| 术语 | 定义 | 非本模块职责 |
|---|---|---|
| **管家主 Session（Steward Main Session）** | 由 `mainSessionId` 指定、或按 `homeRepoRoot` 合成，且跨重启复用的唯一 Root Session，负责对话、记忆与任务派发 | 不在插件内硬编码多角色人设或替代各任务 Session 改码 |
| **长期记忆（Steward Memory）** | 保存在 `memoryRoot`（默认 `<homeRepoRoot>/memory`，本项目部署为 `home-repos/memory/`）的 Markdown 文件层（`MEMORY.md` 常驻索引、`topics/*.md`、`log/YYYY-MM.md`） | 严格独立于个人知识库 `repos/knowledge/`，也不自建向量库 |
| **跨会话通讯桥（Session Bridge）** | 连接主 Session 与其派发出的独立 Workspace Root Session 的双向收发与回合终态回传机制 | 不建 `worktree`、不解析 Playbook 状态机、不做静态仓库映射 |
| **受管派发回合（Managed Dispatch Turn）** | 由 `steward_spawn_session` 或 `steward_session_send` 发起的回合；结束未主动调用 `steward_report_back` 时自动向主 Session 摘要回传 | 用户直接在子 Session 手动续聊开启的回合不自动回传 |
