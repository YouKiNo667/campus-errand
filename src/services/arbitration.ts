/**
 * 异常仲裁与申诉最小闭环（R-11 / 附录 A.3）
 * - 仲裁输出固定三段：责任归属 / 依据 / 处置（赔付金额、扣分、警告）
 * - 申诉：24h 内 1 次，受理后流水置为「申诉中」，成立写冲正流水，原流水保留
 */
import type {
  AppealRecord,
  ArbitrationVerdict,
  CreditEvent,
  CreditRole,
  ErrandOrder,
  ErrandState,
  OrderEvidence,
  PartyId,
  ResponsibleParty
} from './types'
import { APPEAL_WINDOW_HOURS, CANCEL_REASON_LABEL, INITIAL_CREDIT, creditEventRule } from './constants'
import { fail, ok, type RuleErrorCode, type RuleResult } from './codes'
import {
  buildVerdict,
  responsibleLabel,
  type CancelEvidenceInput
} from './cancellation'
import {
  getScore,
  grantCredit,
  markAppealRejected,
  markPendingAppeal,
  reverseLedger
} from './credit'

const uid = (prefix: string) =>
  `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`

const fmt = (ts?: number) => (ts ? new Date(ts).toLocaleString('zh-CN', { hour12: false }) : '无')

export type ArbitrationReason =
  | 'not_received'
  | 'damaged'
  | 'lost'
  | 'timeout'
  | 'no_show'
  | 'wrong_address'
  | 'disputed'

export const ARBITRATION_REASON_LABEL: Record<ArbitrationReason, string> = {
  not_received: '未收到货',
  damaged: '物品损坏',
  lost: '物品丢失',
  timeout: '超时 / 失联',
  no_show: '爽约',
  wrong_address: '送错地点',
  disputed: '争议未决'
}

const RUNNER_EVENT_BY_REASON: Record<ArbitrationReason, CreditEvent> = {
  not_received: 'not_delivered_confirmed',
  lost: 'not_delivered_confirmed',
  damaged: 'damage_confirmed',
  timeout: 'runner_timeout_fault',
  no_show: 'runner_timeout_fault',
  // 送错地点等同「未按约定送达」，按未送达档处理
  wrong_address: 'not_delivered_confirmed',
  disputed: 'runner_timeout_fault'
}

export interface ArbitrationInput {
  order: ErrandOrder
  responsible: ResponsibleParty
  reason: ArbitrationReason
  note: string
  now: number
  /** 赔付金额，缺省按原因推导（未收到/丢失 = 全额退还托管悬赏） */
  compensation?: number
}

export interface ArbitrationResult {
  verdict: ArbitrationVerdict
  events: { role: CreditRole; event: CreditEvent; delta: number }[]
  orderOutcome: 'CANCELLED' | 'COMPLETED' | 'UNCHANGED'
}

/**
 * 平台仲裁判定：把「责任方 + 原因」映射为唯一处置。
 * 这个是演示版的「系统判定」，替代人工工单（P2-02）。
 */
export const arbitrate = (input: ArbitrationInput): ArbitrationResult => {
  const { order, responsible, reason, note, now } = input
  const reasonLabel = ARBITRATION_REASON_LABEL[reason]
  const compensationDefault =
    reason === 'not_received' || reason === 'lost' || reason === 'wrong_address'
      ? order.bounty
      : 0
  const compensation = input.compensation === undefined ? compensationDefault : input.compensation

  if (responsible === 'RUNNER') {
    const event = RUNNER_EVENT_BY_REASON[reason]
    const delta = creditEventRule('runner', event)?.delta ?? 0
    const deltaEvent = { role: 'runner' as CreditRole, event, delta }
    const verdict = buildVerdict({
      order,
      responsible,
      deltaPoster: 0,
      deltaRunner: delta,
      events: [deltaEvent],
      basis: [
        `仲裁依据：${reasonLabel}，责任方为跑腿员`,
        `用户陈述：${note}`,
        order.deliveredAt ? `送达打卡 ${fmt(order.deliveredAt)}` : '无送达打卡记录'
      ],
      compensation,
      orderOutcome: 'CANCELLED',
      warnings: compensation > 0 ? [`托管悬赏 ${compensation} 元原路退还发单方`] : []
    })
    return {
      verdict,
      events: [{ role: 'poster', event: 'no_fault_cancel', delta: 0 }, deltaEvent],
      orderOutcome: 'CANCELLED'
    }
  }

  if (responsible === 'POSTER') {
    const posterDelta = creditEventRule('poster', 'poster_info_fault')?.delta ?? -2
    const verdict = buildVerdict({
      order,
      responsible,
      deltaPoster: posterDelta,
      deltaRunner: 0,
      events: [{ role: 'poster', event: 'poster_info_fault', delta: posterDelta }],
      basis: [
        `仲裁依据：${reasonLabel}，责任方为发单方`,
        `用户陈述：${note}`
      ],
      compensation,
      orderOutcome: 'CANCELLED'
    })
    return {
      verdict,
      events: [
        { role: 'poster', event: 'poster_info_fault', delta: posterDelta },
        { role: 'runner', event: 'no_fault_cancel', delta: 0 }
      ],
      orderOutcome: 'CANCELLED'
    }
  }

  if (responsible === 'NONE') {
    const verdict = buildVerdict({
      order,
      responsible,
      deltaPoster: 0,
      deltaRunner: 0,
      events: [],
      basis: [`仲裁依据：${reasonLabel}，双方均无有效证据`, `用户陈述：${note}`],
      compensation,
      orderOutcome: 'CANCELLED',
      warnings: ['双方各记一条 0 分流水']
    })
    return {
      verdict,
      events: [
        { role: 'poster', event: 'no_fault_cancel', delta: 0 },
        { role: 'runner', event: 'no_fault_cancel', delta: 0 }
      ],
      orderOutcome: 'CANCELLED'
    }
  }

  // PENDING_REVIEW / NEEDS_REVIEW：不扣分、不改阶段
  const verdict = buildVerdict({
    order,
    responsible,
    deltaPoster: 0,
    deltaRunner: 0,
    events: [],
    basis: [
      `仲裁依据：${reasonLabel}，证据不足暂不扣分`,
      `用户陈述：${note}`,
      `当前时间 ${fmt(now)}`
    ],
    compensation: 0,
    orderOutcome: 'UNCHANGED',
    needsReview: true,
    warnings: ['需要人工复核，本次不扣分']
  })
  return { verdict, events: [], orderOutcome: 'UNCHANGED' }
}

/** 三段式文本，便于直接渲染到仲裁卡片 */
export const verdictToText = (verdict: ArbitrationVerdict) =>
  [
    `【责任归属】${verdict.liability.replace(/^责任归属：/, '')}`,
    `【依据】${verdict.basis.join('；')}`,
    `【处置】赔付 ${verdict.disposition.compensation} 元，发单方 ${
      verdict.disposition.posterDelta >= 0 ? '+' : ''
    }${verdict.disposition.posterDelta}，跑腿员 ${
      verdict.disposition.runnerDelta >= 0 ? '+' : ''
    }${verdict.disposition.runnerDelta}${verdict.disposition.warnings.length ? '；' + verdict.disposition.warnings.join('；') : ''}`
  ].join('\n')

/** 申诉窗口截止时间：取消发生时间或送达时间 + 24h */
export const appealDeadlineOf = (order: ErrandOrder): number | undefined => {
  const at =
    order.stage === 'DONE'
      ? order.completedAt || order.confirmedAt
      : order.cancelledAt || order.deliveredAt
  return at === undefined ? undefined : at + APPEAL_WINDOW_HOURS * 3600000
}

/** 疑似恶意评价的申诉截止时间（挂起后 24h 内） */
export const ratingHoldDeadlineOf = (order: ErrandOrder): number | undefined =>
  order.ratingHold ? order.ratingHold.createdAt + APPEAL_WINDOW_HOURS * 3600000 : undefined

export interface AppealEligibility {
  ok: boolean
  code?: 'APPEAL_WINDOW_CLOSED' | 'APPEAL_ALREADY_SUBMITTED' | 'APPEAL_NOT_ALLOWED' | 'NOT_PARTICIPANT'
  message: string
  deadlineAt?: number
  remainingMinutes?: number
}

/** 前端「申诉」入口的可用性判定 */
export const checkAppealEligibility = (
  state: ErrandState,
  orderId: string,
  role: PartyId,
  now: number,
  userId?: string
): AppealEligibility => {
  const order = state.orders.find((o) => o.id === orderId)
  if (!order) return { ok: false, code: 'APPEAL_NOT_ALLOWED', message: '订单不存在或已被重置' }
  const expectedUserId = role === 'poster' ? order.posterId : order.runnerId
  if (!expectedUserId || (userId !== undefined && userId !== expectedUserId)) {
    return { ok: false, code: 'NOT_PARTICIPANT', message: '你不是该订单的参与方，无法申诉' }
  }
  if (state.appeals.some((a) => a.orderId === orderId && a.role === role)) {
    return {
      ok: false,
      code: 'APPEAL_ALREADY_SUBMITTED',
      message: '该订单你已申诉过，仅可申诉 1 次'
    }
  }

  // 疑似恶意评价：被评方可在挂起后 24h 内申诉（含已完成订单）
  const hold = order.ratingHold
  const ratingAppeal = !!hold && hold.status === 'HELD' && hold.targetRole === role
  const negativeLedger = state.credit.ledger.filter(
    (e) => e.orderId === orderId && e.role === role && e.appliedDelta < 0 && e.status !== 'reversed'
  )
  // 只有扣分流水可申诉；正向加分（完成、准时、好评）不可申诉
  if (!ratingAppeal && order.stage !== 'CONFIRMING' && negativeLedger.length === 0) {
    return {
      ok: false,
      code: 'APPEAL_NOT_ALLOWED',
      message: '该订单没有可申诉的扣分记录（正向加分不可申诉）'
    }
  }
  const deadline = ratingAppeal ? ratingHoldDeadlineOf(order) : appealDeadlineOf(order)
  const appealable =
    ratingAppeal ||
    order.stage === 'CANCELLED' ||
    (order.stage === 'CONFIRMING' && !!order.anomaly) ||
    order.stage === 'DONE'
  if (!appealable) {
    return {
      ok: false,
      code: 'APPEAL_NOT_ALLOWED',
      message: '当前订单不可申诉（仅已取消、未收到争议或已完成 24 小时内的订单可申诉）'
    }
  }
  if (deadline === undefined) {
    return { ok: false, code: 'APPEAL_NOT_ALLOWED', message: '缺少申诉起算时间' }
  }
  if (now > deadline) {
    return {
      ok: false,
      code: 'APPEAL_WINDOW_CLOSED',
      message: '已超过 24 小时申诉时限，无法申诉',
      deadlineAt: deadline
    }
  }
  return {
    ok: true,
    message: ratingAppeal
      ? `可在 ${fmt(deadline)} 前对疑似恶意评价申诉 1 次`
      : `可在 ${fmt(deadline)} 前申诉 1 次`,
    deadlineAt: deadline,
    remainingMinutes: Math.max(0, Math.round((deadline - now) / 60000))
  }
}

const toEvidence = (
  order: ErrandOrder,
  role: PartyId,
  list: CancelEvidenceInput[] = []
): OrderEvidence[] =>
  list.map((e, i) => ({
    id: uid(`ev_appeal_${i}`),
    kind: e.kind,
    note: e.note,
    url: e.url,
    placeholder: true,
    at: Date.now(),
    by: role
  }))

export interface OpenAppealInput {
  orderId: string
  role: PartyId
  reasonCode: string
  reasonText: string
  evidence?: CancelEvidenceInput[]
  now: number
}

export interface OpenAppealData {
  appeal: AppealRecord
  ledgerIds: string[]
  state: ErrandState
}

/** 提交申诉：校验窗口、次数、理由长度与证据张数，并把扣分流水置为「申诉中」 */
export const openAppeal = (
  state: ErrandState,
  input: OpenAppealInput
): RuleResult<OpenAppealData> => {
  const eligibility = checkAppealEligibility(state, input.orderId, input.role, input.now)
  if (!eligibility.ok) {
    return fail(eligibility.code as Exclude<RuleErrorCode, 'OK'>, {}, { message: eligibility.message })
  }
  if ((input.reasonText || '').trim().length < 15) {
    return fail('EVIDENCE_REQUIRED', { message: '申诉理由至少 15 字，写清事实与诉求' })
  }
  const evidence = toEvidence(
    state.orders.find((o) => o.id === input.orderId) as ErrandOrder,
    input.role,
    input.evidence
  )
  const images = evidence.length
  if (images < 1 || images > 3) {
    return fail('EVIDENCE_REQUIRED', { message: '申诉需上传 1—3 张证据图片' })
  }

  const order = state.orders.find((o) => o.id === input.orderId) as ErrandOrder
  const role: CreditRole = input.role
  const hold = order.ratingHold
  const isRatingAppeal = !!hold && hold.status === 'HELD' && hold.targetRole === role
  // 只允许申诉该身份下的扣分流水，正向加分永不进入申诉范围
  const ledgerIds = isRatingAppeal
    ? []
    : state.credit.ledger
        .filter(
          (e) =>
            e.orderId === order.id &&
            e.role === role &&
            e.appliedDelta < 0 &&
            e.status !== 'reversed'
        )
        .map((e) => e.id)

  const deadline = isRatingAppeal
    ? (ratingHoldDeadlineOf(order) as number)
    : (appealDeadlineOf(order) as number)
  const appeal: AppealRecord = {
    id: uid('ap'),
    orderId: order.id,
    orderNo: order.no,
    role,
    reasonCode: (input.reasonCode || 'other') as AppealRecord['reasonCode'],
    reasonText: input.reasonText.trim(),
    evidence,
    status: 'PENDING',
    kind: isRatingAppeal ? 'rating' : 'cancellation',
    ledgerIds,
    createdAt: input.now,
    deadlineAt: deadline
  }
  markPendingAppeal(state.credit, ledgerIds)
  state.appeals = [appeal, ...state.appeals]
  order.timeline = [
    ...order.timeline,
    {
      id: uid('tl'),
      at: input.now,
      stage: order.stage,
      title: isRatingAppeal ? '对疑似恶意评价提交申诉' : '提交申诉',
      actor: role === 'poster' ? order.posterName : order.runnerName || '跑腿员',
      detail: `${CANCEL_REASON_LABEL[appeal.reasonCode]} · 待平台判定`,
      tone: 'warn'
    }
  ]
  return ok(
    { appeal, ledgerIds, state },
    isRatingAppeal
      ? '申诉已提交，疑似恶意评价仍挂起，判定成立后撤销'
      : '申诉已提交，扣分先保持生效，判定成立后冲正'
  )
}

export interface ResolveAppealInput {
  appealId: string
  upheld: boolean
  resolution: string
  now: number
}

export interface ResolveAppealData {
  appeal: AppealRecord
  reversed: number
  scoreAfter: number
  state: ErrandState
}

/** 处理申诉：成立 → 冲正；驳回 → 维持原判 */
export const resolveAppeal = (
  state: ErrandState,
  input: ResolveAppealInput
): RuleResult<ResolveAppealData> => {
  const appeal = state.appeals.find((a) => a.id === input.appealId)
  if (!appeal) return fail('ORDER_NOT_FOUND', {}, { appealId: input.appealId })
  if (appeal.status !== 'PENDING') {
    return fail('APPEAL_NOT_PENDING', {}, { status: appeal.status })
  }
  const order = state.orders.find((o) => o.id === appeal.orderId)
  if (!order) return fail('ORDER_NOT_FOUND', {}, { orderId: appeal.orderId })

  let reversed = 0
  if (appeal.kind === 'rating') {
    const hold = order.ratingHold
    if (hold && hold.status === 'HELD') {
      if (input.upheld) {
        // 申诉成立 → 认定恶意差评，撤销、不计分
        hold.status = 'REVOKED'
      } else {
        // 申诉驳回 → 差评有效，补扣 −2
        hold.status = 'CONFIRMED'
        const targetId = hold.targetRole === 'runner' ? order.runnerId : order.posterId
        if (targetId) {
          const event: CreditEvent =
            hold.targetRole === 'runner' ? 'review_bad' : 'review_bad_poster'
          const res = grantCredit(state.credit, {
            userId: targetId,
            userName: hold.targetRole === 'runner' ? order.runnerName : order.posterName,
            role: hold.targetRole,
            event,
            orderId: order.id,
            orderNo: order.no,
            now: input.now,
            note: input.resolution
          })
          if (res.ok) hold.ledgerIds = [...hold.ledgerIds, res.data.entry.id]
        }
      }
      hold.resolvedAt = input.now
      hold.note = input.resolution
      order.ratingHold = hold
    }
  } else if (input.upheld) {
    appeal.ledgerIds.forEach((id) => {
      const original = state.credit.ledger.find((e) => e.id === id)
      // 双保险：只冲正扣分流水
      if (!original || original.appliedDelta >= 0) return
      const result = reverseLedger(state.credit, {
        ledgerId: id,
        now: input.now,
        reason: `申诉成立：${input.resolution}`
      })
      if (result.ok && result.data.applied !== 0) reversed += 1
    })
  } else {
    markAppealRejected(state.credit, appeal.ledgerIds)
  }

  appeal.status = input.upheld ? 'UPHELD' : 'REJECTED'
  appeal.resolvedAt = input.now
  appeal.resolution = input.resolution
  const scoreAfter =
    appeal.role === 'poster'
      ? getScore(state.credit, order.posterId, 'poster')
      : getScore(state.credit, order.runnerId || '', 'runner')

  order.timeline = [
    ...order.timeline,
    {
      id: uid('tl'),
      at: input.now,
      stage: order.stage,
      title: input.upheld ? '申诉成立，信用已冲正' : '申诉驳回',
      actor: '平台仲裁',
      detail: input.resolution,
      tone: input.upheld ? 'success' : 'danger'
    }
  ]
  state.appeals = state.appeals.map((a) => (a.id === appeal.id ? appeal : a))
  return ok(
    { appeal, reversed, scoreAfter, state },
    input.upheld ? '申诉成立，已生成冲正流水' : '申诉驳回，维持原判'
  )
}

/** 申诉状态中文文案 */
export const APPEAL_STATUS_LABEL: Record<AppealRecord['status'], string> = {
  PENDING: '申诉中',
  UPHELD: '已冲正',
  REJECTED: '申诉驳回'
}

/** 给前端渲染「责任方 + 处分」的一句话摘要 */
export const verdictSummary = (verdict: ArbitrationVerdict) =>
  `${verdict.liability} · 扣分 发单方 ${verdict.disposition.posterDelta} / 跑腿员 ${
    verdict.disposition.runnerDelta
  } · 赔付 ${verdict.disposition.compensation} 元`

export const creditsBaseline = INITIAL_CREDIT
