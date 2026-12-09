# Dsh Manager 极简管家 Hub 验证手册

## Sub-features

- 固定管家主 Session 锚定：在配置工作区（默认 `home-repos`）保留唯一固定 Root Session（`Steward Main`），重载不重复创建
- 长期记忆（`home-repos/memory/`）：仅向管家主 Session 注入 `MEMORY.md`，核心修改走原生 `userApproval` 审批，主题与日志按需检索读回
- 跨独立 Root Session 通讯桥：`steward_spawn_session`、`steward_session_send`、`steward_session_list`、`steward_session_stop` 与 `steward_report_back`（含派发回合结束自动回推主 Session 与 `dshIm.deliverSessionText`）
- 极简单页 Web UI：左侧栏入口展示主 Session 入口、近期派发 Session 列表（支持一键打开）与 `MEMORY.md` 只读预览

## Driving it

1. 全量宿主机与插件构建、单测及宿主一致性门禁：
   `pnpm --filter @charonx/dsh-manager run build && pnpm --filter @charonx/dsh-manager run test && pnpm --filter @charonx/external-agents run test && ./check-plugins-against-harness.sh dsh-manager external-agents`
2. 真实 `dsh web` 单页状态与交互 E2E：
   `pnpm --filter @charonx/dsh-manager run e2e`
