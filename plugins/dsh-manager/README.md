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
| `homeRepoRoot` | `process.cwd()` | 主 Session 的合成锚定根目录（仅在未设置 `mainSessionId` 时决定 cwd） |
| `mainSessionId` | 未设置 | 把一条已有会话指定为管家主 Session；锚定目录取该会话自身的 cwd，管家因此可以落在任意项目下 |
| `memoryRoot` | `<homeRepoRoot>/memory` | 长期记忆 Markdown 目录；与主 Session 的锚定目录相互独立，Desktop 下建议显式配置 |
| `memoryBudgetBytes` | `12288` | 注入主 Session 的 `MEMORY.md` 最大字节预算 |
| `requireCoreMemoryApproval` | `true` | 修改 `memory/MEMORY.md` 前是否触发原生 `userApproval` |

## 主 Session 的 Workspace 归属

`agents.create` 建出的 Session 不会自动进入 Workspace 注册表，而 IM 会话绑定（`dsh-im` 的 `/session`）只接受已挂在某个 Workspace 下的 Session、或位于 IM 未分组目录的 Session。因此主 Session 在创建/复用后会做一次尽力而为的挂靠：

1. 按 cwd 找已有 Workspace（`resolveByPath` / `list`），
2. 找不到就用锚定目录（会话 cwd 或 `homeRepoRoot`）建一个，
3. 再 `attachSession`。

挂靠失败只记 warn，不影响主 Session 启动。

## 选择主 Session

- **未设置 `mainSessionId`（默认）**：插件合成 `steward-main-<uuid>`，cwd 取 `homeRepoRoot`。`homeRepoRoot` 改动后（记录中的 cwd 与配置不一致）会**重新锚定**：用新目录建一条新 Session 并更新锚定记录，旧 Session 保留在持久化里仍可打开。
- **面板固定（推荐日常使用）**：在管家页面「固定管家主 Session」卡片的下拉里选一条会话点「设为管家」，或点「恢复自动锚定」回到合成锚点。固定结果写进 steward 域的锚定记录（`pinned`），跨重启与热重载继续生效，不需要改配置。
- **设置 `mainSessionId`**：直接接管这条已有会话，锚定目录取它会话头里的 cwd（可指向某个项目仓），并挂到对应 Workspace；`homeRepoRoot` 此时只作为 `memoryRoot` 的默认基准。改动该配置即切换管家会话，记录始终只有一条，旧会话同样保留。**配置优先级高于面板固定**，配了就以配置为准。
- 指定的会话不存在时启动会失败并记 warn，而不是悄悄另建一条；已经处于活跃状态的会话不会被插件接管所有权，插件卸载时也不会关闭它。

## 开发与验证

```sh
cd repos/dsh
./check-plugins-against-harness.sh dsh-manager external-agents
pnpm --filter @charonx/dsh-manager run typecheck
pnpm --filter @charonx/dsh-manager run build
pnpm --filter @charonx/dsh-manager run test
pnpm --filter @charonx/dsh-manager run e2e
```
