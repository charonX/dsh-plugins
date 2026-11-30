# 0016 — 自动会话必须经过会话治理闸

日期：2026-11-30
状态：已采纳

## 背景

2026-11-28 20:00 至 11-29 14:17，插件在约 18 小时内自动创建了 **17,882 个会话**，其中
agy 侧留下 17,512 个 512 KB 的会话库（合计约 12 GB）。触发点是一张已经结束、但从未写入
review 记录的工单 `ticket-direct-83f33a65-…`：它的两个 dispatch 都是 `ended/ready`，
`reviewBacklog()` 每 5 秒把它们重新排进 review，而每轮 review 都会新建一个一次性会话。

复盘出四个成因，全部与「会话是自动创建的、但没有任何护栏」有关：

1. **失败契约缺失**：`reviewDispatch` 在 `verdict === undefined` 时静默返回，不写记录也不
   报错，于是条目永远留在 backlog（ADR 0015 后整段 review 已不再使用）。
2. **重试无预算**：`reviewPending` 的 `catch { break }` 只是退出本轮，下一 tick 原样重来。
3. **熔断器量错了对象**：它只看 turn 有没有抛异常。模型因配额耗尽返回一句
   「quota reached」即算 `completed`，被计为成功，熔断器永不打开。
4. **每次 turn 一个新会话**：`dsh-manager-steward-<kind>-<uuid8>` 每轮新建，超时/失败后
   也不回收，DSH 与 agy 两侧同步堆积。

除此之外，同类「模型没有调用必填工具」的静默路径还存在于 eval / route / end-suggestion
三个 turn kind。因此修复不能只补 review 一处，必须对所有自动创建会话的入口统一设闸。

## 决策

1. **所有自动会话经 `SessionGovernor`。** 目前只有两类入口：steward 的四个 turn
   （`steward.eval`、`steward.batch-eval`、`steward.route`、`steward.end-suggestion`）与
   executor 的 `dispatch.exec`。前者用 `governor.run({kind, entityId, sessionId, produced, body})`，
   后者自行管理会话生命周期，用 `governor.admit('dispatch.exec', dispatchId)` 只过闸不包裹。
2. **三道闸**：同一实体并发闸、失败次数闸（默认 3 次）、速率闸（单类 60/小时、全局 300/小时，
   滑动窗口）。达到次数上限抛 `SessionRefused('attempts-exhausted')`；速率超限按设置
   `onRateBreach` 处理，默认 `pause`：停摆所有自动 turn，直到人来 `resume`。
3. **产物契约**：调用方必须传 `produced()`，判断本轮是否写下了必填产物（eval 记录、路由
   决策、end 建议、review verdict）。`false` 视为 inconclusive：`attempts++` 并抛
   `SessionInconclusiveError`，调用方保留自己的兜底语义（如 batch-eval 的
   `abandonInconclusive`），不再静默空转。
4. **失败分类**：`classifySessionFailure()` 把错误归为 timeout / provider-exhausted /
   crashed。识别到配额、credits、rate limit、402、resource exhausted 时无条件触发
   `onBreach` → `steward.pause(reason)`，不消耗重试预算。
5. **审计看门狗**：会话账本（`dsh_manager_session.ledger`，每次 turn 的 start/end）由
   watchdog 按 1 小时窗口检查，单实体 ≥12 次或单类 ≥120 次即判为风暴：停摆 steward 并铸
   attention，即使进程重启丢了 governor 的内存窗口也能拦住。
6. **参数可配**：`maxAttempts`、`perKindPerHour`、`globalPerHour`、`onRateBreach` 进入
   DSH 设置（`sessionGuard`），前端设置页「通用」分组可改，默认值兜底。
7. **legacy review 删除干净。** `reviewPending` / `reviewBacklog` / `reviewDispatch` /
   `applyReview` / `record_review` 工具一并删除，不再保留死开关与不可达代码。
8. **存量工单迁移为 job。** 进程启动后的首个 tick 把启动前就已存在、且还没有 job 的工单
   按 `planForTicket` 回填计划：已结束的把节点全部置 `done`，其余交给正常 job 分支派发。
   运行期新铸的工单（`createdAt >= startedAt`）不参与迁移，避免与正常派发抢同一节点。

## 后果

- 会话创建从「每个 turn 一个新会话、失败即重来」变成「有并发/次数/速率上限，产物缺失计
  失败，配额耗尽直接停摆并通知人」。
- 一个 kind 的失败不再淹没整个插件：次数耗尽后该实体被拒，其它实体照常推进；速率超限是
  全局停摆，需要人工 `resume`。
- `stewardStatus()` 会带出 `paused` 原因；watchdog 的会话风暴 attention 与熔断器 attention
  并存，前者防重启丢窗，后者防短时错误风暴。
- 代价：调用方必须提供 `entityId` 与 `produced()` 契约，新增 turn kind 时需要同步维护，
  否则会在 review 时被指出缺少产物判断。
