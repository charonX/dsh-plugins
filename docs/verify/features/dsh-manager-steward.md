# Dsh Manager 多 Bot 管家 Hub 验证手册

## Sub-features

- 多 Bot Root Session 与 v2->v3 迁移：默认 Bot（`id="default"`，兼容遗留 `main` 表记录）及自定义 Bot 各自拥有独立 Root Session、人格设定（`persona`）、工作区（`cwd`）、模型覆盖（`modelOverride`）与启停状态；同一 `sessionId` 跨 Bot 互斥
- 分 Bot 记忆隔离与共享：`isolated`（默认 Bot 用 `<homeRepoRoot>/memory/`，其余 Bot 用 `<homeRepoRoot>/bots/<botId>/memory/`）、`shared`（共用 `<homeRepoRoot>/memory/`）与 `none` 三模式隔离；核心 `MEMORY.md` 写入走原生 `userApproval` 审批
- 分 Bot 隔离的独立 Root Session 通讯桥：`steward_spawn_session`、`steward_session_send`、`steward_session_list`、`steward_session_stop` 与 `steward_report_back` 按 `botId` 强隔离归属，派发回合结束仅唤醒所属 Bot 并经 `dshIm.describeConversation` + `conversationKeyToDraftTarget` + `dshIm.send`（及旧 `deliverSessionText` 回退）向绑定 IM 主动推送
- Bots 管理工作台 Web UI：左侧 Bot 列表 + 右侧配置详情（创建/启停/删除、Root Session 锚定/采纳、微信快捷配对并自动对齐 `workspace`、人设/记忆模式/模型选择、按 Bot 过滤的派发列表与 `MEMORY.md` 预览）

## Driving it

1. 全量宿主机与插件类型检查、构建、单测/Boot 测试、兼容检查及宿主一致性门禁：
   `pnpm --filter @charonx/dsh-manager run typecheck && pnpm --filter @charonx/dsh-manager run build && pnpm --filter @charonx/dsh-manager run test && pnpm --filter @charonx/dsh-external-agents run test && ./check-plugins-against-harness.sh dsh-manager external-agents`
2. 真实 `dsh web` Bots 工作台全栈集成 E2E：
   `pnpm --filter @charonx/dsh-manager run e2e`
