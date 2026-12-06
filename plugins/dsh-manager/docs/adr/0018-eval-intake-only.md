# ADR 0018：Eval 只做接单，Playbook 由 Owner 选择

- 状态：已采纳
- 日期：2026-12-04

## 背景

Steward 的 Eval 曾同时承担两件事：判断一批 Trigger 是否该成票（intake），以及为接单的工单选定 playbook、规划 worktree 与步骤（routing）。Flow IR 收敛为极薄的 Playbook 清单后，路由所需的 `flowId` / `worktree` / `skipStepIds` 只能由模型在分诊 prompt 里猜测：prompt 里塞进完整 flow 清单，模型在判断“是否接单”之外还要做编排决策，既挤占分诊上下文，也让 eval 记录承载了不属于它的语义。

与此同时，每张工单已有持久的 Owner 会话，它会读取 flow 正文（`owner.md` 契约）并统筹执行。playbook 的选择因此有更合适的归属：Owner 在拿到工单全文后，比只看 trigger 摘要的分诊 turn 更有信息做这个判断。

## 决策

1. **Eval 只做 intake**：判定 accept / ignore / stop / incomplete，产出 title、scope、rationale、optional dependsOn；不再输出 `flowId`、worktree 计划或步骤裁剪。
2. **Playbook 由 Owner 首轮选择**：没有绑定 playbook 的工单，Owner seed 里给出 enabled flow 目录（id / name / when），Owner 通过新工具 `select_playbook` 选定并持久化到 `ticket.playbookId`，随后拿到该 playbook 正文继续。
3. **确定性兜底**：Owner 未选择就调用 `finish_ticket` 时，Steward 用 `pickPlaybookFor`（`when` 词面匹配）补一个 playbook；永不覆盖 Owner 已做的选择。
4. **intake 记录扩展到所有入口**：直接建票（tool / IM）与后续工单同样写一条 Decision（`origin` = `direct` / `follow`），解释“这张票为什么存在”，不再出现“有票无记录”的盲区。
5. **candidate 语义不变**：仍只对推断证据或非自动接单模式出现，人工确认是唯一升级路径。

## 后果

- Eval prompt 更短，只用“要不要接、接成什么样”的判断语料；分诊质量不因 playbook 知识缺失而下降。
- 工单的 playbook 可能在 Owner 启动后几百毫秒内才落库；依赖 `playbookId` 的消费方需要容忍“暂时为空”，`ensurePlaybook` 提供确定性收口。
- `record_route` 工具与 `applyRoutePick` 一并移除；历史 tickets 上已写入的 `playbookId` 继续有效。
- 评估记录页新增“直接建票与后续工单”区块，与 eval 决策分开展示，避免把 intake 记录误读为分诊结论。

## 边界

- `dependsOn` 只接受**已经存在**的工单 ID；同一个批量里刚被接受、尚未 mint 的兄弟票无法引用（票 ID 由 evalId 推导，模型也不应依赖该格式）。这类依赖会被丢弃，并在决策记录 `droppedDependsOn` 中留证。
- intake 记录只证明“这张票为什么存在”，不承担执行期审计；执行细节仍以 dispatch / timeline / review 为准。
