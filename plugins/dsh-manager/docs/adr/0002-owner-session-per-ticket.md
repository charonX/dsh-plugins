# ADR 0002: 每张工单一个 owner 会话

- 状态：已采纳（2026-12-03）
- 取代：[ADR 0017](0017-steward-agent-plan-state-machine.md)

## 背景

0017 让管家小 Agent 为每张工单编写 `plan.md` 状态机，再按节点派发 Executor。实践暴露出两个问题：计划与执行分属两个 Agent，上下文在节点之间丢失；管家用工具改写模板语义（goal/skills），流程真相出现第二份。

## 决策

- 工单 = 看板记录 + 一个持久 owner 会话（`dsh-manager-owner-<ticketId>`）。owner 读工单事实与 playbook 正文，自行决定顺序，用 `subagent` 分派节点。
- playbook 只保留 `id`/`name`/`when` + 散文正文；Flow IR 退化为 manifest，没有步骤语义、没有 `plan.md`、没有 job 状态机。
- 路由是确定性的：管家按 `when` 选 playbook、建 owner 会话、起第一轮。管家的 `set_job_plan`/`update_job_node`/`dispatch_node` 已删除。
- 节点的完成判据写在 playbook 正文与对应 Skill 里；代码不新增产物门禁，关闭策略仍是 `closePolicy`（默认 `human`）。

## 后果

- `src/job/*`、`jobStore`、plan 视图与相关测试已删除；`steward-service.ts` 从 2906 行降到约 1700 行。
- 看板不再展示节点级计划，改为展示 owner 会话与工单状态；进度通过会话与 attention 观察。
- 跨 CLI 节点仍靠 owner 中介：子代理看不到父会话，交接口径见 source-context / parent-context 快照。
