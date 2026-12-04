# 0015 — 管家按计划调度，flow 退为模板

日期：2026-11-30
状态：已采纳

## 背景

此前的实现把 `flow` 当成必须顺序执行的流水线：每个 step 铸一张子票，由主 Session 在
`review` 轮判断产出质量、决定通过、返工或收口。由此产生三个问题：

1. 代码工单在开发完成后还要人工确认一次，接着在合入 test 前再确认一次；
2. 质量判断被塞进管家，每个节点都要跑一次 LLM review，失败就无限重试；
3. 流程中途调整会改变在途工单的走向，人无法预期下一步是什么。

用户明确：**流程只是给管家提供建节点的参考**。真正要建的是任务（job），管家只需要判断
节点是否完成；完成与否不应由节点执行内容决定，也不该由管家反复读交付物。

## 决策

1. **一张任务票 = 一个 job。** 节点是票下的 dispatch 记录，不再有 `stageIndex` 子票链。
2. **计划落库。** 接单时管家按 flow 模板生成 `job.plan`（节点 id、标题、stepId、skills、
   optional/humanVerify），写入 `dsh_manager_job` domain。模板之后改动不影响在途 plan。
3. **flow 是模板库。** `align` 标记为 `preflight`，不进计划；`prototype` 可标记
   `optional` + `humanVerify`。
4. **节点完成 = 进程正常结束（`ready` / `not-needed`）。** 管家不做质量审阅、不读交付物、
   不维护 DoD。`failed` / `blocked` / `interrupted` 都算未完成。
5. **失败重试一次。** 同一节点第二次失败后停下，发 `job-failed` 问题等人工决定重跑或调整。
6. **可选节点先问人。** 执行前发 `job-optional`；拒绝即 `skipped`，原因记入 job context。
7. **人工验收节点。** `humanVerify` 节点完成后发 `job-verify`；拒绝带意见，节点回到
   `planned` 并重跑，意见作为下一次的失败摘要。
8. **关单由人决定。** 计划走完发 `job-close`；确认后 `finishTicket`，拒绝则保持打开。
   不再有 flow 级 `closePolicy: auto` 自动收口。
9. **对话延续。** 节点内 `ask_user` 的回答以原文作为 continuation 发回同一会话；会话已结束
   时用最后一跳 `sessionId` + `resumeOf` 新建 dispatch，不重发整份派工提示词。
10. **合入 test 仍是人工门。** `local_merge_branch` 的 approval 文案带上目标分支；拒绝时
    工单保持打开，不伪装成功。

## 后果

- 删除了对审阅轮的依赖：`reviewBacklog()` 返回空，新的 job 票不会进入旧的
  review/acceptance 路径；`closePolicy` schema 保留但仅作历史兼容。
- 依赖审阅轮的两个能力一并下线：自动后续工单提议、从拒绝中提炼 Policy 提议。需要时由人
  手动建票；ADR 0013 的自动收口语义不再适用于新票。
  （2026-12-04 更新：Policy 与决策记录已整体移除，长期偏好改由 `AGENTS.md` 与流程 Skill 承载。）
- 在途旧票仍可按旧数据结束；新票一律走 job runtime。
- 新增 `dsh_manager_job` storage domain，升级时自动建表；旧看板数据无需迁移。
- 测试改为按 job 语义断言：单票多节点、失败重试一次、可选/验收门、关单由人确认。
  旧的 stage/onFail/humanConfirm/review/auto-close 用例随行为下线删除。

## 备选方案

- **保留 review 轮但默认 pass**：仍需每节点一次 LLM 调用，且把质量判断留在管家，否决。
- **flow 直接执行、不落计划**：中途改 flow 会影响在途工单，无法回答"下一步是什么"，否决。
- **把 DoD 放进节点提示词**：质量责任应归编排 flow 的人，而不是管家运行时，否决。
