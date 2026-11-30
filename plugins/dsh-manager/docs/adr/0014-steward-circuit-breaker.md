# ADR 0014：Steward 连续失败熔断，避免模型故障时无限重试

- 状态：已采纳（2026-11-30）
- 相关：ADR 0008（Skill 驱动的 Flow IR 与薄 Steward）

## 背景

Steward 的 tick 每 5 秒跑一次 `runPending()` / `reviewPending()` / `runEndSuggestions()`。
每次失败只记日志并 `break`，把工单留在 backlog 等下个 tick——设计上假设失败是暂时的。
实际踩到的场景：Steward 配置的 Gemini 额度耗尽，每次 review 都失败，于是每 5 秒新开一个
隔离会话重试；一晚累积数百个 `dsh-manager-steward-steward.review-*` 会话，既烧资源，
又让看板看起来永远“忙”。

原来的 `watchdog` 只对**派工**连续失败计数并开提问，不覆盖 Steward 自身的调度循环。

## 决策

1. **Steward 级熔断器**（`src/steward/circuit-breaker.ts`）：
   - 连续失败达到 `failureThreshold`（缺省 3）→ `open`，冷却 `cooldownMs`（缺省 30s）；
   - 冷却结束进入 `half-open`，放行一次探测；成功即 `closed` 并清零；
   - 再失败则指数退避 `cooldownMs * 2^(failures-threshold)`，封顶 `maxCooldownMs`（缺省 15min）；
   - 累计失败达到 `haltAfter`（缺省 8）→ `halted`，不再自动重试，只能人工恢复。
2. **门禁在 turn 入口**：`runStewardTurn()` 是唯一出口，所有 tick 路径（含
   `scheduleReviewSoon`）在不可运行时直接短路并记录 `circuit` activity，不再新开会话。
3. **人工恢复**：`stewardResume` RPC 清零并恢复；看板状态条在 `open`/`halted` 时显示状态与
   「恢复管家」按钮，避免“看起来在跑、其实一直在失败”。
4. **配置可调**：`steward.failureThreshold / cooldownMs / maxCooldownMs / haltAfter`，
   经 zod 钳制上下限，非法值不让插件启动。

## 后果

- 模型故障从“无限重试”变成“有限重试 + 明确停顿”，资源消耗有上界。
- `halted` 后必须有人介入；状态条与 activity 让停顿可见，而不是静默卡住。
- 熔断是进程内状态：插件重启会清零，这是有意的——重启本身是一次人工动作。

## 备选与否决

- **只靠 watchdog**：否决。watchdog 按工单/派工计数，无法表达“Steward 整体不可用”。
- **直接停掉整个插件**：否决。其它工单、看板读取与人工操作仍应可用。
- **持久化熔断状态**：暂不做。重启即恢复符合“人在场”的假设，也避免把坏模型状态带到下一次启动。
