# `@charonx/dsh-manager`

DeepSeek Harness 的**极简管家 Hub**：提供一个固定长期存在的主 Session（可通过 `dsh-im` 绑定 IM 聊天）、位于 `home-repos/memory/` 的长期记忆层，以及面向独立 Workspace Root Session 的轻量跨会话通讯桥。

## 核心职责

1. **固定管家主 Session（`main-session.ts`）**：
   - 在配置目录 `homeRepoRoot`（默认当前工作区根目录）创建并持久化唯一主 Session（`Steward Main`），跨重启复用同一 `mainSessionId`。
2. **`home-repos/memory/` 长期记忆（`memory.ts`）**：
   - `MEMORY.md`：精简高信噪比常驻核心记忆（受 `memoryBudgetBytes` 限制），**仅注入主 Session 上下文**（不污染独立任务 Session）。改写核心记忆默认走 DSH 原生 `userApproval`（支持 Web 与 `dsh-im` 私聊确认）。
   - `topics/*.md` & `log/YYYY-MM.md`：按需读写检索，不默认全量注入。
   - 工具：`steward_memory_read`、`steward_memory_search`、`steward_memory_write`。
3. **纯 Session 级跨独立会话通讯桥（`session-bridge.ts`）**：
   - 主 Session 侧工具：`steward_main_status`、`steward_spawn_session`、`steward_session_send`、`steward_session_list`、`steward_session_stop`。
   - 独立任务 Session 侧工具：`steward_report_back`（仅对派发会话激活）。
   - 不硬编码 `worktree`、`Flow IR` 或重型工单脚手架——工作区隔离（如 `create_worktree`）与 Playbook 读取交由任务 Session 自身按原生能力执行；派发回合结束时自动将终态摘要回推主 Session 并调用 `ctx.dshIm?.deliverSessionText(mainSessionId, ...)` 推送绑定的 IM。
4. **极简单页状态面板（`src/client/`）**：
   - 左侧栏入口仅展示主 Session 入口与状态、派发 Session 列表与一键跳转、`MEMORY.md` 只读预览。

## 配置（`StewardConfig`）

| 字段 | 默认值 | 说明 |
|---|---|---|
| `homeRepoRoot` | `process.cwd()` | 锚定主 Session 的工作区根目录 |
| `memoryRoot` | `<homeRepoRoot>/memory` | 长期记忆 Markdown 目录；与主 Session 的锚定目录相互独立，Desktop 下建议显式配置 |
| `memoryBudgetBytes` | `12288` | 注入主 Session 的 `MEMORY.md` 最大字节预算 |
| `requireCoreMemoryApproval` | `true` | 修改 `memory/MEMORY.md` 前是否触发原生 `userApproval` |

## 主 Session 的 Workspace 归属

`agents.create` 建出的 Session 不会自动进入 Workspace 注册表，而 IM 会话绑定（`dsh-im` 的 `/session`）只接受已挂在某个 Workspace 下的 Session、或位于 IM 未分组目录的 Session。因此主 Session 在创建/复用后会做一次尽力而为的挂靠：

1. 按 cwd 找已有 Workspace（`resolveByPath` / `list`），
2. 找不到就用 `homeRepoRoot` 建一个，
3. 再 `attachSession`。

挂靠失败只记 warn，不影响主 Session 启动。`homeRepoRoot` 改动后（记录中的 cwd 与配置不一致）会**重新锚定**：用新目录建一条新的 `steward-main-<uuid>` 并更新锚定记录，旧 Session 保留在持久化里仍可打开。

## 开发与验证

```sh
cd repos/dsh
./check-plugins-against-harness.sh dsh-manager external-agents
pnpm --filter @charonx/dsh-manager run typecheck
pnpm --filter @charonx/dsh-manager run build
pnpm --filter @charonx/dsh-manager run test
pnpm --filter @charonx/dsh-manager run e2e
```
