# 0017 — 管家小 Agent + 计划文档状态机与通用放开沙箱

日期：2026-12-02
状态：已采纳
关联：ADR-0008（Flow IR v3）、ADR-0015（管家按计划调度）、ADR-0016（会话治理闸）

## 背景

ADR-0015 把 `flow` 退回为模板并引入 `dsh_manager_job`，但实际落地中仍存在三个刚性耦合：

1. **规划与推进仍为硬编码**：`planForTicket` 仅过滤 `align` 预检并机械展开 `flow.steps`，管家小 Agent 无法读取 `scratchDir`（例如检查 `align-card.md` 是否已存在）来裁剪前置步骤；节点完成后的流转由 `advanceJob` 硬编码顺序推进，缺少针对上下文动态跳步、插步或调整的能力。
2. **只读步强锁 OS 沙箱且 Prompt 硬编码文件名**：`executor-service` 对 `readOnly: true` 节点统一施以 `read-only` 沙箱与 `writable: false`，连 `scratch/` 写入和门禁脚本里的 `mktemp` 也被拦截；`prompt-builder` 对所有只读节点硬塞 `review-report.md` / `test-report.log`，把特定流程产物写进了通用底座。
3. **Worktree 本地分支滞后**：`ensureTicketWorktree` 仅校验本地 `baseBranch`（如 `main`）而不先 `git fetch`，当本地分支落后 `origin/<baseBranch>` 时会基于旧基线切出特性分支。

## 决策

1. **`plan.md` 双向同步状态机 + 管家事件驱动**：
   - 每张工单维护一份 `plan.md`（位于 `scratchDir/plan.md`，无 `scratchDir` 时落在 `.dsh-manager/jobs/<ticketId>.md`）；每次通过 `saveJobAndSyncPlan` 更新 `jobStore` 时原子同步写入 `plan.md`，看板 `JobPlan` 无损渲染。
   - 为管家小 Agent 挂载与具体 Flow 无关的基础工具：`list_scratch_files`、`read_scratch_file`、`set_job_plan`、`update_job_node`、`dispatch_node`、`ask_human`、`finish_ticket`，并以每工单串行锁（`withJobLock`）防止同轮并发 tool-call 竞态。
   - 接单初始化、节点结算（`onDispatchSettled`，含外部 CLI 完成路径）及人工回复 Attention 后均携带最新 `plan.md` 与事件摘要唤醒管家小 Agent 自主决策下一步；`SessionGovernor` 与 `StewardCircuit` 继续作为防死循环硬护栏。
2. **放开执行器底层写权限**：
   - 只要工单已映射到项目（`projectId !== undefined`），无论节点是否标为 `readOnly`，内建会话一律使用 `workspace-write`（并对可写根做 `realpathSync` 物理路径解析），外部 CLI 一律传 `writable: true`。
   - `readOnly` 仅作为 Prompt `## 约束` 中的软要求（不修改仓库被跟踪代码），并移除 `prompt-builder.ts` 中硬编码的 `review-report.md` / `test-report.log` 行。外部高风险操作（`local_merge_branch`、`push_branch`、`create_mr_or_pr`）继续保留人工 `Approval` 门禁。
3. **Worktree 拉取远端基线**：
   - `ensureTicketWorktree` 在检测到 `origin` 时先执行非致命 `git fetch origin <baseBranch>`，优先以 `origin/<baseBranch>` 作为新分支起点；离线或无远端时降级到本地 `<baseBranch>` 并记录 warn 日志。

## 后果

- 新增或修改任何 Flow/Playbook 无需改动 `dsh-manager` 底座代码；管家可根据 `scratchDir` 现有产物（如 `align-card.md`）自由裁剪前置节点。
- 只读调研/核验节点在各异构执行器（内建、Claude、Codex、Cursor、Agy、Pi）下均可正常写 `scratch/` 与临时目录，不再因沙箱权限命名差异而阻塞。
- 当模型驱动的推进轮次未产生动作或失败时，系统通过 `job-steward-stalled` Attention 显式交还人工，避免静默卡死。
