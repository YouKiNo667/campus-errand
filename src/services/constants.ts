/**
 * 规则参数表（R-01/R-05/R-06/R-07/R-09/R-10/R-11）
 * 所有阈值集中在此，便于演示现场调参与单元测试引用，禁止在业务函数里写魔法数字。
 */
import type {
  CancelReasonCode,
  CreditEvent,
  CreditRole,
  ErrandType,
  OrderStage
} from './types'

/** 金额与时限（沿用既有平台红线） */
export const BOUNTY_MIN = 3
export const BOUNTY_MAX = 100
export const DEADLINE_MIN_MINUTES = 15
export const DEADLINE_MAX_MINUTES = 24 * 60

/** 22:00—次日 07:00 停止发单与接单 */
export const NIGHT_CUTOFF_HOUR = 22
export const DAY_START_HOUR = 7

/** 送达后 24h 未确认自动完成（R-04） */
export const AUTO_CONFIRM_HOURS = 24
/** 取消/异常后 24h 内可申诉 1 次（R-11） */
export const APPEAL_WINDOW_HOURS = 24
/** 跑腿员超时判定宽限（A.2 规则 2） */
export const RUNNER_TIMEOUT_GRACE_MINUTES = 15
/** 失联判定：消息响应间隔 ≥ 10 分钟（A.2 规则 2） */
export const MESSAGE_RESPONSE_GAP_MINUTES = 10
/** 7 日内 ACCEPTED 阶段取消第 3 次起叠加扣分（A.2 规则 9） */
export const CANCEL_ABUSE_WINDOW_DAYS = 7
export const CANCEL_ABUSE_THRESHOLD = 3
export const CANCEL_ABUSE_EXTRA_DELTA = -2

/** 信用分（附录 B） */
export const INITIAL_CREDIT = 90
export const CREDIT_MIN = 0
export const CREDIT_MAX = 100
/** 日累计加分上限（演示参数） */
export const DAILY_POSITIVE_CAP: Record<CreditRole, number> = { runner: 6, poster: 4 }

/** 接单信用门槛档位（R-09），0 = 不限 */
export const CREDIT_REQUIREMENT_TIERS = [0, 80, 85, 90, 95]
export const DEFAULT_CREDIT_REQUIREMENT = 80

export const CREDIT_REQUIREMENT_OPTIONS = CREDIT_REQUIREMENT_TIERS.map((value) => ({
  value,
  label: value === 0 ? '不限' : String(value)
}))

/** 需求类型元数据（R-01：仅三类，不出现「快递」字样） */
export interface ErrandTypeMeta {
  key: ErrandType
  label: string
  short: string
  /** 取件备注含义 */
  pickupNoteLabel: string
  /** 是否必须填写商品清单 + 预估价 */
  requiresGoods: boolean
  /** 是否必须填写物品描述 */
  requiresItemDesc: boolean
  hint: string
}

export const ERRAND_TYPE_META: Record<ErrandType, ErrandTypeMeta> = {
  takeout: {
    key: 'takeout',
    label: '代取外卖',
    short: '外卖',
    pickupNoteLabel: '取餐点 / 取餐单号',
    requiresGoods: false,
    requiresItemDesc: false,
    hint: '食堂或外卖柜取餐，送到宿舍楼下 / 自习室'
  },
  purchase: {
    key: 'purchase',
    label: '代买商品',
    short: '代买',
    pickupNoteLabel: '购买地点 / 店铺',
    requiresGoods: true,
    requiresItemDesc: false,
    hint: '超市、便利店、药店代买后送达，需填写清单与预估价'
  },
  deliver: {
    key: 'deliver',
    label: '代送物品',
    short: '代送',
    pickupNoteLabel: '物品描述',
    requiresGoods: false,
    requiresItemDesc: true,
    hint: '文件、钥匙、教材等私人物品代送，违禁品不可代送'
  }
}

export const ERRAND_TYPES: ErrandType[] = ['takeout', 'purchase', 'deliver']

export interface StageMeta {
  label: string
  terminal: boolean
  /** 是否属于「进行中」分区（R-02/R-03） */
  section: 'active' | 'completed'
  hint: string
}

export const STAGE_META: Record<OrderStage, StageMeta> = {
  OPEN: {
    label: '待接单',
    terminal: false,
    section: 'active',
    hint: '正在等待跑腿员接单'
  },
  ACCEPTED: {
    label: '已接单',
    terminal: false,
    section: 'active',
    hint: '跑腿员已接单，等待取件'
  },
  PICKED: {
    label: '已取件',
    terminal: false,
    section: 'active',
    hint: '物品已取到，需拍照留证'
  },
  DELIVERING: {
    label: '配送中',
    terminal: false,
    section: 'active',
    hint: '正在送往约定地点'
  },
  DELIVERED: {
    label: '已送达',
    terminal: false,
    section: 'active',
    hint: '已送达，等待进入待确认'
  },
  CONFIRMING: {
    label: '待确认',
    terminal: false,
    section: 'active',
    hint: '等待发单方确认收货，24 小时未确认将自动完成'
  },
  DISPUTED: {
    label: '争议中',
    terminal: false,
    section: 'active',
    hint: '异常已上报，等待平台仲裁，争议单不会被自动确认'
  },
  DONE: {
    label: '已完成',
    terminal: true,
    section: 'completed',
    hint: '订单已结清，悬赏已结算'
  },
  CANCELLED: {
    label: '已取消',
    terminal: true,
    section: 'completed',
    hint: '订单已取消，原订单保留可查'
  }
}

export const STAGE_LABEL: Record<OrderStage, string> = {
  OPEN: STAGE_META.OPEN.label,
  ACCEPTED: STAGE_META.ACCEPTED.label,
  PICKED: STAGE_META.PICKED.label,
  DELIVERING: STAGE_META.DELIVERING.label,
  DELIVERED: STAGE_META.DELIVERED.label,
  CONFIRMING: STAGE_META.CONFIRMING.label,
  DISPUTED: STAGE_META.DISPUTED.label,
  DONE: STAGE_META.DONE.label,
  CANCELLED: STAGE_META.CANCELLED.label
}

/** 取消原因元数据（R-06） */
export interface CancelReasonMeta {
  code: CancelReasonCode
  label: string
  /** 允许出现的阶段，空表示不限制 */
  stages?: OrderStage[]
  /** 允许发起的身份，空表示双方 */
  initiators?: CreditRole[]
  /** 是否必须填写文字说明 */
  requireText?: boolean
}

export const CANCEL_REASON_META: Record<CancelReasonCode, CancelReasonMeta> = {
  no_runner: {
    code: 'no_runner',
    label: '无人接单',
    stages: ['OPEN'],
    initiators: ['poster']
  },
  // R-12：系统专用原因，双方不可手动选择（initiators 为空即人工不可用）
  no_runner_timeout: {
    code: 'no_runner_timeout',
    label: '超时无人接单',
    stages: ['OPEN'],
    initiators: []
  },
  plan_changed: { code: 'plan_changed', label: '计划有变' },
  poster_info_wrong: { code: 'poster_info_wrong', label: '发单信息有误 / 地址错误' },
  runner_timeout: {
    code: 'runner_timeout',
    label: '跑腿员超时或失联',
    stages: ['ACCEPTED', 'PICKED', 'DELIVERING'],
    initiators: ['poster']
  },
  item_issue: {
    code: 'item_issue',
    label: '商品 / 餐品损坏、洒漏、错拿',
    stages: ['PICKED', 'DELIVERING', 'DELIVERED', 'CONFIRMING']
  },
  cannot_contact: {
    code: 'cannot_contact',
    label: '联系不上对方',
    stages: ['ACCEPTED', 'PICKED', 'DELIVERING']
  },
  other: { code: 'other', label: '其他', requireText: true }
}

/** 用户可选的取消原因（R-12 的 no_runner_timeout 仅系统使用，不进入选择列表） */
export const CANCEL_REASON_CODES: CancelReasonCode[] = [
  'no_runner',
  'plan_changed',
  'poster_info_wrong',
  'runner_timeout',
  'item_issue',
  'cannot_contact',
  'other'
]

export const CANCEL_REASON_LABEL: Record<CancelReasonCode, string> = (
  Object.keys(CANCEL_REASON_META) as CancelReasonCode[]
).reduce((acc, code) => ({ ...acc, [code]: CANCEL_REASON_META[code].label }), {} as Record<
  CancelReasonCode,
  string
>)

/** 各阶段取消证据要求（A.4） */
export interface EvidenceRequirement {
  images: number
  textMin: number
  /** true = 图片数或文字长度满足其一即可 */
  either?: boolean
  hint: string
}

export const CANCELLATION_EVIDENCE: Record<OrderStage, EvidenceRequirement> = {
  OPEN: { images: 0, textMin: 0, hint: '待接单阶段无需举证' },
  ACCEPTED: { images: 0, textMin: 0, hint: '选择取消原因即可' },
  PICKED: {
    images: 1,
    textMin: 10,
    hint: '取件后取消需上传物品状态照片，并填写至少 10 字说明'
  },
  DELIVERING: {
    images: 1,
    textMin: 15,
    hint: '配送中不可单方取消，报异常需上传照片并填写至少 15 字说明'
  },
  DELIVERED: {
    images: 1,
    textMin: 15,
    either: true,
    hint: '未收到申诉需上传照片或填写至少 15 字说明'
  },
  CONFIRMING: {
    images: 1,
    textMin: 15,
    either: true,
    hint: '未收到申诉需上传照片或填写至少 15 字说明'
  },
  DISPUTED: {
    images: 1,
    textMin: 15,
    either: true,
    hint: '争议处理中，可在仲裁结果出来后 24 小时内申诉'
  },
  DONE: { images: 0, textMin: 0, hint: '订单已完成，不可取消' },
  CANCELLED: { images: 0, textMin: 0, hint: '订单已取消' }
}

/** 信用事件规则表（附录 B + A 判责落账） */
export interface CreditEventRule {
  role: CreditRole
  event: CreditEvent
  delta: number
  label: string
  /** 迁移补记与申诉冲正允许调用方给定 delta */
  allowDeltaOverride?: boolean
  /** 是否计入日加分上限 */
  countsTowardDailyCap?: boolean
  /** 是否跳过日上限（冲正不受上限约束） */
  skipDailyCap?: boolean
}

export const CREDIT_EVENT_RULES: CreditEventRule[] = [
  // 跑腿员（B.2）
  { role: 'runner', event: 'order_done', delta: 2, label: '确认收货完成一单' },
  // 演示调参：附录 B 原为 +1，为保证「5 星好评至少 +2」可现场演示上调为 +2
  { role: 'runner', event: 'review_good', delta: 2, label: '被发单方评 4—5 星' },
  { role: 'runner', event: 'on_time_bonus', delta: 1, label: '按时送达' },
  { role: 'runner', event: 'late_done', delta: -1, label: '超时但最终完成' },
  { role: 'runner', event: 'review_bad', delta: -2, label: '被发单方评 1—2 星' },
  { role: 'runner', event: 'cancel_after_accept', delta: -3, label: '已接单后跑腿员取消' },
  { role: 'runner', event: 'cancel_after_pickup', delta: -5, label: '已取件后跑腿员取消' },
  {
    role: 'runner',
    event: 'not_delivered_confirmed',
    delta: -10,
    label: '发单方「未收到」申诉成立'
  },
  { role: 'runner', event: 'no_fault_cancel', delta: 0, label: '无责取消' },
  { role: 'runner', event: 'review_given', delta: 0, label: '跑腿员主动评价发单方' },
  {
    role: 'runner',
    event: 'review_held',
    delta: 0,
    label: '疑似恶意评价，暂不计分（待申诉）'
  },
  {
    role: 'runner',
    event: 'auto_cancel_no_runner',
    delta: 0,
    label: '超时无人接单自动取消（0 分，仅审计）',
    countsTowardDailyCap: false
  },
  { role: 'runner', event: 'runner_timeout_fault', delta: -3, label: '判责：跑腿员超时 / 失联' },
  { role: 'runner', event: 'damage_confirmed', delta: -3, label: '判责：物品损坏且证据成立' },
  // 发单方（B.3）
  { role: 'poster', event: 'order_done_poster', delta: 2, label: '被跑腿员评 4—5 星' },
  { role: 'poster', event: 'confirm_on_time', delta: 1, label: '送达后 24h 内主动确认收货' },
  { role: 'poster', event: 'cancel_before_accept', delta: 0, label: '待接单阶段取消（仅计数）' },
  { role: 'poster', event: 'cancel_after_accept', delta: -2, label: '已接单后发单方取消' },
  { role: 'poster', event: 'cancel_after_pickup', delta: -3, label: '已取件后发单方取消' },
  { role: 'poster', event: 'poster_info_fault', delta: -2, label: '判责：发单信息有误 / 失联' },
  { role: 'poster', event: 'false_address_hit', delta: -8, label: '虚假地址 / 恶意不收货' },
  { role: 'poster', event: 'review_bad_poster', delta: -2, label: '被跑腿员评 1—2 星（附录 B.3）' },
  { role: 'poster', event: 'no_fault_cancel', delta: 0, label: '无责取消' },
  { role: 'poster', event: 'review_given', delta: 0, label: '发单方主动评价跑腿员' },
  {
    role: 'poster',
    event: 'auto_cancel_no_runner',
    delta: 0,
    label: '超时无人接单自动取消（0 分，仅审计）',
    countsTowardDailyCap: false
  },
  {
    role: 'poster',
    event: 'review_held',
    delta: 0,
    label: '疑似恶意评价，暂不计分（待申诉）'
  },
  // 系统
  {
    role: 'poster',
    event: 'appeal_reversal',
    delta: 0,
    label: '申诉成立冲正',
    allowDeltaOverride: true,
    skipDailyCap: true
  },
  {
    role: 'runner',
    event: 'appeal_reversal',
    delta: 0,
    label: '申诉成立冲正',
    allowDeltaOverride: true,
    skipDailyCap: true
  },
  {
    role: 'poster',
    event: 'legacy_carryover',
    delta: 0,
    label: '历史信用携带（迁移）',
    allowDeltaOverride: true,
    skipDailyCap: true
  },
  {
    role: 'runner',
    event: 'legacy_carryover',
    delta: 0,
    label: '历史信用携带（迁移）',
    allowDeltaOverride: true,
    skipDailyCap: true
  }
]

export const CREDIT_EVENT_RULE_MAP: Record<string, CreditEventRule> = CREDIT_EVENT_RULES.reduce(
  (acc, rule) => ({ ...acc, [`${rule.role}:${rule.event}`]: rule }),
  {} as Record<string, CreditEventRule>
)

export const creditEventRule = (role: CreditRole, event: CreditEvent) =>
  CREDIT_EVENT_RULE_MAP[`${role}:${event}`]

/** 列表分区排序优先级（R-02：DELIVERED 待确认 > DELIVERING > PICKED > ACCEPTED > OPEN） */
export const POSTER_ACTIVE_PRIORITY: Record<OrderStage, number> = {
  DISPUTED: 0,
  DELIVERED: 0,
  CONFIRMING: 0,
  DELIVERING: 1,
  PICKED: 2,
  ACCEPTED: 3,
  OPEN: 4,
  DONE: 9,
  CANCELLED: 9
}

/** 异常类型元数据 */
export const ANOMALY_META: Record<
  import('./types').AnomalyKind,
  { label: string; hint: string }
> = {
  timeout: { label: '超时', hint: '超出承诺送达时间' },
  no_show: { label: '爽约', hint: '一方未按约定履约' },
  damaged: { label: '损坏', hint: '物品在代办过程中损坏' },
  lost: { label: '丢失', hint: '物品遗失' },
  disputed: { label: '争议中', hint: '双方存在争议，等待平台判定' }
}

/** 疑似恶意评价判定阈值（R-10 防刷）：≤2 星、无标签、文字不足 8 字 */
export const SUSPICIOUS_REVIEW = {
  maxStars: 2,
  minCommentLength: 8,
  requireEmptyTags: true
}

/** 争议单超过该时长未裁决 → 标记升级人工介入（不会自动确认） */
export const DISPUTE_ESCALATE_HOURS = 48

/** R-12：进页面结算 + 同会话 30 秒轮询（演示版；生产以后端定时任务为事实源） */
export const AUTO_CANCEL_CHECK_INTERVAL_MS = 30 * 1000

/** R-12 统一展示文案，页面与文档共用，避免各处自造措辞 */
export const AUTO_CANCEL_TEXT = {
  /** 订单卡片 / 列表副文案 */
  card: '超时无人接单，已自动取消',
  /** 订单详情状态条 */
  detail: '已取消 · 超时无人接单',
  /** 悬赏退回行 */
  refunded: '已退回'
} as const

/** 新数据层本地存储键（与旧 store 的 campus_errand_state_v2 完全隔离） */
export const ERRAND_STORAGE_KEY = 'campus_errand_rules_v3'
export const ERRAND_STATE_VERSION = 3
