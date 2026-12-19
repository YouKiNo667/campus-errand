# 校园可信代办 · 规则与数据层（BE）

> 归属：BE（规则与数据）。规则实现唯一事实来源为 `src/services/**`，本文档与代码同步维护。
> 上游依据：`docs/product-spec.md` v1.1 的 R-01～R-09 与附录 A/B。
> 本文档只描述新数据层（`src/services`、`src/store/errand.ts`、`src/mock`），旧页面模型（`src/types`、旧 `src/store/index.ts`）保持不变以供兼容。

---

## 0. 结论速览

| 维度 | 实现位置 | 关键口径 |
| --- | --- | --- |
| 需求类型 | `services/constants.ts`、`services/validation.ts` | 仅 `takeout / purchase / deliver`，历史 `express` 迁移为 `deliver` |
| 状态机 | `services/state-machine.ts` | 30 条显式合法转移（含 DISPUTED 与 R-12 自动取消），非法转移统一拒绝并给字段级文案 |
| 取消判责 | `services/cancellation.ts` | 附录 A 规则 1→10 顺序短路，输出唯一责任方 |
| 双身份信用 | `services/credit.ts` | 两套分、两套流水、双日上限、幂等、0–100 钳制 |
| 信用门槛 | `services/validation.ts` | 档位枚举 0/80/85/90/95，默认 80，发布与接单两侧校验 |
| 列表分区 | `services/selectors.ts` | 单一状态归属函数，发单方/跑腿员共用 |
| 申诉闭环 | `services/arbitration.ts` | 24h 内 1 次，申诉中 → 成立冲正 / 驳回维持 |
| 到期无人接单（R-12） | `services/orders.ts`、`services/selectors.ts` | `OPEN` 且 `now >= promisedDeliverAt` → `CANCELLED` + `no_runner_timeout`，双方 0 分、托管退回、幂等 |
| 大厅过滤（R-13） | `services/selectors.ts`、`services/orders.ts` | `hallOrders / runnerTaskOrders` 硬过滤本人单，`SELF_CONTRACT` 双保险 |
| mock | `src/mock/**` | 覆盖全部阶段与判责结果，含 R-12 过期种子单 `CE2612179015`，信用分可对账 |
| store | `src/store/errand.ts` | 独立 storage key，旧导出零改动 |

---

## 1. 需求类型（R-01）

| 枚举 | 展示名 | 必填差异 |
| --- | --- | --- |
| `takeout` | 代取外卖 | 建议填写取餐点 / 取餐单号（不阻断，仅提示） |
| `purchase` | 代买商品 | **必填**商品清单 + 预估价（>0 且 ≤999 元） |
| `deliver` | 代送物品 | **必填**物品描述；固定提示「请勿代送违禁品，贵重物品需自行保价」 |

「代取快递」不再作为类型，任何新数据层输出都不含该值。

历史数据迁移映射（`services/migration.ts`）：

| 旧类型 | 新类型 | 说明 |
| --- | --- | --- |
| `express` | `deliver` | 快递代取收敛为代送物品，迁移后类型字符串不再出现 |
| `print` | `deliver` | 打印件代送 |
| `procedure` | `deliver` | 手续材料代送 |
| `medicine` | `purchase` | 代买药品属于代买商品 |
| `queue` | `takeout` | 食堂排队打饭属于代取外卖 |
| `takeout / purchase / deliver` | 原样 | 幂等 |

旧状态映射：`PENDING→OPEN`、`DELIVERED→CONFIRMING`、`COMPLETED→DONE`、`ABNORMAL→DISPUTED`（挂 `anomaly.pending=true`、`fromStage=CONFIRMING` 待复核）。

### 1.1 地址红线（QA 回归：楼下 / 房号不能绕过）

`validateOrderDraft` 用 `hasRoomNumber(address)` 识别具体房号：

- 先剔除「1—2 位数字 + 号楼 / 栋」这类楼栋号（且该数字不能是更长数字的一部分），剩余出现 3—4 位数字即判定为房号；另识别「4 层 402」「A402」写法。
- **女生宿舍单**：地址命中女生宿舍关键词，且（有房号 **或** 未写楼下交接）→ 拦截，文案「红线：跑腿员不得进入女生宿舍，请只写到「楼下交接点」，不要填写楼栋房号」。
- **外卖单**（`takeout`，或标题/说明含外卖类关键词）：地址含宿舍 / 寝室 / 公寓 / 楼栋，且（有房号 **或** 未写楼下交接）→ 拦截；有房号时文案「红线：外卖不进宿舍楼，请删除房号，只写到楼栋楼下或自提点」。
- 判定顺序：**房号优先**，写「楼下」但保留房号同样拦截；「竹园 3 号楼 · 楼下交接点」这类无房号地址放行。

---

## 2. 状态机（显式转移表）

### 2.1 阶段

`OPEN 待接单 → ACCEPTED 已接单 → PICKED 已取件 → DELIVERING 配送中 → DELIVERED 已送达 → CONFIRMING 待确认 → DONE 已完成`
异常进入 `DISPUTED 争议中`（等待仲裁），终态：`DONE`、`CANCELLED`。

- **`DELIVERED` ≠ 完成**：跑腿员点「送达」只进入 `DELIVERED`，系统立即自动进入 `CONFIRMING`，必须发单方确认（或 24h 自动确认）才 `DONE`。
- **异常不是「原地标记」而是显式阶段**：`raise_anomaly` 把订单从 `ACCEPTED / PICKED / DELIVERING / DELIVERED / CONFIRMING` 推进到 `DISPUTED`，记录 `anomaly.fromStage`；只有 `resolveAnomaly` 能裁决为取消、恢复履约或挂起复核。
- `DISPUTED` 属于「进行中」分区并排在最前，**永远不会被 24h 自动确认**。

### 2.2 全部合法转移

| # | 从 | 动作 | 到 | 允许身份 | 说明 |
| --- | --- | --- | --- | --- | --- |
| 1 | OPEN | `runner_accept` | ACCEPTED | 跑腿员 | 原子接单，仅一人成功 |
| 2 | OPEN | `poster_cancel` | CANCELLED | 发单方 | 双方 0 分，仅计数 |
| 3 | ACCEPTED | `runner_pick` | PICKED | 跑腿员 | 取件留证 |
| 4 | ACCEPTED | `poster_cancel` | CANCELLED | 发单方 | 发单方 −2 |
| 5 | ACCEPTED | `runner_cancel` | **OPEN** | 跑腿员 | 跑腿员 −3，订单回到待接单 |
| 6 | ACCEPTED | `raise_anomaly` | **DISPUTED** | 双方 | 爽约 / 失联进入争议中 |
| 7 | ACCEPTED | `arbitration_cancel` | CANCELLED | 系统 | 异常仲裁后取消 |
| 8 | PICKED | `runner_start_delivery` | DELIVERING | 跑腿员 | — |
| 9 | PICKED | `poster_cancel` | CANCELLED | 发单方 | 发单方 −3，需说明 |
| 10 | PICKED | `runner_cancel` | CANCELLED | 跑腿员 | 跑腿员 −5，必须图片 |
| 11 | PICKED | `raise_anomaly` | **DISPUTED** | 双方 | 损坏 / 丢失进入争议中 |
| 12 | PICKED | `arbitration_cancel` | CANCELLED | 系统 | — |
| 13 | DELIVERING | `runner_delivered` | DELIVERED | 跑腿员 | 必须送达照片 |
| 14 | DELIVERING | `raise_anomaly` | **DISPUTED** | 双方 | 配送中唯一出口 |
| 15 | DELIVERING | `arbitration_cancel` | CANCELLED | 系统 | — |
| 16 | DELIVERED | `system_pending_confirm` | CONFIRMING | 系统 | 自动，开始 24h 倒计时 |
| 17 | DELIVERED | `raise_anomaly` | **DISPUTED** | 发单方 | 未收到 / 有问题 |
| 18 | CONFIRMING | `poster_confirm` | DONE | 发单方 | 唯一完成入口（人工） |
| 19 | CONFIRMING | `system_auto_confirm` | DONE | 系统 | 送达满 24h，争议单跳过 |
| 20 | CONFIRMING | `raise_anomaly` | **DISPUTED** | 发单方 | 未收到进入争议中，停止自动确认 |
| 21 | CONFIRMING | `arbitration_cancel` | CANCELLED | 系统 | 未收到申诉成立 |
| 22 | CONFIRMING | `arbitration_close` | CONFIRMING | 系统 | 证据不足维持待确认 |
| 23 | DISPUTED | `arbitration_cancel` | CANCELLED | 系统 | 责任方成立，取消 + 扣分 / 赔付 |
| 24 | DISPUTED | `arbitration_close` | DISPUTED | 系统 | 证据不足，挂起复核（不自动确认） |
| 25 | DISPUTED | `arbitration_resume_accepted` | ACCEPTED | 系统 | 判非跑腿员责任，恢复履约 |
| 26 | DISPUTED | `arbitration_resume_picked` | PICKED | 系统 | 同上（已取件） |
| 27 | DISPUTED | `arbitration_resume_delivering` | DELIVERING | 系统 | 同上（配送中） |
| 28 | DISPUTED | `arbitration_resume_confirming` | CONFIRMING | 系统 | 同上（待确认） |
| 29 | DISPUTED | `dispute_escalate` | DISPUTED | 系统 | 超 48h 未裁决 → `escalated` 升级 |
| 30 | OPEN | `system_auto_cancel` | CANCELLED | 系统 | **R-12**：承诺送达时间已过仍无人接单，双方 0 分、托管退回 |

### 2.3 非法转移拒绝行为与文案

统一由 `rejectTransition(from, action, actor)` 返回 `RuleResult`，`ok=false`，文案模板：

| 场景 | 错误码 | 文案 |
| --- | --- | --- |
| 终态再操作 | `TERMINAL_STATE` | 订单已是「已完成 / 已取消」终态，不可再操作 |
| 阶段不匹配 | `ILLEGAL_TRANSITION` | 操作「确认收货」要求订单处于「已送达」或「待确认」，当前为「待接单」，已拒绝 |
| 身份不匹配 | `NOT_YOUR_ACTION` | 「确认收货」只能由发单方执行，已拒绝 |

典型拒绝结果（与单元测试一一对应）：

- `OPEN` 直接 `poster_confirm` → `ILLEGAL_TRANSITION`
- 跑腿员执行 `poster_confirm` → `NOT_YOUR_ACTION`
- `ACCEPTED` 直接 `runner_delivered` → `ILLEGAL_TRANSITION`
- `DELIVERING` / `CONFIRMING` 发起取消 → `CANCEL_NOT_ALLOWED`（「配送中不可单方取消，请报异常」/「已送达，请确认收货或发起申诉」）
- `DONE` 再取消 → `TERMINAL_STATE`
- 重复确认收货 → `CONFIRM_NOT_ALLOWED`「订单已完成，无需重复确认」

### 2.4 24 小时自动确认

- 倒计时截止 = `deliveredAt + 24h`；判定 `now >= deadline` 才触发（差 1 分钟不触发）。
- **跳过条件（QA 修复）**：`DISPUTED` 阶段的订单一律不自动确认；`anomaly.pending`、存在 `PENDING` 申诉、评价挂起中的订单同样跳过，也不结算 `order_done` / `on_time_bonus`。
- **争议单行为**：保持 `DISPUTED` 待处理；超过 `DISPUTE_ESCALATE_HOURS = 48h` 未裁决时，`escalateDisputes` 打 `anomaly.escalated = true` 升级人工，仍不自动确认、不结算。
- 自动确认后 `autoConfirmed = true`，**不发**发单方「主动确认 +1」，跑腿员照常结算完成分。

---

## 3. 取消与责任判定（附录 A）

### 3.1 可取消矩阵

| 阶段 | 发单方 | 跑腿员 | 订单去向 |
| --- | --- | --- | --- |
| OPEN | 可（0 分，仅计数） | 不可（无跑腿员） | CANCELLED |
| ACCEPTED | 可（−2） | 可（−3） | 发单方取消 → CANCELLED；跑腿员取消 → **OPEN** |
| PICKED | 可（−3，需说明） | 可（−5，需图片） | CANCELLED |
| DELIVERING | 不可单方取消，只可报异常 | 同左 | 仲裁后 CANCELLED |
| DELIVERED / CONFIRMING | 不可，只能确认收货或申诉 | 不可 | — |
| DONE / CANCELLED | 不可 | 不可 | — |

### 3.2 证据要求（A.4）

| 阶段 | 图片 | 文字 | 提示文案 |
| --- | --- | --- | --- |
| OPEN | 0 | 0 | 待接单阶段无需举证 |
| ACCEPTED | 0 | 0 | 选择取消原因即可 |
| PICKED | ≥1 | ≥10 字 | 取件后取消需上传物品状态照片，并填写至少 10 字说明 |
| DELIVERING | ≥1 | ≥15 字 | 配送中不可单方取消，报异常需上传照片并填写至少 15 字说明 |
| DELIVERED / CONFIRMING | ≥1 或 ≥15 字 | 二选一 | 未收到申诉需上传照片或填写至少 15 字说明 |

证据不足返回 `EVIDENCE_REQUIRED`，`message` 即上表「提示文案」，前端把「确认取消」按钮置灰即可。

### 3.3 判定算法（顺序短路，输出唯一责任方）

| 规则 | 条件 | 责任方 | 扣分 | 订单去向 |
| --- | --- | --- | --- | --- |
| A.2-1 | OPEN + 发单方 | NONE | 0 / 0（`cancel_before_accept` 计数） | CANCELLED |
| A.2-2 | `runner_timeout` 且 `now > promised + 15min` 或响应间隔 ≥10min | RUNNER | −3 | CANCELLED |
| A.2-3 | `poster_info_wrong` / `cannot_contact` 且跑腿员发起、证据成立 | POSTER | −2 | CANCELLED |
| A.2-4 | `item_issue` 且阶段 ≥ PICKED | 有图 → RUNNER；无图 → PENDING_REVIEW | −3 / 0 | CANCELLED / 不变 |
| A.2-5 | ACCEPTED | 发起方 | 发单方 −2 / 跑腿员 −3 | CANCELLED / OPEN |
| A.2-6 | PICKED | 发起方 | 发单方 −3 / 跑腿员 −5 | CANCELLED |
| A.2-7 | DELIVERING 异常流 | 先进 `DISPUTED`，再按 2/3 裁决；否则 NONE | 0 / 0 | 裁决为 CANCELLED 或恢复履约 |
| A.2-8 | 未收到申诉成立（仲裁） | RUNNER | −10 | CANCELLED（全额退还悬赏） |
| A.2-9 | 7 日内第 3 次起 ACCEPTED 阶段发单方取消 | 叠加 | 额外 −2 | — |
| A.2-10 | 兜底 | NEEDS_REVIEW | 0 / 0 | CANCELLED |

补充口径：

- **只扣责任方**；非责任方写一条 `delta=0` 流水（`no_fault_cancel`），防止「互刷取消」。
- `PENDING_REVIEW` / `NEEDS_REVIEW` 期间 **不写任何扣分流**，订单阶段不变并挂 `anomaly.pending=true`。
- 同一订单 `(order_id, role, event)` 唯一，重复结算幂等。

### 3.4 仲裁输出（固定三段）

`ArbitrationVerdict`：

1. `liability`：`责任归属：跑腿员（RUNNER）`
2. `basis[]`：命中规则（如「规则 A.2-5：已接单阶段发单方取消」）+ 用户证据（图片/字数）+ 系统证据（创建时间、承诺送达、状态流转条数）
3. `disposition`：`compensation` 赔付金额、`posterDelta` / `runnerDelta` 扣分、`warnings[]` 警告、`orderOutcome` 订单去向、`events[]` 落账事件

`verdictToText(verdict)` 直接输出三段式文本，便于渲染。

### 3.5 申诉最小闭环（R-11）

- 入口条件：订单 `CANCELLED`、`CONFIRMING` 且有未决异常、**或 `DONE` 且完成未满 24h**（QA 回归：已完成订单仍需可申诉）；同一订单同一身份仅 1 次。
- 提交内容：原因 code + 文字 ≥15 字 + 图片 1–3 张。
- 状态机：`PENDING → UPHELD（冲正）/ REJECTED（维持）`。
- 提交后扣分立即生效，流水 `status = pending_appeal`；成立后写 `appeal_reversal` 冲正流水（`delta = +原值`），原流水保留并标 `reversed`；驳回则恢复 `effective`。
- **可申诉范围（QA 修复）**：只有 `appliedDelta < 0` 的扣分流水（取消扣分、差评扣分、判责处罚）可申诉；`confirm_on_time`、`order_done`、`review_good` 等正向加分**不可申诉**。
  - `openAppeal` 只收集该身份在当单的负向流水；没有负向流水的订单返回 `APPEAL_NOT_ALLOWED`「该订单没有可申诉的扣分记录（正向加分不可申诉）」。
  - `resolveAppeal` 只冲正负向流水；`reverseLedger` 对正向流水直接返回 `APPEAL_NOT_ALLOWED`，双重兜底。
- 疑似恶意评价的申诉见 §4.6（`kind = 'rating'`）。

### 3.6 争议裁决路径（DISPUTED）

`resolveAnomaly(state, { orderId, responsible, reason, note, compensation? })`，输入责任方 + 原因，输出固定三段并把订单落位：

| 步骤 | 行为 |
| --- | --- |
| 1. 前置校验 | 订单必须是 `DISPUTED`，否则 `ILLEGAL_TRANSITION` |
| 2. 冲正 | 非责任方的暂扣（同单 `appliedDelta < 0`）通过 `reverseLedger` 原路退回，写入 `disposition.reversals` |
| 3. 判责扣分 | 责任方按原因落账：超时 → `runner_timeout_fault` −3；损坏 → `damage_confirmed` −3；送错 / 未收到 / 丢失 → `not_delivered_confirmed` −10；发单方责任 → `poster_info_fault` −2 |
| 4. 落位 | 责任方成立 → `arbitration_cancel` → `CANCELLED`（送错 / 未收到全额退还悬赏）；非责任方 → 按 `anomaly.fromStage` 恢复 `ACCEPTED / PICKED / DELIVERING / CONFIRMING` 继续履约；证据不足 → `arbitration_close` 留在 `DISPUTED` 待复核 |
| 5. 超时升级 | `escalateDisputes(state, now)`：`DISPUTED` 超 48h 未裁决 → 打 `escalated` 标记，仍不自动确认 |

### 3.7 到期无人接单自动取消（R-12）

`autoCancelExpiredOrders(state, now)`（store 暴露 `errandActions.autoCancelExpiredOrders(now?)`）：

| 项 | 规则 |
| --- | --- |
| 触发条件 | `stage === 'OPEN'` 且 `now >= promisedDeliverAt`（**含正好到点**；差 1 分钟不触发）；只看承诺送达时间，不看发布时间 |
| 不触发 | `ACCEPTED / PICKED / DELIVERING / DELIVERED / CONFIRMING / DISPUTED / DONE / CANCELLED` 一律不自动取消；已接单后超时走 R-07 判责 |
| 状态与原因 | 走唯一新转移 `OPEN --system_auto_cancel--> CANCELLED`；`order.cancelReason = 'no_runner_timeout'`，并生成 `CancellationRecord`（`initiator = 'system'`、`stageAtCancel = 'OPEN'`） |
| 幂等 | 落位 `CANCELLED` 后不再命中；重复调用返回 `cancelled: []`，不新增流水 / 取消记录，`escrow.refundedAt` 保持首次值 |
| 信用 | 双方各写一条 `delta = 0 / appliedDelta = 0` 的 `auto_cancel_no_runner` 流水（仅审计，不参与分值求和）；`credit_poster` / `credit_runner` 均不变 |
| 取消率 | `stageAtCancel = 'OPEN'`，不属于 A.2-9 的「ACCEPTED 阶段发单方取消」，**不计取消次数与取消率** |
| 托管 | `order.escrow: held → refunded`（`amount`、`heldAt`、`refundedAt`）；演示版只演示状态流转，无真实支付通道 |
| 展示 | `cancelText(order)` → 「超时无人接单，已自动取消」；`AUTO_CANCEL_TEXT.detail` → 「已取消 · 超时无人接单」；`escrowText(order)` → 「悬赏 ¥X 已退回」；`timingText` 对 `CANCELLED` 返回空串，不再叠加「已超时」 |
| 边界 | `promisedDeliverAt` 非有限值（脏数据）时跳过自动结算，留给人工处理，不误杀订单 |

**与「已超时」「人工取消」的三方区分（前后端同一口径）**

| 概念 | 载体 | 展示 | 终态 |
| --- | --- | --- | --- |
| 已超时 | 时效标记 `isOverdue`，不是状态 | 黄色「已超时 X 分钟」，订单仍可流转 | 否 |
| 已取消（超时无人接单） | `CANCELLED` + `cancelReason=no_runner_timeout` | 「已取消 · 超时无人接单」+「悬赏 ¥X 已退回」 | 是 |
| 已取消（人工） | `CANCELLED` + 具体原因码 | 「已取消 · 计划有变」等 | 是 |

**触发时机（双保险）**：进「我的订单 / 抢单大厅 / 我的任务 / 订单详情」时调用一次 lazy 结算；同会话每 30 秒调用一次（`AUTO_CANCEL_CHECK_INTERVAL_MS = 30000`）。两者都幂等，重复触发只结算一次。

**Mock 种子**：`CE2612179015`（`ord_open_expired`，发单方 u1，`promisedDeliverAt = now - 8 分钟`），单账号进入订单页即触发自动取消，可直接演示「已取消 · 超时无人接单 + 悬赏已退回 + 发单方/跑腿员各一条 0 分流水」。

---

## 4. 双身份信用分（附录 B）

### 4.1 数据与计算

- 两个独立字段：`credit_poster`、`credit_runner`，初始分 **90**，范围 0–100，越界截断不报错。
- 流水：`credit_ledger(userId, role, orderId, event, delta, appliedDelta, status, idempotencyKey, …)`。
- `credit_poster = clamp(90 + Σ poster 流水)`，`credit_runner = clamp(90 + Σ runner 流水)`，互不引用。
- 对账：`reconcileCredit(book, userId)` 断言「初始分 + Σ appliedDelta = 当前分」。

### 4.2 跑腿员事件表

| 事件 | 条件 | 变动 |
| --- | --- | --- |
| `order_done` | 确认收货 / 24h 自动确认（争议中跳过） | +2 |
| `review_good` | 被评 4–5 星 | +2（演示调参；附录 B 原为 +1，待 PM 确认） |
| `on_time_bonus` | `deliveredAt ≤ promisedDeliverAt` | +1 |
| `late_done` | 超时但最终完成 | −1 |
| `review_bad` | 被评 1–2 星 | −2 |
| `cancel_after_accept` | ACCEPTED 阶段跑腿员取消 | −3 |
| `cancel_after_pickup` | PICKED 阶段跑腿员取消 | −5 |
| `not_delivered_confirmed` | 未收到 / 丢失判责成立 | −10 |
| `runner_timeout_fault` | 判责：超时或失联（A.2-2 / A.2-7） | −3 |
| `damage_confirmed` | 判责：损坏且证据成立（A.2-4） | −3 |
| `no_fault_cancel` | 无责取消 | 0 |
| `review_given` | 主动评价发单方 | 0 |
| `review_held` | 疑似恶意评价挂起（待申诉） | 0 |
| `auto_cancel_no_runner` | R-12 超时无人接单自动取消（仅审计，不计日上限） | 0 |

### 4.3 发单方事件表

| 事件 | 条件 | 变动 |
| --- | --- | --- |
| `order_done_poster` | 被跑腿员评 4–5 星 | +2 |
| `confirm_on_time` | 送达后 24h 内主动确认 | +1 |
| `cancel_before_accept` | OPEN 阶段取消 | 0（仅计数） |
| `cancel_after_accept` | ACCEPTED 阶段取消 | −2 |
| `cancel_after_pickup` | PICKED 阶段取消 | −3 |
| `poster_info_fault` | 判责：信息有误 / 失联 | −2 |
| `false_address_hit` | 虚假地址 / 恶意不收货 | −8 |
| `review_bad_poster` | 被跑腿员评 1–2 星（附录 B.3 v1.2） | −2 |
| `no_fault_cancel` | 无责取消 | 0 |
| `review_given` | 主动评价跑腿员 | 0 |
| `auto_cancel_no_runner` | R-12 超时无人接单自动取消（仅审计，不计日上限） | 0 |

系统事件：`appeal_reversal`（申诉冲正，值取原流水相反数）、`legacy_carryover`（迁移补记）。

### 4.4 四条硬规则

1. **评价方恒 0**：`review_given` 无论传入什么 delta 都写 0。
2. **只扣责任方**：负向事件的 `role` 由判责结果决定，未判定不扣分。
3. **幂等**：`(orderId, role, event)` 唯一，重复请求返回首次结果（`IDEMPOTENT_REPLAY`）。
4. **上限与钳制**：日累计加分跑腿员 +6 / 发单方 +4，超出部分只记流水不生效；最终分 `clamp(0, 100)`。

### 4.5 日上限与钳制细节

- 只对**正向**变动限流；扣分不设日上限。
- 触顶时流水 `delta` 记录请求值、`appliedDelta=0`、`capped=true`，前端提示「今日加分已达上限」。
- 钳制时 `appliedDelta` 记录实际生效值，`clamped=true`，保证对账成立。
- 演示种子：mock 的历史完成单全部落在「今天之前」，当日额度 0 占用，保证现场完成一单（+3）与 5 星好评（+2）不会被上限吞掉。

### 4.6 疑似恶意评价挂起（R-10 防刷）

- 判定 `isSuspiciousRating(stars, tags, comment)`：**≤2 星 + 无标签 + 说明不足 8 字**。
- 命中后**不写扣分流水**，改记 `review_held`（0 分，待申诉），订单挂 `ratingHold { status: 'HELD' }`，返回 `ratingHeld=true` 与文案「疑似恶意评价已挂起不计分，被评方可在 24 小时内申诉」。
- 申诉入口：被评方（`ratingHold.targetRole`）在挂起后 24h 内可申诉 1 次，`AppealRecord.kind='rating'`。
- 处置（`resolveAppeal` 或 `resolveRatingHold`）：
  - 申诉成立 / 认定恶意 → `REVOKED`，差评撤销、始终不计分；
  - 申诉驳回 / 确认差评有效 → `CONFIRMED`，补扣 `review_bad`（跑腿员）或 `review_bad_poster`（发单方）−2。
- 恶意差评**不追罚评价方**（附录 B 无对应事件），只记录判定结果。

### 4.7 账号模型（QA 回归：双身份不串号）

- **一个账号同时持有发单方与跑腿员两套分**：`credit.users[userId] = { poster, runner }`，两种身份的订单分别以 `posterId / runnerId` 指向同一 `userId`。
- 页面只允许传入当前登录账号 `userId`，并按当前身份读取 `credits / creditHistory`；不得把其他账号的分并排展示。
- mock 账号：`u1 林同学 / u2 高同学 / u3 陈可 / u4 赵子昂`，默认演示账号 `u1`（发单 94、跑腿 92），不再存在 `p1 / r1` 这类单身份账号。

---

## 5. 信用门槛（R-09）

- 档位枚举：`0（不限）/ 80 / 85 / 90 / 95`，默认 **80**，不允许自由输入。
- 校验两侧：
  - 发布侧 `validateOrderDraft` 校验档位，非法返回 `CREDIT_REQUIREMENT_INVALID`；
  - 接单侧 `checkRunnerCredit(order, credit_runner)` 只读跑腿员分，不足返回 `CREDIT_TOO_LOW`，文案「信用分不足，暂不可接该订单（要求 ≥ 95，当前 92，差 3 分）」。
- 大厅置灰卡片文案：`creditRequirementCardText` =「该订单要求信用分 ≥ 95，当前 92，暂不可接」；弹窗补充 `hint`「如何提升：按时送达、确认收货后获得好评」。
- 锁定：仅 `OPEN` 可修改，已接单返回 `CREDIT_REQUIREMENT_LOCKED`。

---

## 6. 防重复接单（原子 / 幂等 / 已接单提示）

- 入参 `expectedRevision` 模拟乐观锁：与订单当前 `revision` 不一致返回 `STALE_STATE`，并发只有一个请求成功。
- 相同 `idempotencyKey` + 相同跑腿员重复提交 → `IDEMPOTENT_REPLAY`，返回首次结果，订单版本不变。
- 已被他人接单 → `ORDER_TAKEN`，文案「手慢了，该订单已被许一鸣接走」。
- 其他拦截：`SELF_CONTRACT`（自接自单）、`CREDIT_FROZEN`、`NIGHT_CUTOFF`、`DEADLINE_EXPIRED`、`ORDER_NOT_OPEN`。

---

## 7. 列表分区（R-02 / R-03）

- 唯一归属函数 `sectionOfStage(stage)`：
  - 进行中 = `OPEN / ACCEPTED / PICKED / DELIVERING / DELIVERED / CONFIRMING / DISPUTED`
  - 已完成 = `DONE / CANCELLED`
- `buildOrderSections(orders, { view, now, expanded })` 返回两个分区、页头计数（进行中 / 已完成 / 完成单 / 已取消 / 待评价 / 超时 / 收入）、折叠状态与占位标记。
- 排序：
  - 发单方：`CONFIRMING/DELIVERED > DELIVERING > PICKED > ACCEPTED > OPEN`，同级按承诺送达时间升序；
  - 跑腿员：超时单置顶（同组按承诺时间倒序），其余按承诺送达时间升序；
  - 已完成：完成/取消时间倒序。

### 7.1 超时 / 迟到展示口径（QA 第四轮）

| 阶段 | 判定基准 | 超时条件 | 文案 |
| --- | --- | --- | --- |
| OPEN / ACCEPTED / PICKED / DELIVERING（未送达） | 当前时间 vs `promisedDeliverAt` | `now > promisedDeliverAt` | `已超时 X 分钟` / `剩余 X 分钟` |
| DELIVERED / CONFIRMING / DONE（已送达及之后） | `deliveredAt` vs `promisedDeliverAt` | `deliveredAt > promisedDeliverAt` | `实际送达晚 X 分钟` / `按时送达` |
| DISPUTED（争议中） | 不判超时 | 恒为 `false` | `争议中，等待平台裁决` |
| CANCELLED | 不判超时 | `false` | 空串（不渲染） |

- `deliveredAt` 缺失时 `lateMinutesOf` 返回 `undefined`，**不得输出「晚 X 分钟」**，`timingText` 返回空串。
- `order.lateMinutes` 只是下单时的冗余快照，展示与排序一律以 `selectors` 的 `timingText / lateMinutesOf / isOverdue` 为准。
- 已送达单不再因为「当前时间晚于承诺时间」被判超时（修复 CE2612179006 按时却显示超时）；未送达单不输出迟到结论（修复 CE2612179005）。
- 已完成 >3 单默认折叠（`visibleCompleted` 只给 3 条）；为空时 `showCompletedPlaceholder=true`，标题不隐藏。
- 「已完成」计数不含已取消（`counts.done` 与 `counts.cancelled` 分开）。

### 7.2 抢单大厅不显示本人发布的订单（R-13）

| 项 | 规则 |
| --- | --- |
| 过滤口径 | `hallOrders(orders, viewerId, now)` 与 `runnerTaskOrders(orders, runnerId)` 一律排除 `order.posterId === 当前用户` 的订单 |
| 不置灰 | 本人单**不返回**，不做「自己的单」置灰卡片、不占排序位、不计入大厅空态以外的任何计数 |
| 大厅附加条件 | 仅 `OPEN` 且 `now <= promisedDeliverAt`（已超时单交给 R-12 结算，不再出现在大厅） |
| 计数一致 | 页头计数直接用 `hallOrders(...).length`（store 的 `errandHelpers.hall` / `hallCount` 同源），任务列表计数来自 `runnerTaskOrders` 的 `buildOrderSections`，列表与计数天然一致 |
| 双保险 | 接单接口仍校验 `posterId === runnerId` → 返回 `SELF_CONTRACT`，订单状态与信用分不变 |
| 发单方视角 | 不受影响：本人订单完整出现在「我的订单」两个分区，可取消、可查看进度 |
| 空态文案 | 「附近暂时没有可接的订单」，不得出现「已隐藏你的订单」这类解释内部规则的文案 |

---

## 8. 定位与预计送达时间（P1）

- 只留字段与 mock，不接地图 SDK：`pickup/dropoff` 支持 `lat/lng`；`promisedDeliverAt` 由档位计算；`distanceKm` 为 mock（经纬度存在时按球面距离估算）。
- 超时判定：`isOverdue(order, now)`，`lateMinutesOf(order)` 在送达后由 `deliveredAt - promisedDeliverAt` 计算；`order.lateMinutes` 仅作冗余快照，不作为唯一依据。
- 时限档位：`30m / 45m / 1h / today18`，解析函数 `computePromisedDeliverAt`。

---

## 9. 前端接口清单

> 通用返回：`RuleResult<T> = { ok: true; code: 'OK' | 'IDEMPOTENT_REPLAY'; message: string; data: T } | { ok: false; code: RuleErrorCode; message: string; details?: object }`。
> 所有函数都不会修改入参 `state`（内部克隆），返回值里的 `data.state` 才是新状态。

### 9.1 订单操作（`src/services/orders.ts`）

| 函数 | 入参 | 返回 data | 主要错误码 |
| --- | --- | --- | --- |
| `publishOrder(state, input, now)` | `PublishOrderInput` | `{ state, order }` | `TYPE_INVALID` `BOUNTY_OUT_OF_RANGE` `DEADLINE_OUT_OF_RANGE` `NIGHT_CUTOFF` `CREDIT_REQUIREMENT_INVALID` `FIELD_REQUIRED` |
| `acceptOrder(state, input)` | `{ orderId, runnerId, runnerName?, now, idempotencyKey?, expectedRevision?, runnerFrozen? }` | `{ state, order, replayed }` | `ORDER_NOT_FOUND` `ORDER_TAKEN` `ORDER_NOT_OPEN` `STALE_STATE` `CREDIT_TOO_LOW` `CREDIT_FROZEN` `NIGHT_CUTOFF` `DEADLINE_EXPIRED` `SELF_CONTRACT` |
| `pickOrder(state, { orderId, runnerId, now, evidence? })` | — | `{ state, order }` | `NOT_PARTICIPANT` `ILLEGAL_TRANSITION` |
| `startDelivery(state, { orderId, runnerId, now })` | — | `{ state, order }` | 同上 |
| `markDelivered(state, { orderId, runnerId, now, evidence? })` | 送达照片必填 | `{ state, order }` | `EVIDENCE_REQUIRED` `ILLEGAL_TRANSITION` |
| `confirmOrder(state, { orderId, posterId, now })` | — | `{ state, order, ledgerIds }` | `NOT_PARTICIPANT` `CONFIRM_NOT_ALLOWED` `ANOMALY_PENDING` |
| `autoConfirmDue(state, now)` | — | `{ state, confirmed[], ledgerIds[] }` | 无（幂等；跳过争议中 / 申诉中 / 评价挂起订单） |
| `autoCancelExpiredOrders(state, now)` | **R-12**：OPEN 到期无人接单自动取消，进页面 / 30s 轮询调用 | `{ state, cancelled[], ledgerIds[], records[] }` | 无（幂等；重复调用 `cancelled=[]`） |
| `cancelOrder(state, input)` | `CancelOrderInput` | `{ state, order, decision, record }` | `CANCEL_NOT_ALLOWED` `CANCEL_REASON_INVALID` `EVIDENCE_REQUIRED` `TERMINAL_STATE` |
| `rateOrder(state, { orderId, by, stars, tags?, comment?, now })` | — | `{ state, order, targetDelta, selfDelta, ratingHeld }` | `RATING_NOT_ALLOWED` `ALREADY_RATED` `NOT_PARTICIPANT` |
| `resolveRatingHold(state, { orderId, malicious, note, now })` | 平台复核疑似评价 | `{ state, order, ledgerIds }` | `ORDER_NOT_FOUND` `APPEAL_NOT_PENDING` |
| `raiseAnomaly(state, { orderId, by, kind, claim, evidence?, now })` | — | `{ state, order }` | `EVIDENCE_REQUIRED` `ANOMALY_PENDING` `CANCEL_NOT_ALLOWED` |
| `resolveAnomaly(state, { orderId, responsible, reason, note, now, compensation? })` | 争议单裁决入口，仅 `DISPUTED` 可用 | `{ state, order, verdict, record?, reversals[] }` | `ORDER_NOT_FOUND` `ILLEGAL_TRANSITION` `APPEAL_NOT_ALLOWED` |
| `escalateDisputes(state, now)` | 争议超时升级（48h） | `{ state, escalated[] }` | 无 |
| `setCreditRequirement(state, { orderId, posterId, value, now })` | — | `{ state, order }` | `CREDIT_REQUIREMENT_LOCKED` `CREDIT_REQUIREMENT_INVALID` `NOT_PARTICIPANT` |

### 9.2 校验（`src/services/validation.ts`）

| 函数 | 返回 |
| --- | --- |
| `validateOrderDraft(input, now)` | `{ ok, errors: [{ field, code, message }], flags: string[], normalized: { type, promisedDeliverAt, creditRequirement } }` |
| `hasRoomNumber(address)` | 是否写了具体房号（宿舍红线判定） |
| `isSuspiciousRating(stars, tags, comment)` | 疑似恶意评价判定 |
| `validateCreditRequirement(value?)` | `RuleResult<number>`，缺省 80 |
| `computePromisedDeliverAt(input, now)` | `RuleResult<number>` 时间戳 |
| `checkRunnerCredit(order, score)` | `{ ok, code?, message, requirement, current, shortfall, hint? }` |
| `creditRequirementCardText(order, score)` | 置灰卡片文案字符串 |
| `creditRequirementLabel(requirement)` | 「不限」/「跑腿员信用 ≥ 95」 |

### 9.3 信用（`src/services/credit.ts`）

| 函数 | 说明 |
| --- | --- |
| `getScore(book, userId, role)` | `role: 'poster' \| 'runner'`，互不影响 |
| `creditHistory(book, userId, role)` | 流水视图 `{ orderNo, eventLabel, delta, appliedDelta, statusLabel, createdAt }` |
| `grantCredit(book, input)` | 写流水并结算，返回 `{ entry, scoreBefore, scoreAfter, applied, capped, clamped }` |
| `reverseLedger(book, { ledgerId, now, reason })` | 申诉冲正 |
| `markPendingAppeal` / `markAppealRejected` | 申诉中的流水状态流转 |
| `reconcileCredit(book, userId)` | 对账断言结果 |
| `dailyPositiveTotal(book, userId, role, now)` | 当日已生效加分合计 |

### 9.4 取消与仲裁（`src/services/cancellation.ts`、`arbitration.ts`）

| 函数 | 说明 |
| --- | --- |
| `cancelPermission(stage, initiator)` | `{ allowed, message, consequence }`，用于取消按钮置灰与「本次取消 −N」提示 |
| `decideCancellation(input)` | `CancelDecision`（`responsible`、`deltaPoster/deltaRunner`、`events`、`evidenceRequirement`、`ruleRefs`、`verdict`） |
| `checkCancelEvidence(stage, evidence, text)` | `{ ok, message?, requirement }` |
| `arbitrate(input)` | `{ verdict, events, orderOutcome }` 三段式仲裁 |
| `verdictToText(verdict)` | 三段式文本 |
| `checkAppealEligibility(state, orderId, role, now, userId?)` | `{ ok, message, deadlineAt, remainingMinutes }`，支持已完成 24h 内与疑似评价挂起申诉 |
| `ratingHoldDeadlineOf(order)` | 疑似评价申诉截止时间 |
| `openAppeal(state, input)` | `RuleResult<{ appeal, ledgerIds, state }>` |
| `resolveAppeal(state, { appealId, upheld, resolution, now })` | `RuleResult<{ appeal, reversed, scoreAfter, state }>` |
| `APPEAL_STATUS_LABEL` | 申诉中 / 已冲正 / 申诉驳回 |

### 9.5 列表与大厅（`src/services/selectors.ts`）

| 函数 | 说明 |
| --- | --- |
| `sectionOfStage(stage)` / `listSectionOf(order)` | `'active' \| 'completed'` |
| `buildOrderSections(orders, { view, now, expanded? })` | 两个分区 + `counts` + `completedCollapsed` + `showCompletedPlaceholder` + `visibleCompleted` |
| `summaryText(counts, view)` | 页头文案，与分区数量一致 |
| `ordersOfPoster` / `ordersOfRunner` / `openOrders` | 身份过滤（`openOrders` 不做本人单过滤，页面请用 `hallOrders`） |
| `hallOrders(orders, viewerId, now)` | **R-13** 大厅：`OPEN` + 未过承诺时间 + 排除本人发布，已超时单不返回 |
| `runnerTaskOrders(orders, runnerId)` | **R-13** 我的任务：本人接的单，排除本人发布的单 |
| `isOwnPost(order, userId)` | 是否为本人发布（双保险判断） |
| `isAutoCancelled(order)` / `cancelText(order)` | R-12 判定与「超时无人接单，已自动取消」文案（人工取消返回「已取消 · 原因」） |
| `escrowText(order)` | 托管文案：`悬赏 ¥X 已退回` / `已结算` / `托管中` |
| `canAcceptCard(order, score, now)` | 大厅卡片是否可接 |
| `timingPhaseOf(stage)` | `'pending' \| 'delivered' \| 'disputed' \| 'closed'` |
| `lateMinutesOf(order)` | 已送达且存在 `deliveredAt` 才返回分钟数，否则 `undefined` |
| `timingText(order, now)` | 卡片时间文案（`已超时 X 分钟` / `实际送达晚 X 分钟` / `按时送达` / 争议中 / 空串） |
| `isOverdue` / `remainingMinutes` / `orderFlags` | 超时、时间文案、待确认、争议与升级标记 |
| `disputedOrders(orders)` | 争议待处理队列（按上报时间升序） |

### 9.6 迁移（`src/services/migration.ts`）

| 函数 | 说明 |
| --- | --- |
| `migrateLegacyState({ orders, runners?, posterId?, senderName? }, now)` | 返回 `{ state, report }`，`report` 含 `typeMapping`、`expressRemoved`、`creditCarryover` |
| `migrateLegacyOrder(legacy, now, posterId)` | 单条迁移 |
| `mapLegacyType` / `mapLegacyStage` | 类型 / 状态映射 |

### 9.7 Store（`src/store/errand.ts`，新增，不影响旧 store）

```ts
import { useErrandState, errandActions, errandHelpers } from '../../store/errand'
```

| 导出 | 说明 |
| --- | --- |
| `useErrandState()` | React hook，订阅新数据层（独立 storage key `campus_errand_rules_v3`） |
| `getErrandState()` / `subscribeErrand(fn)` | 非 hook 用法 |
| `errandActions.publishOrder / acceptOrder / pickOrder / startDelivery / markDelivered / confirmOrder / autoConfirm / autoCancelExpiredOrders / cancelOrder / rateOrder / raiseAnomaly / resolveAnomaly / escalateDisputes / submitAppeal / resolveAppeal / resolveRatingHold / setCreditRequirement` | 包装领域函数并持久化，返回同一个 `RuleResult` |
| `errandActions.importLegacy(legacy, now)` | 导入旧 store 状态并完成类型迁移，返回迁移报告 |
| `errandActions.resetDemo()` / `clearOrders()` | 重置演示数据 / 清空订单保留信用 |
| `errandHelpers.posterSections / runnerSections / hall / hallCount / runnerTasks / credits / creditHistory / account / accounts / disputes / order` | 页面取数便捷函数；`hall(me, now)` 已按 R-13 过滤本人单与已超时单，`hallCount` 与其同源；`account(userId)` 只返回当前账号两套分 |

### 9.8 错误码与提示文案

| 错误码 | 默认文案（带参数时按实际值填充） |
| --- | --- |
| `ORDER_NOT_FOUND` | 订单不存在或已被重置 |
| `NOT_PARTICIPANT` | 你不是该订单的参与方，无法执行此操作 |
| `ILLEGAL_TRANSITION` | 操作「X」要求订单处于「A」或「B」，当前为「C」，已拒绝 |
| `TERMINAL_STATE` | 订单已是「已完成」终态，不可再操作 |
| `NOT_YOUR_ACTION` | 「确认收货」只能由发单方执行，已拒绝 |
| `ORDER_NOT_OPEN` | 订单当前为「配送中」，无法接单 |
| `ORDER_TAKEN` | 手慢了，该订单已被许一鸣接走 |
| `STALE_STATE` | 订单状态已变化，请刷新后重试 |
| `CREDIT_TOO_LOW` | 信用分不足，暂不可接该订单（要求 ≥ 95，当前 92，差 3 分） |
| `CREDIT_FROZEN` | 账号已被平台冻结，无法接单 |
| `NIGHT_CUTOFF` | 22:00 后停止接单，次日 07:00 恢复 |
| `DEADLINE_EXPIRED` | 订单已超过承诺送达时间，无法接单 |
| `SELF_CONTRACT` | 不能接自己发布的订单 |
| `TYPE_INVALID` | 需求类型仅支持「代取外卖 / 代买商品 / 代送物品」 |
| `BOUNTY_OUT_OF_RANGE` | 悬赏金额需在 3—100 元之间 |
| `DEADLINE_OUT_OF_RANGE` | 时限需在 15—1440 分钟之间（与 22:00 截单冲突时按 `NIGHT_CUTOFF` 提示） |
| `FIELD_REQUIRED` | 按字段返回具体文案（如「代送物品请填写物品描述」） |
| `CREDIT_REQUIREMENT_INVALID` | 接单信用要求仅支持 不限 / 80 / 85 / 90 / 95 |
| `CREDIT_REQUIREMENT_LOCKED` | 已接单，无法修改接单信用要求；如需修改请取消后重发 |
| `CANCEL_NOT_ALLOWED` | 配送中不可单方取消，请「报异常」进入仲裁 / 已送达，请确认收货或发起申诉 |
| `CANCEL_REASON_INVALID` | 当前阶段不支持该取消原因：计划有变 |
| `EVIDENCE_REQUIRED` | 取件后取消需上传物品状态照片，并填写至少 10 字说明 |
| `APPEAL_WINDOW_CLOSED` | 已超过 24 小时申诉时限，无法申诉 |
| `APPEAL_ALREADY_SUBMITTED` | 该订单你已申诉过，仅可申诉 1 次 |
| `APPEAL_NOT_ALLOWED` | 该订单没有可申诉的扣分记录（正向加分不可申诉） |
| `APPEAL_NOT_PENDING` | 该申诉已处理，无法重复处理 |
| `ALREADY_RATED` | 你已评价过该订单 |
| `RATING_NOT_ALLOWED` | 订单未完成，暂不可评价 |
| `EVENT_NOT_ALLOWED` | 该身份不允许写入事件「X」 |
| `AUTO_CONFIRM_NOT_DUE` | 未满 24 小时，暂不触发自动确认 |
| `ANOMALY_PENDING` | 该订单已有待处理的争议，请等待平台判定 |
| `CONFIRM_NOT_ALLOWED` | 订单已完成，无需重复确认 |
| `IDEMPOTENT_REPLAY` | 重复请求已按首次结果返回（`ok=true`） |

---

### 9.9 争议裁决前端接入（FE 本轮）

#### 9.9.1 争议列表

```ts
import { errandHelpers } from '../../store/errand'

const state = useErrandState()
const disputes = errandHelpers.disputes(state) // DISPUTED 订单，按上报时间升序
// 每条：order.anomaly = { kind, raisedBy, claim, at, evidence, pending, fromStage, escalated? }
```

卡片展示：`order.no`、`order.anomaly.claim`、`ANOMALY_META[kind].label`、`timingText(order, now)`（争议中固定「争议中，等待平台裁决」）、`escalated` 时加「已升级人工」角标。

#### 9.9.2 裁决：`errandActions.resolveAnomaly(input)`

```ts
const res = errandActions.resolveAnomaly({
  orderId: order.id,          // 必填，必须是 DISPUTED 订单
  responsible: 'RUNNER',      // 必填：POSTER | RUNNER | NONE | PENDING_REVIEW | NEEDS_REVIEW
  reason: 'damaged',          // 必填：not_received | damaged | lost | timeout | no_show | wrong_address | disputed
  note: '取件后保管不当，杯身破裂', // 必填，写进「依据」与冲正备注
  now: Date.now(),            // 建议显式传入，便于演示回放
  compensation: 12            // 可选，缺省：未收到/丢失/送错 = 订单悬赏，其余 0
})
```

| 项 | 说明 |
| --- | --- |
| 入参 | 上表 6 个字段，`orderId / responsible / reason / note` 必填 |
| 成功返回 | `data: { state, order, verdict, record?, reversals[] }` |
| 三段式 | `verdict.liability`（责任归属）、`verdict.basis[]`（依据：规则 + 用户证据 + 系统证据）、`verdict.disposition`（`compensation` 赔付、`posterDelta` / `runnerDelta` 扣分、`warnings[]`、`orderOutcome`、`events[]`、`reversals[]`） |
| 直接渲染 | `verdictToText(res.data.verdict)` 输出「【责任归属】【依据】【处置】」三段文本 |
| 订单落位 | `order.stage` 变为 `CANCELLED`（责任成立）、`CONFIRMING/DELIVERING/...`（非责任方恢复）或仍为 `DISPUTED`（证据不足挂起复核） |
| 失败码 | `ORDER_NOT_FOUND`、`ILLEGAL_TRANSITION`（非争议单，文案「操作「仲裁裁决」要求订单处于「争议中」」）、`APPEAL_NOT_ALLOWED`（无异常记录） |

提示文案（成功 toast 直接使用 `res.message`；也可按责任方定制）：

| `responsible` | 建议 toast |
| --- | --- |
| `RUNNER` | 判定跑腿员责任，已扣分并取消订单 / 已冲正非责任方扣分 |
| `POSTER` | 判定发单方责任，已扣 2 分并取消订单 |
| `NONE` | 双方无责，订单取消，双方 0 分 |
| `PENDING_REVIEW` / `NEEDS_REVIEW` | 证据不足，维持争议中，等待人工复核 |

失败示例：`Taro.showToast({ title: res.message, icon: 'none' })`，例如「操作「仲裁裁决」要求订单处于「争议中」，当前为「待确认」，已拒绝」。

#### 9.9.3 争议升级：`errandActions.escalateDisputes(now?)`

| 项 | 说明 |
| --- | --- |
| 入参 | `now?: number`，缺省 `Date.now()` |
| 触发条件 | `stage === 'DISPUTED'` 且 `anomaly.pending` 且未升级 且 `now - anomaly.at >= 48h` |
| 返回 | `data: { state, escalated: string[] }`（订单 id 列表） |
| 副作用 | `order.anomaly.escalated = true`、`escalatedAt`，追加时间线「争议超时升级人工介入」；**不**自动确认、**不**结算、**不**扣分 |
| 文案 | 成功「已升级 N 单争议」；无待升级「没有需要升级的争议」 |

页面建议：进入仲裁台时调用一次 `errandActions.escalateDisputes()`，并展示 `errandHelpers.disputes(state)` 中 `escalated` 的订单置顶。

### 9.10 R-12 / R-13 前端接入（FE 本轮）

#### 9.10.1 到期无人接单自动取消：`errandActions.autoCancelExpiredOrders(now?)`

| 项 | 说明 |
| --- | --- |
| 入参 | `now?: number`，缺省 `Date.now()`；演示「快进到超时」时显式传入推进后的时间 |
| 返回 | `data: { state, cancelled: string[], ledgerIds: string[], records: CancellationRecord[] }` |
| 文案 | `message`：「已自动取消 N 单超时无人接单订单」；无新增：「没有超时无人接单的订单」 |
| 幂等 | 同一订单重复触发不会重复结算：第二次 `cancelled = []`、`ledgerIds = []`、`records = []`，`escrow.refundedAt` 不变 |
| 建议调用 | ① 进入「我的订单 / 抢单大厅 / 我的任务 / 订单详情」时 `useEffect` 调用一次（lazy 结算）；② 同会话 `setInterval(() => errandActions.autoCancelExpiredOrders(), AUTO_CANCEL_CHECK_INTERVAL_MS)`（30 秒）并在离开页面时 `clearInterval` |
| 卡片展示 | `orderFlags(order, now)`：`autoCancelled=true` 时用 `cancelText`（「超时无人接单，已自动取消」）与 `escrowText`（「悬赏 ¥X 已退回」）；`timingText` 此时为空串，不要再渲染「已超时」 |
| 详情展示 | 状态条 `AUTO_CANCEL_TEXT.detail`（「已取消 · 超时无人接单」）+ 原因行 + 悬赏退回行；**不展示申诉入口**（双方无责） |
| 大厅联动 | 该单落位 `CANCELLED` 后自动从大厅与任务列表消失，无需额外处理 |

```ts
import { errandActions, errandHelpers, useErrandState } from '../../store/errand'
import { AUTO_CANCEL_CHECK_INTERVAL_MS } from '../../services/constants'

const state = useErrandState()
useEffect(() => {
  errandActions.autoCancelExpiredOrders()
  const timer = setInterval(() => errandActions.autoCancelExpiredOrders(), AUTO_CANCEL_CHECK_INTERVAL_MS)
  return () => clearInterval(timer)
}, [])
```

#### 9.10.2 大厅与任务列表：`errandHelpers.hall / hallCount / runnerTasks`

| 项 | 说明 |
| --- | --- |
| `hall(state, userId, now)` | 已按 R-13 硬过滤本人发布的单与已超时单；返回卡片数组，每项 `{ order, runnerScore, canAccept, creditBlocked, creditHint, creditDetail }` |
| `hallCount(state, userId, now)` | 与 `hall` 同源的长度，页头计数直接用它，保证计数与卡片一致 |
| `runnerTasks(state, userId)` | 本人作为跑腿员的单（排除本人发布的单），用于任务列表与 `buildOrderSections` 统计 |
| 空态 | 大厅为空显示「附近暂时没有可接的订单」，不要出现「已隐藏你的订单」 |
| 双保险 | 即使前端被绕过，`acceptOrder` 仍返回 `SELF_CONTRACT`「不能接自己发布的订单」 |

```ts
const cards = errandHelpers.hall(state, me.id, now)
const headerCount = errandHelpers.hallCount(state, me.id, now) // === cards.length
const tasks = errandHelpers.runnerTasks(state, me.id)
```

---

## 10. 验证

### 10.1 命令

```bash
# 1) 安装依赖
npm ci

# 2) 规则可执行验证（编译到临时目录后运行，构建产物不进入仓库）
npx tsc src/services/__tests__/run.ts --outDir /tmp/rules-verify \
  --module commonjs --target es2020 --moduleResolution node \
  --esModuleInterop --skipLibCheck --strict false
node /tmp/rules-verify/services/__tests__/run.js

# 3) 全量类型检查与构建
npx tsc --noEmit
npm run build:h5
```

### 10.2 覆盖范围（71 个用例）

金额上下限（3/100 边界、2/101 拒绝）、时限（15/1441、24h 与 22:00 冲突）、22:00 截单（21:00 / 21:50+30 / 22:30 / 06:59 / 07:00）、三类需求与 express 迁移、代买必填与代送必填、信用档位（0/80/85/90/95、88/105 拒绝）、门槛边界（95 可接 / 94 差 1 分）、发布与接单两侧校验、门槛锁定、完整状态链路、送达≠完成、非法转移（越级/越权/终态）、配送中取消拦截、24h 自动确认边界（差 1 分钟 / 满 24 小时）、重复确认、送达照片必填、并发接单与幂等、自接自单/超时/冻结/夜间拦截、取消规则 A.2-1～A.2-10（含 15 分钟宽限边界、损坏证据不足、7 日第 3 次叠加）、申诉（受理 / 冲正 / 超时 / 重复）、仲裁未收到 −10 与全额赔付、信用幂等、日上限（+6 / +4）、钳制（0 / 100）、双身份隔离、对账、互评只改被评方、分区归属与排序/折叠/占位、超时置顶、三段式仲裁字段、mock 数据自检。

QA 二轮回归新增：争议中不自动确认、已完成 24h 内可申诉并冲正、宿舍红线（楼下 + 房号 / 只写房号 / 女生宿舍房号）、疑似恶意评价挂起与申诉（成立撤销 / 驳回补扣）、5 星好评 +2 且当日额度未被种子占满、同账号双身份不跨号。

QA 四轮回归新增：超时口径五种边界（刚好按时、迟到 1 分钟、未送达超时、已送达未超时、缺 `deliveredAt`）+ mock 订单 9005 / 9006 回归。

QA 五轮（规格 v1.3）新增：R-12 差 1 分钟不取消 / 正好到点取消、已接单不自动取消、重复调用幂等（只结算一次、托管只退回一次）、双方 0 分流水、取消记录 `stageAtCancel=OPEN` 不计取消率、`cancelText / escrowText / flags` 文案；R-13 大厅过滤本人单后列表与计数一致、已超时单不进大厅、任务列表排除自单、`SELF_CONTRACT` 双保险。

QA 三轮回归新增：正向加分流水不可申诉（含 `reverseLedger` 直接拒绝）、扣分流水申诉冲正且正向流水不被反转、异常进入 `DISPUTED`、超时 / 损坏 / 送错三类裁决出口、非责任方暂扣自动冲正、争议单不自动确认 + 48h 升级、非争议状态不可直接裁决、发单方差评 `review_bad_poster` −2。

### 10.3 实测结果

```
规则验证：71/71 通过
全部通过 ✅
```

`npx tsc --noEmit` 与 `npm run build:h5` 均通过（见交付说明）。

---

## 11. 与旧代码的兼容边界

- 旧 `src/store/index.ts`、`src/store/factory.ts`、`src/store/scenarios.ts` 的导出保持不变，`src/pages/**` 无需改动即可继续编译运行。
- 新数据层使用独立 storage key `campus_errand_rules_v3`，不会污染旧 demo 的 `campus_errand_state_v2`。
- `src/types/index.ts` 仍保留旧类型枚举（含 `express` 等），仅供旧页面使用；**新数据层不读取、不产出旧类型**。
- 迁移入口：`errandActions.importLegacy(legacyStateFromOldStore)`，可在「场景实验室」或一次性脚本中调用。
- 账号模型：mock 账号 `u1~u4` 同时持有两套分，`defaultAccount = u1`；旧单身份账号（`p1` / `r1`）已移除，FE 取数须传当前登录 `userId`。
