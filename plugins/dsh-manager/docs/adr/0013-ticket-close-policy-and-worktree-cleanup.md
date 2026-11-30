# ADR 0013：工单收口策略可配置，worktree 在收口时按条件清理

- 状态：已采纳（2026-11-27）
- 相关：ADR 0011（提示词预算）、ADR 0012（提示词版式）

## 背景

两条规则原先都是全域硬编码：

1. **只有人能结束工单**。`src/review/review-core.ts:96-108` 的 `canEndTicket()` 只承认
   `acceptance-passed`（人工验收）与 `suggest-end-confirmed`（人工确认建议收口）；
   `reviewPath()` 对 `pass` 一律返回 `acceptance`，于是 `src/steward-service.ts` 在 pass 后
   必开一条 `kind: 'review'` 的验收 Attention。写代码票这是对的——没人验过就不该收；
   但只读验证、冒烟、文档类票也走这条路，就会永远挂在“待人工”，冒烟票实测就这么挂了一晚。
2. **worktree 没人清理**。`removeTicketWorktree` 只有两个调用点：落地合入（
   `src/dispatch/landing-ops.ts:275`，`removeWorktreeOnSuccess` 为真时）与看板手动按钮
   （`ticketWorktreeRemove`）。没有 flow 的票没有落地步，于是 `repos/dsh/.dsh-worktrees/`
   下会累积孤立的 worktree。而 `removeTicketWorktree` 用的是 `git worktree remove --force`，
   直接挂到收口流程会静默删掉未提交的工作。

## 决策

1. **工单新增 `closePolicy`**（`'human' | 'auto'`，缺省 `human`）：
   - `human`：保持现状，pass 后开验收 Attention，只有人的回答能结束票；
   - `auto`：Steward 自己 pass 后直接 `finishTicket(...)`，理由写进时间线
     （`review passed; auto-accepted (closePolicy=auto)`），**不建验收 Attention**；
     评审记录（ReviewRecord）照旧落盘，证据链不变。
2. **由出单方声明**：`dsh_manager_create_ticket` 与 `dsh_manager_revise_ticket` 都接受
   `closePolicy`；revise 传空串等于重置回 `human`。不做“按标题前缀/strength 隐式推导”——
   隐式规则在快照里看不见，事后没人能解释某张票为什么自己结束了。
3. **收口清理安全前置**：`finishTicket()` 末尾调用 `executor.cleanupWorktreeOnEnd(ticketId)`，
   仅当以下条件全部成立才删（`src/review/close-policy.ts` 的 `shouldRemoveWorktree`）：
   目录存在、没有活动派工、`git status --porcelain` 为空、且
   `git rev-list --count <mergeTarget|baseBranch>..<branch>` 为 0。
   任何一条不成立就保留，并在时间线追加 `worktree kept: <原因>`。
4. **规则位置不变**：`canEndTicket()` 仍是“哪些事件能结束票”的唯一裁决点；本 ADR 只在它之上
   增加票级开关，`human` 路径逐字节不变。

## 补充（2026-11-30）：flow 级缺省与合并审批门禁

- `closePolicy` 增加 **flow 级缺省**：`effectiveClosePolicy(ticket, flow)` 先看票级，再看 flow，
  最后回落 `human`。代码类 playbook 在 frontmatter 声明 `closePolicy: auto`，编译进 Flow IR，
  不必每张票手动指定。
- `auto` 的语义从「Steward pass 就收」收紧为「合并审批已给出人工决定才收」：代码 flow 的
  最后一步是可写的「合并到 test」，`local_merge_branch` 触发 `merge-mr` Approval，提问文案
  明确写出目标分支。人拒绝合并时，`mergeApproval()` 会让 Steward 开一条提问并保留工单与
  分支，绝不把拒绝当成通过；没有合并决定时回落到人工验收，不静默收单。
- 非 flow 的独立工单显式声明 `closePolicy: auto` 时仍在 review pass 后直接收口：这是本 ADR
  最初的只读冒烟/文档杂务场景，出单人已在创建时作出选择，且没有分支需要落地。
- 非代码 flow（如 knowledge-creation）仍保持 `human` 缺省。

## 备选与否决

- **按标题前缀 `[verify]` 推导**：隐式、不可审计，改标题就改行为。
- **给验证票加一条落地 flow step**：为了删目录引入 5 阶段流水线，过重。
- **收口时无条件删 worktree**：`--force` 会连未提交的修复一起删掉，且分支上的提交若无合入就只剩
  reflog。
- **保持全域人工验收**：冒烟与只读验证票会无限期占着“待人工”列，掩盖真正需要人看的票。

## 后果

- 冒烟与只读验证票可达 `ended`，不再靠人点一下；写代码票的默认行为未变。
- `repos/dsh/.dsh-worktrees/` 的孤儿目录收敛：干净且已合入的自动删，脏的留在原地且在时间线说明原因。
- `closePolicy=auto` 是“跳过人的复核”，因此只应由出单方显式声明；工具描述里已写明适用范围
  （read-only verification、smoke、doc chores）。
