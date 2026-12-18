/**
 * 统一错误码与中文提示文案。
 * 前端只需展示 result.message；排障时读 result.code。
 */

export type RuleErrorCode =
  | 'OK'
  | 'IDEMPOTENT_REPLAY'
  | 'ORDER_NOT_FOUND'
  | 'NOT_PARTICIPANT'
  | 'ILLEGAL_TRANSITION'
  | 'TERMINAL_STATE'
  | 'NOT_YOUR_ACTION'
  | 'ORDER_NOT_OPEN'
  | 'ORDER_TAKEN'
  | 'STALE_STATE'
  | 'CREDIT_TOO_LOW'
  | 'CREDIT_FROZEN'
  | 'NIGHT_CUTOFF'
  | 'DEADLINE_EXPIRED'
  | 'SELF_CONTRACT'
  | 'TYPE_INVALID'
  | 'BOUNTY_OUT_OF_RANGE'
  | 'DEADLINE_OUT_OF_RANGE'
  | 'FIELD_REQUIRED'
  | 'CREDIT_REQUIREMENT_INVALID'
  | 'CREDIT_REQUIREMENT_LOCKED'
  | 'CANCEL_NOT_ALLOWED'
  | 'CANCEL_REASON_INVALID'
  | 'EVIDENCE_REQUIRED'
  | 'APPEAL_WINDOW_CLOSED'
  | 'APPEAL_ALREADY_SUBMITTED'
  | 'APPEAL_NOT_ALLOWED'
  | 'APPEAL_NOT_PENDING'
  | 'ALREADY_RATED'
  | 'RATING_NOT_ALLOWED'
  | 'EVENT_NOT_ALLOWED'
  | 'AUTO_CONFIRM_NOT_DUE'
  | 'ANOMALY_PENDING'
  | 'CONFIRM_NOT_ALLOWED'

type Ctx = Record<string, unknown>

const str = (v: unknown, fallback = '') => (v === undefined || v === null ? fallback : String(v))

export const MESSAGES: Record<Exclude<RuleErrorCode, 'OK'>, (ctx: Ctx) => string> = {
  IDEMPOTENT_REPLAY: () => '重复请求已按首次结果返回',
  ORDER_NOT_FOUND: () => '订单不存在或已被重置',
  NOT_PARTICIPANT: () => '你不是该订单的参与方，无法执行此操作',
  ILLEGAL_TRANSITION: (c) =>
    `操作「${str(c.actionLabel)}」要求订单处于「${str(c.requiredStages)}」，当前为「${str(
      c.currentStageLabel
    )}」，已拒绝`,
  TERMINAL_STATE: (c) => `订单已是「${str(c.currentStageLabel)}」终态，不可再操作`,
  NOT_YOUR_ACTION: (c) => `「${str(c.actionLabel)}」只能由${str(c.actorLabel)}执行，已拒绝`,
  ORDER_NOT_OPEN: (c) => `订单当前为「${str(c.currentStageLabel)}」，无法接单`,
  ORDER_TAKEN: (c) =>
    c.runnerName
      ? `手慢了，该订单已被${str(c.runnerName)}接走`
      : '手慢了，该订单已被其他跑腿员接走',
  STALE_STATE: () => '订单状态已变化，请刷新后重试',
  CREDIT_TOO_LOW: (c) =>
    `信用分不足，暂不可接该订单（要求 ≥ ${str(c.requirement)}，当前 ${str(c.current)}，差 ${str(
      c.shortfall
    )} 分）`,
  CREDIT_FROZEN: () => '账号已被平台冻结，无法接单',
  NIGHT_CUTOFF: () => '22:00 后停止接单，次日 07:00 恢复',
  DEADLINE_EXPIRED: () => '订单已超过承诺送达时间，无法接单',
  SELF_CONTRACT: () => '不能接自己发布的订单',
  TYPE_INVALID: () => '需求类型仅支持「代取外卖 / 代买商品 / 代送物品」',
  BOUNTY_OUT_OF_RANGE: (c) => `悬赏金额需在 ${str(c.min)}—${str(c.max)} 元之间`,
  DEADLINE_OUT_OF_RANGE: (c) =>
    c.max
      ? `时限需在 ${str(c.min)}—${str(c.maxText)} 之间`
      : `时限不得少于 ${str(c.min)} 分钟`,
  FIELD_REQUIRED: (c) => str(c.message, '请补全必填项'),
  CREDIT_REQUIREMENT_INVALID: () => '接单信用要求仅支持 不限 / 80 / 85 / 90 / 95',
  CREDIT_REQUIREMENT_LOCKED: () => '已接单，无法修改接单信用要求；如需修改请取消后重发',
  CANCEL_NOT_ALLOWED: (c) => str(c.message, '当前阶段不可取消'),
  CANCEL_REASON_INVALID: (c) => `当前阶段不支持该取消原因：${str(c.reasonLabel)}`,
  EVIDENCE_REQUIRED: (c) => str(c.message, '证据不足，无法提交'),
  APPEAL_WINDOW_CLOSED: () => '已超过 24 小时申诉时限，无法申诉',
  APPEAL_ALREADY_SUBMITTED: () => '该订单你已申诉过，仅可申诉 1 次',
  APPEAL_NOT_ALLOWED: (c) =>
    str(c.message, '当前订单不可申诉（仅扣分流水可在规定时限内申诉）'),
  APPEAL_NOT_PENDING: () => '该申诉已处理，无法重复处理',
  ALREADY_RATED: () => '你已评价过该订单',
  RATING_NOT_ALLOWED: () => '订单未完成，暂不可评价',
  EVENT_NOT_ALLOWED: (c) => `${str(c.actorLabel, '该身份')}不允许写入事件「${str(c.event)}」`,
  AUTO_CONFIRM_NOT_DUE: () => '未满 24 小时，暂不触发自动确认',
  ANOMALY_PENDING: () => '该订单已有待处理的争议，请等待平台判定',
  CONFIRM_NOT_ALLOWED: (c) => str(c.message, '当前阶段不可确认收货')
}

export interface RuleOk<T> {
  ok: true
  code: 'OK' | 'IDEMPOTENT_REPLAY'
  message: string
  data: T
}

export interface RuleFail {
  ok: false
  code: RuleErrorCode
  message: string
  details?: Record<string, unknown>
}

export type RuleResult<T> = RuleOk<T> | RuleFail

export const ok = <T>(data: T, message = '操作成功'): RuleOk<T> => ({
  ok: true,
  code: 'OK',
  message,
  data
})

export const replay = <T>(data: T, message?: string): RuleOk<T> => ({
  ok: true,
  code: 'IDEMPOTENT_REPLAY',
  message: message || MESSAGES.IDEMPOTENT_REPLAY({}),
  data
})

export const fail = (
  code: Exclude<RuleErrorCode, 'OK'>,
  ctx: Ctx = {},
  details?: Record<string, unknown>
): RuleFail => ({
  ok: false,
  code,
  message: MESSAGES[code](ctx),
  details
})

/** 便于前端做「字段级错误」映射：把若干失败合并成一次返回 */
export const firstFail = <T>(list: RuleFail[]): RuleResult<T> | null => (list.length ? list[0] : null)
