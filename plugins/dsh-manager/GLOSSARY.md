# `@charonx/dsh-manager` Glossary

| 术语 | 定义 | 非本模块职责 |
|---|---|---|
| **Bot（多管家实例）** | 拥有独立 `botId`、Root Session、工作区目录（`cwd`）、人设提示（`persona`）、模型覆写（`modelOverride`）、启停状态与记忆/派发策略的一等运行单元（`default` Bot 兼容继承原 Steward Main） | 不做 Bot 间相互通信，不在插件内硬编码业务仓库静态规则 |
| **长期记忆（Steward Memory）** | 按 Bot 的 `memoryMode` 挂载的 Markdown 记忆层：`default` 复用 `<homeRepoRoot>/memory/`；其余 Bot 的 `isolated` 隔离至 `<homeRepoRoot>/bots/<botId>/memory/`，`shared` 共用主记忆，`none` 完全禁用 | 严格独立于个人知识库 `repos/knowledge/`，也不自建向量库 |
| **Bot 通讯桥（Session Bridge）** | 按 `botId` 隔离连接各 Bot 的 Root Session 与其派发出的独立 Workspace Root Session 的双向收发、回合终态回传与经 `dshIm.describeConversation` + `send` 的绑定 IM 投递机制 | 不建 `worktree`、不解析 Playbook 状态机、不篡改 `dsh-im` 源码 |
| **受管派发回合（Managed Dispatch Turn）** | 由所属 Bot 通过 `steward_spawn_session` 或 `steward_session_send` 发起的回合；结束未主动调用 `steward_report_back` 时仅回推归属 Bot 及其绑定 IM | 用户直接在子 Session 手动续聊开启的回合不自动回传 |
