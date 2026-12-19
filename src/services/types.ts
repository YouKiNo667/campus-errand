/**
 * 规则与数据层领域类型（唯一事实来源：docs/rules.md）
 * 与旧 store（src/types/index.ts）并存：旧页面继续使用旧模型，新能力通过本层提供。
 */

/** 需求类型：仅三类（R-01，历史 express 等类型由 migration.ts 迁移） */
export type ErrandType = 'takeout' | 'purchase' | 'deliver'

/** 参与方身份。与旧 Role 的区别：不含 admin */
export type PartyId = 'poster' | 'runner'

/** 动作发起者，system 表示系统自动动作（如 24h 自动确认） */
export type Actor = PartyId | 'system'

/** 信用分归属身份，一套分一个 role，互不影响（R-08） */
export type CreditRole = PartyId

/** 订单阶段（严格状态机，见 state-machine.ts） */
export type OrderStage =
  | 'OPEN'
  | 'ACCEPTED'
  | 'PICKED'
  | 'DELIVERING'
  | 'DELIVERED'
  | 'CONFIRMING'
  | 'DISPUTED'
  | 'DONE'
  | 'CANCELLED'

/** 状态机动作（action 与 from 组合唯一确定 to） */
export type OrderAction =
  | 'runner_accept'
  | 'runner_pick'
  | 'runner_start_delivery'
  | 'runner_delivered'
  | 'system_pending_confirm'
  | 'poster_confirm'
  | 'system_auto_confirm'
  | 'poster_cancel'
  | 'runner_cancel'
  | 'raise_anomaly'
  | 'arbitration_cancel'
  | 'arbitration_close'
  | 'arbitration_resume_accepted'
  | 'arbitration_resume_picked'
  | 'arbitration_resume_delivering'
  | 'arbitration_resume_confirming'
  | 'dispute_escalate'
  | 'system_auto_cancel'

/** 异常类型（叠加在阶段之上的标记，不新增阶段） */
export type AnomalyKind = 'timeout' | 'no_show' | 'damaged' | 'lost' | 'disputed'

/** 取消原因枚举（R-06，双方共用，存 code）；no_runner_timeout 为 R-12 系统专用 */
export type CancelReasonCode =
  | 'no_runner'
  | 'no_runner_timeout'
  | 'plan_changed'
  | 'poster_info_wrong'
  | 'runner_timeout'
  | 'item_issue'
  | 'cannot_contact'
  | 'other'

/** 责任归属（附录 A，唯一值） */
export type ResponsibleParty = 'POSTER' | 'RUNNER' | 'NONE' | 'PENDING_REVIEW' | 'NEEDS_REVIEW'

/** 信用事件（附录 B + 附录 A 判责落账所需扩展，见 rules.md 2.4） */
export type CreditEvent =
  // runner
  | 'order_done'
  | 'review_good'
  | 'on_time_bonus'
  | 'late_done'
  | 'review_bad'
  | 'cancel_after_accept'
  | 'cancel_after_pickup'
  | 'not_delivered_confirmed'
  | 'no_fault_cancel'
  | 'review_given'
  | 'review_held'
  | 'runner_timeout_fault'
  | 'damage_confirmed'
  // poster
  | 'order_done_poster'
  | 'confirm_on_time'
  | 'cancel_before_accept'
  | 'poster_info_fault'
  | 'false_address_hit'
  | 'review_bad_poster'
  // 系统（R-12 超时无人接单，双方 0 分仅审计）
  | 'auto_cancel_no_runner'
  // 系统
  | 'appeal_reversal'
  | 'legacy_carryover'

/** 流水状态（B.1） */
export type LedgerStatus = 'effective' | 'pending_appeal' | 'reversed'

export interface GeoPoint {
  address: string
  lat?: number
  lng?: number
  /** 类型相关备注：取餐点/单号、商品清单说明、物品描述 */
  note?: string
}

export interface OrderGoodsItem {
  name: string
  qty: number
  price?: number
}

export interface OrderEvidence {
  id: string
  kind: 'pickup' | 'delivery' | 'handover' | 'damage' | 'chat' | 'other'
  note: string
  url?: string
  /** 演示环境无真实上传，用占位图标记 */
  placeholder?: boolean
  at: number
  by: Actor
}

export interface OrderTimelineItem {
  id: string
  at: number
  stage: OrderStage
  title: string
  actor: string
  detail?: string
  tone?: 'normal' | 'success' | 'warn' | 'danger'
}

export interface Rating {
  stars: number
  tags: string[]
  comment: string
  at: number
  by: PartyId
}

/**
 * 疑似恶意评价挂起记录（R-10 防刷）：
 * 1—2 星且无标签、文字过短时先不计分，被评方可申诉；
 * REVOKED = 认定恶意（差评撤销、不计分），CONFIRMED = 差评有效（补扣 −2）。
 */
export interface RatingHold {
  id: string
  status: 'HELD' | 'REVOKED' | 'CONFIRMED'
  stars: number
  /** 评价方身份 */
  by: PartyId
  /** 被评方身份（申诉主体） */
  targetRole: CreditRole
  reason: string
  createdAt: number
  resolvedAt?: number
  note?: string
  ledgerIds: string[]
}

export interface AnomalyRecord {
  kind: AnomalyKind
  raisedBy: Actor
  claim: string
  at: number
  evidence: OrderEvidence[]
  /** true = 争议未决，订单停在 DISPUTED，等待仲裁 */
  pending: boolean
  /** 进入争议前所处阶段，仲裁无责 / 证据不足时按此恢复 */
  fromStage?: OrderStage
  /** 超过升级时限被标记升级，等待人工介入 */
  escalated?: boolean
  escalatedAt?: number
}

/** 系统证据：自动采集，用户不可编辑（A.4） */
export interface SystemEvidence {
  createdAt: number
  acceptedAt?: number
  pickedAt?: number
  deliveredAt?: number
  promisedDeliverAt: number
  actualDeliverAt?: number
  overdueMinutes: number
  messageResponseGapMinutes?: number
  statusLog: {
    at: number
    from: OrderStage
    to: OrderStage
    action: OrderAction
    actor: Actor
  }[]
  gpsTrail: { at: number; lat: number; lng: number }[]
}

/** 仲裁固定三段输出（责任归属 / 依据 / 处置） */
export interface ArbitrationVerdict {
  /** 第一段：责任归属 */
  liability: string
  /** 第二段：依据（命中的规则条目与证据） */
  basis: string[]
  /** 第三段：处置 */
  disposition: {
    compensation: number
    posterDelta: number
    runnerDelta: number
    warnings: string[]
    orderOutcome: 'CANCELLED' | 'COMPLETED' | 'UNCHANGED'
    events: { role: CreditRole; event: CreditEvent; delta: number }[]
    /** 处置中的冲正：与该次判责无关的暂扣流水原路退回 */
    reversals?: { role: CreditRole; ledgerId: string; delta: number }[]
    needsReview: boolean
  }
}

export interface CancellationRecord {
  id: string
  orderId: string
  orderNo: string
  stageAtCancel: OrderStage
  /** R-12 超时无人接单由系统发起，记为 system */
  initiator: PartyId | 'system'
  reasonCode: CancelReasonCode
  reasonText: string
  evidence: OrderEvidence[]
  responsible: ResponsibleParty
  deltaPoster: number
  deltaRunner: number
  ruleRefs: string[]
  verdict: ArbitrationVerdict
  /** 本次取消写入的信用流水（供申诉冲正定位） */
  ledgerIds: string[]
  appealDeadlineAt: number
  createdAt: number
  /** 跑腿员在 ACCEPTED 阶段取消会把订单放回 OPEN，此处记录实际落点 */
  orderOutcome: OrderStage
}

export type AppealStatus = 'PENDING' | 'UPHELD' | 'REJECTED'

export interface AppealRecord {
  id: string
  orderId: string
  orderNo: string
  role: PartyId
  reasonCode: CancelReasonCode
  reasonText: string
  evidence: OrderEvidence[]
  status: AppealStatus
  /** cancellation = 取消/未收到判责申诉；rating = 疑似恶意评价申诉 */
  kind?: 'cancellation' | 'rating'
  /** 待冲正的流水 */
  ledgerIds: string[]
  createdAt: number
  deadlineAt: number
  resolvedAt?: number
  resolution?: string
}

/** 悬赏托管状态（演示版只演示状态流转，无真实支付通道） */
export type EscrowStatus = 'held' | 'refunded' | 'settled'

export interface EscrowRecord {
  status: EscrowStatus
  amount: number
  heldAt?: number
  refundedAt?: number
  settledAt?: number
}

export interface ErrandOrder {
  id: string
  no: string
  type: ErrandType
  title: string
  desc: string
  pickup: GeoPoint
  dropoff: GeoPoint
  posterId: string
  posterName: string
  runnerId?: string
  runnerName?: string
  bounty: number
  /** 接单信用门槛：0 = 不限，其余为 80/85/90/95 */
  creditRequirement: number
  stage: OrderStage
  createdAt: number
  /** 承诺送达时间点（R-05，P1 字段，不接地图 SDK） */
  promisedDeliverAt: number
  acceptedAt?: number
  pickedAt?: number
  /** 跑腿员点「已送达」的时间 */
  deliveredAt?: number
  /** 发单方确认收货时间（含自动确认） */
  confirmedAt?: number
  completedAt?: number
  cancelledAt?: number
  autoConfirmed?: boolean
  lateMinutes?: number
  /** 取消原因：人工取消与 R-12 超时无人接单都写此字段（仅终态 CANCELLED 有值） */
  cancelReason?: CancelReasonCode
  /** 悬赏托管：发布即 held，自动取消/人工取消退回 refunded，完成结算 settled */
  escrow?: EscrowRecord
  /** 接单幂等键：同一键重复提交返回首次结果 */
  acceptedIdempotencyKey?: string
  /** P1：距离仅做展示，mock 字段 */
  distanceKm?: { pickup: number; total: number }
  goods?: OrderGoodsItem[]
  estimatedGoodsPrice?: number
  evidence: OrderEvidence[]
  timeline: OrderTimelineItem[]
  anomaly?: AnomalyRecord
  cancellation?: CancellationRecord
  ratingByPoster?: Rating
  ratingByRunner?: Rating
  /** 疑似恶意评价挂起，先不计分，被评方可申诉 */
  ratingHold?: RatingHold
  system: SystemEvidence
  source: 'seed' | 'mock' | 'user' | 'migration'
  revision: number
}

export interface CreditLedgerEntry {
  id: string
  userId: string
  role: CreditRole
  orderId: string
  orderNo: string
  event: CreditEvent
  /** 规则表请求的变动值 */
  delta: number
  /** 实际生效值（受日上限与 0–100 钳制影响） */
  appliedDelta: number
  scoreBefore: number
  scoreAfter: number
  status: LedgerStatus
  reasonCode?: CancelReasonCode | 'appeal' | 'migration'
  evidenceRef?: string
  note?: string
  idempotencyKey: string
  createdAt: number
  /** 被冲正流水指向的冲正流水 id */
  reversedBy?: string
  /** 冲正流水指向的原流水 id */
  reverses?: string
  capped?: boolean
  clamped?: boolean
}

export interface UserCredit {
  userId: string
  name: string
  /** 发单方信用分，独立 */
  poster: number
  /** 跑腿员信用分，独立 */
  runner: number
  updatedAt: number
}

export interface CreditBook {
  users: Record<string, UserCredit>
  ledger: CreditLedgerEntry[]
}

export interface ErrandState {
  version: number
  orders: ErrandOrder[]
  cancellations: CancellationRecord[]
  appeals: AppealRecord[]
  credit: CreditBook
  revision: number
}

/** 发布订单入参 */
export interface PublishOrderInput {
  type: ErrandType | string
  title: string
  desc?: string
  pickup: { address: string; note?: string; lat?: number; lng?: number }
  dropoff: { address: string; lat?: number; lng?: number }
  bounty: number
  /** 时限分钟数；与 deadlinePreset 二选一 */
  deadlineMinutes?: number
  deadlinePreset?: '30m' | '45m' | '1h' | 'today18'
  creditRequirement?: number
  posterId: string
  posterName: string
  goods?: OrderGoodsItem[]
  estimatedGoodsPrice?: number
  flags?: string[]
  source?: ErrandOrder['source']
}

/** 接单入参 */
export interface AcceptOrderInput {
  orderId: string
  runnerId: string
  runnerName?: string
  now: number
  idempotencyKey?: string
  /** 乐观锁：与订单当前 revision 不一致即拒绝，模拟原子接单 */
  expectedRevision?: number
  /** 跑腿员账号是否被冻结（由调用方从账号体提供） */
  runnerFrozen?: boolean
}

/** 取消入参 */
export interface CancelOrderInput {
  orderId: string
  initiator: PartyId
  reasonCode: CancelReasonCode | string
  reasonText?: string
  evidence?: { kind: OrderEvidence['kind']; note: string; url?: string }[]
  now: number
  /** cancel = 主动取消；anomaly = 配送中/已送达的异常仲裁 */
  mode?: 'cancel' | 'anomaly'
  /** 近 7 日发单方在 ACCEPTED 阶段的取消时间戳，用于第 3 次叠加扣分 */
  posterRecentAcceptedCancels?: number[]
}
