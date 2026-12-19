/**
 * 订单领域操作：发布 / 原子接单 / 履约流转 / 确认收货 / 取消 / 评价 / 异常与仲裁
 * 约定：所有入参 state 不会被修改，函数内部克隆后返回新 state。
 */
import type {
  AcceptOrderInput,
  AnomalyKind,
  CancelOrderInput,
  CancellationRecord,
  CreditEvent,
  CreditRole,
  ErrandOrder,
  ErrandState,
  OrderAction,
  OrderEvidence,
  OrderGoodsItem,
  OrderStage,
  PublishOrderInput,
  Rating
} from './types'
import {
  ANOMALY_META,
  AUTO_CANCEL_TEXT,
  AUTO_CONFIRM_HOURS,
  CANCELLATION_EVIDENCE,
  CANCEL_REASON_LABEL,
  DISPUTE_ESCALATE_HOURS,
  ERRAND_STATE_VERSION,
  ERRAND_TYPE_META,
  RUNNER_TIMEOUT_GRACE_MINUTES,
  STAGE_LABEL
} from './constants'
import { fail, ok, replay, type RuleErrorCode, type RuleResult } from './codes'
import {
  applyTransition,
  isAutoConfirmDue,
  pushTimeline,
  rejectTransition
} from './state-machine'
import {
  computePromisedDeliverAt,
  checkRunnerCredit,
  isSuspiciousRating,
  validateCreditRequirement,
  validateOrderDraft
} from './validation'
import { ensureUser, getScore, grantCredit, reverseLedger } from './credit'
import {
  buildVerdict,
  checkCancelEvidence,
  decideCancellation,
  type CancelDecision
} from './cancellation'
import { arbitrate, type ArbitrationReason } from './arbitration'
import { ANOMALY_STAGE_MAP } from './state-machine'

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v))

const uid = (prefix: string) =>
  `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`

const makeOrderNo = () => {
  const d = new Date()
  const stamp = `${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}${String(
    d.getDate()
  ).padStart(2, '0')}`
  return `CE${stamp}${String(Math.floor(Math.random() * 9000) + 1000)}`
}

export const createEmptyState = (): ErrandState => ({
  version: ERRAND_STATE_VERSION,
  orders: [],
  cancellations: [],
  appeals: [],
  credit: { users: {}, ledger: [] },
  revision: 0
})

export const getOrderById = (state: ErrandState, orderId: string) =>
  state.orders.find((o) => o.id === orderId)

export const getRunnerCredit = (state: ErrandState, runnerId: string) =>
  getScore(state.credit, runnerId, 'runner')

export const getPosterCredit = (state: ErrandState, posterId: string) =>
  getScore(state.credit, posterId, 'poster')

const mockDistance = (order: Pick<ErrandOrder, 'pickup' | 'dropoff'>, bounty: number) => {
  if (order.pickup.lat === undefined || order.dropoff.lat === undefined) return undefined
  const toRad = (v: number) => (v * Math.PI) / 180
  const dLat = toRad((order.dropoff.lat as number) - (order.pickup.lat as number))
  const dLng = toRad((order.dropoff.lng as number) - (order.pickup.lng as number))
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(order.pickup.lat as number)) *
      Math.cos(toRad(order.dropoff.lat as number)) *
      Math.sin(dLng / 2) ** 2
  const total = Math.round(2 * 6371 * Math.asin(Math.sqrt(a)) * 10) / 10
  return { pickup: Math.round(total * 0.3 * 10) / 10 + Math.min(1, bounty / 100), total }
}

/** 发布订单（发布侧校验：类型、金额、时限、22:00、信用门槛） */
export const publishOrder = (
  state: ErrandState,
  input: PublishOrderInput,
  now: number
): RuleResult<{ state: ErrandState; order: ErrandOrder }> => {
  const validation = validateOrderDraft(
    { ...input, posterId: input.posterId, posterName: input.posterName },
    now
  )
  if (!validation.ok) {
    return fail(validation.errors[0].code as Exclude<RuleErrorCode, 'OK'>, {}, {
      errors: validation.errors,
      flags: validation.flags
    })
  }
  const promised = computePromisedDeliverAt(input, now)
  if (!promised.ok) return promised as RuleResult<never>

  const next = clone(state)
  ensureUser(next.credit, input.posterId, input.posterName)
  const type = validation.normalized.type as ErrandOrder['type']
  const order: ErrandOrder = {
    id: uid('ord'),
    no: makeOrderNo(),
    type,
    title: input.title.trim(),
    desc: (input.desc || '').trim(),
    pickup: {
      address: input.pickup.address.trim(),
      note: input.pickup.note,
      lat: input.pickup.lat,
      lng: input.pickup.lng
    },
    dropoff: {
      address: input.dropoff.address.trim(),
      lat: input.dropoff.lat,
      lng: input.dropoff.lng
    },
    posterId: input.posterId,
    posterName: input.posterName,
    bounty: input.bounty,
    creditRequirement: validation.normalized.creditRequirement,
    stage: 'OPEN',
    createdAt: now,
    promisedDeliverAt: promised.data,
    /** 发布即托管悬赏（演示版仅状态流转），自动取消时原路退回 */
    escrow: { status: 'held', amount: input.bounty, heldAt: now },
    goods: input.goods as OrderGoodsItem[] | undefined,
    estimatedGoodsPrice: input.estimatedGoodsPrice,
    evidence: [],
    timeline: [],
    system: {
      createdAt: now,
      promisedDeliverAt: promised.data,
      overdueMinutes: 0,
      statusLog: [],
      gpsTrail:
        input.pickup.lat !== undefined && input.pickup.lng !== undefined
          ? [{ at: now, lat: input.pickup.lat, lng: input.pickup.lng }]
          : []
    },
    source: input.source || 'user',
    revision: 1
  }
  order.distanceKm = mockDistance(order, order.bounty)
  order.timeline = [
    {
      id: uid('tl'),
      at: now,
      stage: 'OPEN',
      title: '发布需求',
      actor: input.posterName,
      detail: `${ERRAND_TYPE_META[type].label} · 悬赏 ${input.bounty} 元 · 承诺送达 ${new Date(
        promised.data
      ).toLocaleString('zh-CN', { hour12: false })}`,
      tone: 'normal'
    }
  ]
  next.orders = [order, ...next.orders]
  next.revision += 1
  return ok({ state: next, order }, '需求已发布，等待跑腿员接单')
}

/**
 * 原子接单：同一订单只允许一个跑腿员成功；相同幂等键重复提交返回首次结果。
 * expectedRevision 用于模拟乐观锁 CAS：并发请求只有一个能匹配版本号。
 */
export const acceptOrder = (
  state: ErrandState,
  input: AcceptOrderInput
): RuleResult<{ state: ErrandState; order: ErrandOrder; replayed: boolean }> => {
  const next = clone(state)
  const order = getOrderById(next, input.orderId)
  if (!order) return fail('ORDER_NOT_FOUND', {}, { orderId: input.orderId })

  if (
    input.idempotencyKey &&
    order.acceptedIdempotencyKey === input.idempotencyKey &&
    order.runnerId === input.runnerId
  ) {
    return replay({ state, order, replayed: true }, '接单成功（重复请求已幂等返回）')
  }

  if (input.expectedRevision !== undefined && order.revision !== input.expectedRevision) {
    return fail('STALE_STATE', {}, {
      expectedRevision: input.expectedRevision,
      currentRevision: order.revision
    })
  }

  if (order.stage !== 'OPEN') {
    if (order.runnerId) {
      return fail('ORDER_TAKEN', { runnerName: order.runnerName }, {
        orderId: order.id,
        runnerId: order.runnerId
      })
    }
    return fail('ORDER_NOT_OPEN', { currentStageLabel: STAGE_LABEL[order.stage] })
  }

  if (order.posterId === input.runnerId) {
    return fail('SELF_CONTRACT')
  }
  if (input.runnerFrozen) {
    return fail('CREDIT_FROZEN')
  }
  const hour = new Date(input.now).getHours()
  if (hour >= 22 || hour < 7) {
    return fail('NIGHT_CUTOFF')
  }
  if (input.now > order.promisedDeliverAt) {
    return fail('DEADLINE_EXPIRED')
  }

  const score = getScore(next.credit, input.runnerId, 'runner')
  const creditCheck = checkRunnerCredit(order, score)
  if (!creditCheck.ok) {
    return fail('CREDIT_TOO_LOW', {
      requirement: creditCheck.requirement,
      current: creditCheck.current,
      shortfall: creditCheck.shortfall
    }, { creditHint: creditCheck.hint })
  }

  ensureUser(next.credit, input.runnerId, input.runnerName)
  const applied = applyTransition(order, 'runner_accept', 'runner', input.now, {
    actorName: input.runnerName,
    detail: '请在承诺时间内取件并送达'
  })
  if (!applied.ok) return applied as RuleResult<never>
  order.runnerId = input.runnerId
  order.runnerName = input.runnerName
  order.acceptedIdempotencyKey = input.idempotencyKey
  order.acceptedAt = input.now
  order.system.acceptedAt = input.now
  next.revision += 1
  return ok({ state: next, order, replayed: false }, '接单成功，请尽快取件')
}

const ensureRunner = (order: ErrandOrder, runnerId: string): RuleResult<never> | null =>
  order.runnerId === runnerId ? null : fail('NOT_PARTICIPANT', {}, { runnerId })

const defaultPickupEvidence = (order: ErrandOrder, runnerId: string, now: number): OrderEvidence => ({
  id: uid('ev'),
  kind: 'pickup',
  note: `取件留证 · ${order.pickup.address}`,
  placeholder: true,
  at: now,
  by: 'runner'
})

export const pickOrder = (
  state: ErrandState,
  input: { orderId: string; runnerId: string; now: number; evidence?: { note: string; url?: string } }
): RuleResult<{ state: ErrandState; order: ErrandOrder }> => {
  const next = clone(state)
  const order = getOrderById(next, input.orderId)
  if (!order) return fail('ORDER_NOT_FOUND')
  const notRunner = ensureRunner(order, input.runnerId)
  if (notRunner) return notRunner
  if (order.stage !== 'ACCEPTED') {
    return rejectTransition(order.stage, 'runner_pick', 'runner') as RuleResult<never>
  }
  const applied = applyTransition(order, 'runner_pick', 'runner', input.now, {
    actorName: order.runnerName,
    detail: '取件照片已上传，可开始配送',
    tone: 'success'
  })
  if (!applied.ok) return applied as RuleResult<never>
  order.evidence = [
    ...order.evidence,
    input.evidence
      ? {
          id: uid('ev'),
          kind: 'pickup',
          note: input.evidence.note,
          url: input.evidence.url,
          placeholder: true,
          at: input.now,
          by: 'runner'
        }
      : defaultPickupEvidence(order, input.runnerId, input.now)
  ]
  next.revision += 1
  return ok({ state: next, order }, '取件成功，照片已留证')
}

export const startDelivery = (
  state: ErrandState,
  input: { orderId: string; runnerId: string; now: number }
): RuleResult<{ state: ErrandState; order: ErrandOrder }> => {
  const next = clone(state)
  const order = getOrderById(next, input.orderId)
  if (!order) return fail('ORDER_NOT_FOUND')
  const notRunner = ensureRunner(order, input.runnerId)
  if (notRunner) return notRunner
  if (order.stage !== 'PICKED') {
    return rejectTransition(order.stage, 'runner_start_delivery', 'runner') as RuleResult<never>
  }
  const applied = applyTransition(order, 'runner_start_delivery', 'runner', input.now, {
    actorName: order.runnerName,
    detail: `目的地：${order.dropoff.address}`
  })
  if (!applied.ok) return applied as RuleResult<never>
  next.revision += 1
  return ok({ state: next, order }, '已开始配送')
}

/** 送达：必须上传送达照片；送达 ≠ 完成，自动进入「待确认」 */
export const markDelivered = (
  state: ErrandState,
  input: {
    orderId: string
    runnerId: string
    now: number
    evidence?: { kind?: OrderEvidence['kind']; note: string; url?: string }
  }
): RuleResult<{ state: ErrandState; order: ErrandOrder }> => {
  const next = clone(state)
  const order = getOrderById(next, input.orderId)
  if (!order) return fail('ORDER_NOT_FOUND')
  const notRunner = ensureRunner(order, input.runnerId)
  if (notRunner) return notRunner
  if (order.stage !== 'DELIVERING') {
    return rejectTransition(order.stage, 'runner_delivered', 'runner') as RuleResult<never>
  }
  const deliveryEvidence = input.evidence
    ? {
        id: uid('ev'),
        kind: input.evidence.kind || ('delivery' as const),
        note: input.evidence.note,
        url: input.evidence.url,
        placeholder: true,
        at: input.now,
        by: 'runner' as const
      }
    : null
  const hasEvidence =
    !!deliveryEvidence ||
    order.evidence.some((e) => e.kind === 'delivery' || e.kind === 'handover')
  if (!hasEvidence) {
    return fail('EVIDENCE_REQUIRED', {
      message: '证据不足：请先上传送达照片（需拍到门牌或交接点）'
    })
  }
  if (deliveryEvidence) order.evidence = [...order.evidence, deliveryEvidence]

  const applied = applyTransition(order, 'runner_delivered', 'runner', input.now, {
    actorName: order.runnerName,
    detail: '已上传送达照片，等待发单方确认收货',
    tone: 'success'
  })
  if (!applied.ok) return applied as RuleResult<never>

  if (input.now > order.promisedDeliverAt) {
    order.lateMinutes = Math.round((input.now - order.promisedDeliverAt) / 60000)
    order.system.overdueMinutes = order.lateMinutes
  }
  const pending = applyTransition(order, 'system_pending_confirm', 'system', input.now, {
    detail: `${AUTO_CONFIRM_HOURS} 小时内未确认将自动完成`,
    tone: 'warn'
  })
  if (!pending.ok) return pending as RuleResult<never>
  next.revision += 1
  return ok({ state: next, order }, '已送达，等待发单方确认收货')
}

/** 结算「完成」相关信用：跑腿员 +2、准时 +1 或超时 −1；发单方 24h 内主动确认 +1 */
const settleDone = (
  next: ErrandState,
  order: ErrandOrder,
  now: number,
  auto: boolean
): { state: ErrandState; ledgerIds: string[] } => {
  const ledgerIds: string[] = []
  const runnerId = order.runnerId
  if (runnerId) {
    const doneRes = grantCredit(next.credit, {
      userId: runnerId,
      userName: order.runnerName,
      role: 'runner',
      event: 'order_done',
      orderId: order.id,
      orderNo: order.no,
      now,
      note: auto ? '超时自动确认完成' : '发单方确认收货完成'
    })
    if (doneRes.ok) ledgerIds.push(doneRes.data.entry.id)
    const onTime = order.deliveredAt !== undefined && order.deliveredAt <= order.promisedDeliverAt
    const timeEvent: CreditEvent = onTime ? 'on_time_bonus' : 'late_done'
    const timeRes = grantCredit(next.credit, {
      userId: runnerId,
      userName: order.runnerName,
      role: 'runner',
      event: timeEvent,
      orderId: order.id,
      orderNo: order.no,
      now,
      note: onTime ? '送达时间未超过承诺时间' : `超时 ${order.lateMinutes || 0} 分钟完成`
    })
    if (timeRes.ok) ledgerIds.push(timeRes.data.entry.id)
  }
  if (!auto) {
    const within24h =
      order.deliveredAt !== undefined && now - order.deliveredAt <= AUTO_CONFIRM_HOURS * 3600000
    if (within24h) {
      const posterRes = grantCredit(next.credit, {
        userId: order.posterId,
        userName: order.posterName,
        role: 'poster',
        event: 'confirm_on_time',
        orderId: order.id,
        orderNo: order.no,
        now,
        note: '送达后 24 小时内主动确认收货'
      })
      if (posterRes.ok) ledgerIds.push(posterRes.data.entry.id)
    }
  }
  order.escrow = {
    status: 'settled',
    amount: order.escrow?.amount ?? order.bounty,
    heldAt: order.escrow?.heldAt ?? order.createdAt,
    settledAt: now
  }
  return { state: next, ledgerIds }
}

/** 悬赏托管退回（R-12 / 人工取消）：取消落位时调用一次，状态置 refunded */
const refundEscrow = (order: ErrandOrder, now: number) => ({
  status: 'refunded' as const,
  amount: order.escrow?.amount ?? order.bounty,
  heldAt: order.escrow?.heldAt ?? order.createdAt,
  refundedAt: now
})

/** 发单方确认收货：DELIVERED/CONFIRMING → DONE，并结算悬赏与信用 */
export const confirmOrder = (
  state: ErrandState,
  input: { orderId: string; posterId: string; now: number }
): RuleResult<{ state: ErrandState; order: ErrandOrder; ledgerIds: string[] }> => {
  const next = clone(state)
  const order = getOrderById(next, input.orderId)
  if (!order) return fail('ORDER_NOT_FOUND')
  if (order.posterId !== input.posterId) return fail('NOT_PARTICIPANT')
  if (order.stage === 'DELIVERED') {
    const pending = applyTransition(order, 'system_pending_confirm', 'system', input.now)
    if (!pending.ok) return pending as RuleResult<never>
  }
  if (order.stage !== 'CONFIRMING') {
    if (order.stage === 'DONE') {
      return fail('CONFIRM_NOT_ALLOWED', { message: '订单已完成，无需重复确认' })
    }
    return rejectTransition(order.stage, 'poster_confirm', 'poster') as RuleResult<never>
  }
  if (order.anomaly && order.anomaly.pending) {
    return fail('ANOMALY_PENDING', { message: '该订单有未处理争议，请先等待平台判定' })
  }
  const applied = applyTransition(order, 'poster_confirm', 'poster', input.now, {
    actorName: order.posterName,
    detail: `悬赏 ${order.bounty} 元已结算，双方可互相评价`,
    tone: 'success'
  })
  if (!applied.ok) return applied as RuleResult<never>
  const settled = settleDone(next, order, input.now, false)
  next.revision += 1
  return ok({ state: settled.state, order, ledgerIds: settled.ledgerIds }, '已确认收货，悬赏已结算')
}

/** 批量处理超过 24 小时未确认的订单（系统定时调用，前端可在进页时调用一次） */
export const autoConfirmDue = (
  state: ErrandState,
  now: number
): RuleResult<{ state: ErrandState; confirmed: string[]; ledgerIds: string[] }> => {
  // 争议中 / 申诉中的订单一律不自动确认，避免把未决异常单结算掉
  const hasPendingAppeal = (orderId: string) =>
    state.appeals.some((a) => a.orderId === orderId && a.status === 'PENDING')
  const due = state.orders.filter(
    (o) =>
      isAutoConfirmDue(o, now) &&
      !o.anomaly?.pending &&
      !(o.ratingHold && o.ratingHold.status === 'HELD') &&
      !hasPendingAppeal(o.id)
  )
  if (!due.length) {
    return ok({ state, confirmed: [], ledgerIds: [] }, '没有需要自动确认的订单')
  }
  const next = clone(state)
  const confirmed: string[] = []
  const ledgerIds: string[] = []
  due.forEach((origin) => {
    const order = getOrderById(next, origin.id) as ErrandOrder
    const applied = applyTransition(order, 'system_auto_confirm', 'system', now, {
      detail: `送达超过 ${AUTO_CONFIRM_HOURS} 小时未确认，系统自动完成`,
      tone: 'warn'
    })
    if (applied.ok) {
      confirmed.push(order.id)
      const settled = settleDone(next, order, now, true)
      ledgerIds.push(...settled.ledgerIds)
    }
  })
  next.revision += 1
  return ok({ state: next, confirmed, ledgerIds }, `已自动确认 ${confirmed.length} 单`)
}

const cancelActionOf = (
  stage: ErrandOrder['stage'],
  initiator: 'poster' | 'runner',
  mode: 'cancel' | 'anomaly'
): OrderAction => {
  if (mode === 'anomaly') return 'arbitration_cancel'
  if (initiator === 'poster') return 'poster_cancel'
  return 'runner_cancel'
}

export interface CancelOrderData {
  state: ErrandState
  order: ErrandOrder
  decision: CancelDecision
  record?: CancellationRecord
}

/**
 * 取消订单：权限 + 证据校验 → 附录 A 判责 → 写双方流水（非责任方记 0）→ 生成取消记录
 */
export const cancelOrder = (
  state: ErrandState,
  input: CancelOrderInput
): RuleResult<CancelOrderData> => {
  const next = clone(state)
  const order = getOrderById(next, input.orderId)
  if (!order) return fail('ORDER_NOT_FOUND')
  const mode = input.mode || 'cancel'
  if (mode === 'cancel') {
    if (input.initiator === 'runner' && !order.runnerId) {
      return fail('CANCEL_NOT_ALLOWED', { message: '待接单阶段没有跑腿员，跑腿员不可取消' })
    }
  }
  const decision = decideCancellation({
    order,
    initiator: input.initiator,
    reasonCode: input.reasonCode,
    reasonText: input.reasonText,
    evidence: input.evidence,
    now: input.now,
    mode,
    messageResponseGapMinutes: order.system.messageResponseGapMinutes,
    posterRecentAcceptedCancels: input.posterRecentAcceptedCancels
  })
  if (!decision.allowed) {
    return fail((decision.code || 'CANCEL_NOT_ALLOWED') as Exclude<RuleErrorCode, 'OK'>, {
      message: decision.message
    }, { decision })
  }

  const recordId = uid('cx')
  const ledgerIds: string[] = []
  // 跑腿员取消（ACCEPTED）会清空 runnerId，先留存用于写流水
  const ledgerRunnerId = order.runnerId
  const ledgerRunnerName = order.runnerName

  if (decision.orderOutcome === 'CANCELLED') {
    const action = cancelActionOf(order.stage, input.initiator, mode)
    const actor = mode === 'anomaly' ? 'system' : input.initiator
    const applied = applyTransition(order, action, actor, input.now, {
      actorName:
        mode === 'anomaly'
          ? '平台仲裁'
          : input.initiator === 'poster'
          ? order.posterName
          : order.runnerName,
      detail: `原因：${CANCEL_REASON_LABEL[decision.reasonCode as keyof typeof CANCEL_REASON_LABEL] || decision.reasonCode} · 责任方：${decision.responsible}`,
      tone: 'danger'
    })
    if (!applied.ok) return applied as RuleResult<never>
    order.cancelReason = decision.reasonCode as CancellationRecord['reasonCode']
    order.escrow = refundEscrow(order, input.now)
  } else if (decision.orderOutcome === 'OPEN') {
    const applied = applyTransition(order, 'runner_cancel', 'runner', input.now, {
      actorName: order.runnerName,
      detail: `原因：${CANCEL_REASON_LABEL[decision.reasonCode as keyof typeof CANCEL_REASON_LABEL] || decision.reasonCode} · 订单回到待接单`,
      tone: 'danger'
    })
    if (!applied.ok) return applied as RuleResult<never>
    order.runnerId = undefined
    order.runnerName = undefined
    order.acceptedAt = undefined
    order.acceptedIdempotencyKey = undefined
    order.system.acceptedAt = undefined
  }

  // 需要复核时不扣分、不写流水（A.2 规则 4 / 7 / 10）
  if (!decision.needsReview && decision.responsible !== 'PENDING_REVIEW') {
    decision.events.forEach((evt) => {
      const userId = evt.role === 'poster' ? order.posterId : ledgerRunnerId
      if (!userId) return
      const res = grantCredit(next.credit, {
        userId,
        userName: evt.role === 'poster' ? order.posterName : ledgerRunnerName,
        role: evt.role as CreditRole,
        event: evt.event,
        orderId: order.id,
        orderNo: order.no,
        now: input.now,
        reasonCode: decision.reasonCode as CancellationRecord['reasonCode'],
        evidenceRef: decision.ruleRefs.join(','),
        note: `${decision.reasonLabel} · ${decision.responsible}`
      })
      if (res.ok) ledgerIds.push(res.data.entry.id)
    })
  }

  if (decision.needsReview || decision.responsible === 'PENDING_REVIEW') {
    order.anomaly = {
      kind: (input.reasonCode === 'item_issue' ? 'damaged' : 'disputed') as AnomalyKind,
      raisedBy: input.initiator,
      claim: input.reasonText || decision.reasonLabel,
      at: input.now,
      evidence: [],
      pending: true
    }
  }

  const record: CancellationRecord = {
    id: recordId,
    orderId: order.id,
    orderNo: order.no,
    stageAtCancel: decision.stageAtCancel,
    initiator: input.initiator,
    reasonCode: decision.reasonCode as CancellationRecord['reasonCode'],
    reasonText: input.reasonText || '',
    evidence: (input.evidence || []).map((e, i) => ({
      id: uid(`ev_cx_${i}`),
      kind: e.kind,
      note: e.note,
      url: e.url,
      placeholder: true,
      at: input.now,
      by: input.initiator
    })),
    responsible: decision.responsible,
    deltaPoster: decision.deltaPoster,
    deltaRunner: decision.deltaRunner,
    ruleRefs: decision.ruleRefs,
    verdict: decision.verdict,
    ledgerIds,
    appealDeadlineAt: input.now + 24 * 3600000,
    createdAt: input.now,
    orderOutcome:
      decision.orderOutcome === 'CANCELLED'
        ? 'CANCELLED'
        : decision.orderOutcome === 'OPEN'
        ? 'OPEN'
        : order.stage
  }
  order.cancellation = record
  next.cancellations = [record, ...next.cancellations]
  next.revision += 1
  return ok(
    { state: next, order, decision, record },
    decision.orderOutcome === 'OPEN'
      ? `跑腿员已取消，订单回到待接单（跑腿员 ${decision.deltaRunner} 分）`
      : `订单已取消，责任方：${decision.responsible}`
  )
}

export interface AutoCancelData {
  state: ErrandState
  /** 本次新结算的订单 id；幂等重复调用返回空数组 */
  cancelled: string[]
  ledgerIds: string[]
  records: CancellationRecord[]
}

/**
 * R-12 到期无人接单自动取消：
 * - 只处理 `OPEN` 且 `now >= promisedDeliverAt` 的订单；已接单及之后永不触发（超时走 R-07 判定）；
 * - 幂等：落位 `CANCELLED` 后不再命中，重复调用不再写流水、不再退回托管；
 * - 双方各写一条 `delta = 0` 的 `auto_cancel_no_runner` 流水，不计取消率；
 * - 取消记录 `stageAtCancel = OPEN`，不会进入 A.2-9「ACCEPTED 阶段取消」计数。
 */
export const autoCancelExpiredOrders = (
  state: ErrandState,
  now: number
): RuleResult<AutoCancelData> => {
  const due = state.orders.filter(
    (o) => o.stage === 'OPEN' && Number.isFinite(o.promisedDeliverAt) && now >= o.promisedDeliverAt
  )
  if (!due.length) {
    return ok({ state, cancelled: [], ledgerIds: [], records: [] }, '没有超时无人接单的订单')
  }

  const next = clone(state)
  const cancelled: string[] = []
  const ledgerIds: string[] = []
  const records: CancellationRecord[] = []

  due.forEach((origin) => {
    const order = getOrderById(next, origin.id) as ErrandOrder
    const applied = applyTransition(order, 'system_auto_cancel', 'system', now, {
      actorName: '系统',
      detail: `承诺送达时间已过仍无人接单，悬赏 ${order.bounty} 元已原路退回`,
      tone: 'danger'
    })
    if (!applied.ok) return
    order.cancelReason = 'no_runner_timeout'
    order.escrow = refundEscrow(order, now)

    // 双方 0 分流水（仅审计，不参与分值求和）：发单方身份 + 跑腿员身份各一条
    const targets: { role: CreditRole; userId: string; userName?: string }[] = [
      { role: 'poster', userId: order.posterId, userName: order.posterName }
    ]
    targets.push({
      role: 'runner',
      userId: order.runnerId || order.posterId,
      userName: order.runnerName || order.posterName
    })
    const orderLedgerIds: string[] = []
    targets.forEach((target) => {
      const res = grantCredit(next.credit, {
        userId: target.userId,
        userName: target.userName,
        role: target.role,
        event: 'auto_cancel_no_runner',
        orderId: order.id,
        orderNo: order.no,
        now,
        reasonCode: 'no_runner_timeout',
        note: '超时无人接单，自动取消（0 分，不计取消率）'
      })
      if (res.ok) {
        orderLedgerIds.push(res.data.entry.id)
        ledgerIds.push(res.data.entry.id)
      }
    })

    const record: CancellationRecord = {
      id: uid('cx'),
      orderId: order.id,
      orderNo: order.no,
      stageAtCancel: 'OPEN',
      initiator: 'system',
      reasonCode: 'no_runner_timeout',
      reasonText: AUTO_CANCEL_TEXT.card,
      evidence: [],
      responsible: 'NONE',
      deltaPoster: 0,
      deltaRunner: 0,
      ruleRefs: ['规则 R-12：OPEN 到期无人接单，系统自动取消，双方 0 分，不计取消率'],
      verdict: buildVerdict({
        order,
        responsible: 'NONE',
        deltaPoster: 0,
        deltaRunner: 0,
        events: [],
        basis: ['规则 R-12：承诺送达时间已过仍无人接单，系统自动取消'],
        orderOutcome: 'CANCELLED'
      }),
      ledgerIds: orderLedgerIds,
      appealDeadlineAt: now + 24 * 3600000,
      createdAt: now,
      orderOutcome: 'CANCELLED'
    }
    order.cancellation = record
    next.cancellations = [record, ...next.cancellations]
    cancelled.push(order.id)
    records.push(record)
  })

  next.revision += 1
  return ok(
    { state: next, cancelled, ledgerIds, records },
    `已自动取消 ${cancelled.length} 单超时无人接单订单`
  )
}

export interface RateOrderInput {
  orderId: string
  by: 'poster' | 'runner'
  stars: number
  tags?: string[]
  comment?: string
  now: number
}

/** 评价：只改被评方对应身份，评价方恒为 0（R-10） */
export const rateOrder = (
  state: ErrandState,
  input: RateOrderInput
): RuleResult<{
  state: ErrandState
  order: ErrandOrder
  targetDelta: number
  selfDelta: number
  ratingHeld: boolean
}> => {
  const next = clone(state)
  const order = getOrderById(next, input.orderId)
  if (!order) return fail('ORDER_NOT_FOUND')
  if (order.stage !== 'DONE') return fail('RATING_NOT_ALLOWED')
  if (input.stars < 1 || input.stars > 5 || !Number.isInteger(input.stars)) {
    return fail('RATING_NOT_ALLOWED', { message: '星级需为 1—5 的整数' })
  }
  const isPoster = input.by === 'poster'
  if (isPoster ? order.ratingByPoster : order.ratingByRunner) {
    return fail('ALREADY_RATED')
  }
  const targetId = isPoster ? order.runnerId : order.posterId
  if (!targetId) return fail('NOT_PARTICIPANT', { message: '该订单没有对方可评价' })

  const rating: Rating = {
    stars: input.stars,
    tags: input.tags || [],
    comment: (input.comment || '').trim(),
    at: input.now,
    by: input.by
  }
  if (isPoster) order.ratingByPoster = rating
  else order.ratingByRunner = rating

  const good = input.stars >= 4
  const bad = input.stars <= 2
  // 疑似恶意评价：先挂起不计分，被评方可申诉（R-10 防刷）
  const suspicious = bad && isSuspiciousRating(input.stars, rating.tags, rating.comment)
  let targetEvent: CreditEvent | null = null
  if (isPoster) {
    if (good) targetEvent = 'review_good'
    else if (bad) targetEvent = 'review_bad'
  } else {
    if (good) targetEvent = 'order_done_poster'
    else if (bad) targetEvent = 'review_bad_poster'
  }
  if (suspicious) targetEvent = null

  let targetDelta = 0
  const targetRole: CreditRole = isPoster ? 'runner' : 'poster'
  if (targetEvent) {
    const res = grantCredit(next.credit, {
      userId: targetId,
      userName: isPoster ? order.runnerName : order.posterName,
      role: targetRole,
      event: targetEvent,
      orderId: order.id,
      orderNo: order.no,
      now: input.now,
      note: `${input.stars} 星评价`
    })
    if (res.ok) targetDelta = res.data.applied
  }
  const holdLedgerIds: string[] = []
  if (suspicious) {
    const holdRes = grantCredit(next.credit, {
      userId: targetId,
      userName: isPoster ? order.runnerName : order.posterName,
      role: targetRole,
      event: 'review_held',
      orderId: order.id,
      orderNo: order.no,
      now: input.now,
      note: '疑似恶意评价，暂不计分，等待申诉'
    })
    if (holdRes.ok) holdLedgerIds.push(holdRes.data.entry.id)
    order.ratingHold = {
      id: uid('rh'),
      status: 'HELD',
      stars: input.stars,
      by: input.by,
      targetRole,
      reason: '1—2 星且无标签、说明不足 8 字，系统判定疑似恶意评价',
      createdAt: input.now,
      ledgerIds: holdLedgerIds
    }
  }
  // 评价方自身恒为 0，仍写一条 0 流水便于审计
  const selfRole: CreditRole = isPoster ? 'poster' : 'runner'
  const selfId = isPoster ? order.posterId : order.runnerId || ''
  if (selfId) {
    grantCredit(next.credit, {
      userId: selfId,
      userName: isPoster ? order.posterName : order.runnerName,
      role: selfRole,
      event: 'review_given',
      orderId: order.id,
      orderNo: order.no,
      now: input.now,
      note: '评价方自身不加减分'
    })
  }
  pushTimeline(
    order,
    isPoster ? '发单方完成评价' : '跑腿员完成评价',
    isPoster ? order.posterName : order.runnerName || '跑腿员',
    input.now,
    `${input.stars} 星${rating.tags.length ? ' · ' + rating.tags.join('/') : ''}`,
    input.stars >= 4 ? 'success' : 'warn'
  )
  next.revision += 1
  return ok(
    { state: next, order, targetDelta, selfDelta: 0, ratingHeld: suspicious },
    suspicious
      ? '评价已提交，疑似恶意评价已挂起不计分，被评方可在 24 小时内申诉'
      : `评价已提交，对方信用 ${targetDelta >= 0 ? '+' : ''}${targetDelta}`
  )
}

export interface ResolveRatingHoldInput {
  orderId: string
  /** true = 认定为恶意评价（撤销、不计分）；false = 差评有效（补扣 −2） */
  malicious: boolean
  note: string
  now: number
}

/** 平台处理疑似恶意评价：认定恶意则不计分，确认差评则补扣分 */
export const resolveRatingHold = (
  state: ErrandState,
  input: ResolveRatingHoldInput
): RuleResult<{ state: ErrandState; order: ErrandOrder; ledgerIds: string[] }> => {
  const next = clone(state)
  const order = getOrderById(next, input.orderId)
  if (!order) return fail('ORDER_NOT_FOUND')
  const hold = order.ratingHold
  if (!hold || hold.status !== 'HELD') {
    return fail('APPEAL_NOT_PENDING', { message: '该订单没有待处理的疑似评价' })
  }
  const ledgerIds: string[] = []
  if (!input.malicious) {
    const targetId = hold.targetRole === 'runner' ? order.runnerId : order.posterId
    if (targetId) {
      const event: CreditEvent = hold.targetRole === 'runner' ? 'review_bad' : 'review_bad_poster'
      const res = grantCredit(next.credit, {
        userId: targetId,
        userName: hold.targetRole === 'runner' ? order.runnerName : order.posterName,
        role: hold.targetRole,
        event,
        orderId: order.id,
        orderNo: order.no,
        now: input.now,
        note: input.note || '差评经复核有效'
      })
      if (res.ok) ledgerIds.push(res.data.entry.id)
    }
    hold.status = 'CONFIRMED'
  } else {
    hold.status = 'REVOKED'
  }
  hold.resolvedAt = input.now
  hold.note = input.note
  hold.ledgerIds = [...hold.ledgerIds, ...ledgerIds]
  order.ratingHold = hold
  pushTimeline(
    order,
    input.malicious ? '疑似恶意评价已撤销' : '差评复核有效',
    '平台仲裁',
    input.now,
    input.note,
    input.malicious ? 'success' : 'danger'
  )
  next.revision += 1
  return ok(
    { state: next, order, ledgerIds },
    input.malicious ? '已认定恶意评价，差评不计分' : '确认差评有效，−2 分已生效'
  )
}

export interface RaiseAnomalyInput {
  orderId: string
  by: 'poster' | 'runner'
  kind: AnomalyKind
  claim: string
  evidence?: { kind: OrderEvidence['kind']; note: string; url?: string }[]
  now: number
}

/** 报异常：订单进入 DISPUTED，等待仲裁裁决 */
export const raiseAnomaly = (
  state: ErrandState,
  input: RaiseAnomalyInput
): RuleResult<{ state: ErrandState; order: ErrandOrder }> => {
  const next = clone(state)
  const order = getOrderById(next, input.orderId)
  if (!order) return fail('ORDER_NOT_FOUND')
  const stageBeforeAnomaly = order.stage
  if (input.by === 'runner' && !order.runnerId) {
    return fail('NOT_PARTICIPANT', { message: '该订单暂无跑腿员' })
  }
  if (!ANOMALY_STAGE_MAP[input.kind].includes(order.stage)) {
    return fail('CANCEL_NOT_ALLOWED', {
      message: `「${STAGE_LABEL[order.stage]}」阶段不允许上报「${ANOMALY_META[input.kind].label}」`
    })
  }
  if ((input.claim || '').trim().length < 6) {
    return fail('EVIDENCE_REQUIRED', { message: '请描述具体问题（至少 6 个字）' })
  }
  const placeholderEvidence: OrderEvidence[] = (input.evidence || []).map((e, i) => ({
    id: uid(`ev_an_${i}`),
    kind: e.kind,
    note: e.note,
    url: e.url,
    placeholder: true,
    at: input.now,
    by: input.by
  }))
  const requirement = CANCELLATION_EVIDENCE[order.stage]
  if (requirement.images > 0 || requirement.textMin > 0) {
    const check = checkCancelEvidence(order.stage, placeholderEvidence, input.claim)
    if (!check.ok) {
      return fail('EVIDENCE_REQUIRED', { message: check.message })
    }
  }
  if (order.anomaly && order.anomaly.pending) {
    return fail('ANOMALY_PENDING')
  }
  const applied = applyTransition(order, 'raise_anomaly', input.by, input.now, {
    actorName: input.by === 'poster' ? order.posterName : order.runnerName,
    detail: `${ANOMALY_META[input.kind].label}：${input.claim}`,
    tone: 'danger'
  })
  if (!applied.ok) return applied as RuleResult<never>
  order.evidence = [...order.evidence, ...placeholderEvidence]
  order.anomaly = {
    kind: input.kind,
    raisedBy: input.by,
    claim: input.claim,
    at: input.now,
    evidence: placeholderEvidence,
    pending: true,
    fromStage: stageBeforeAnomaly
  }
  next.revision += 1
  return ok(
    { state: next, order },
    `已报异常，订单进入「${STAGE_LABEL.DISPUTED}」，等待平台仲裁`
  )
}

/** 争议阶段恢复目标：仲裁判定非责任方时回到进入争议前的阶段 */
export const RESUME_ACTION: Partial<Record<OrderStage, OrderAction>> = {
  ACCEPTED: 'arbitration_resume_accepted',
  PICKED: 'arbitration_resume_picked',
  DELIVERING: 'arbitration_resume_delivering',
  DELIVERED: 'arbitration_resume_confirming',
  CONFIRMING: 'arbitration_resume_confirming'
}

export interface ResolveAnomalyInput {
  orderId: string
  responsible: 'POSTER' | 'RUNNER' | 'NONE' | 'PENDING_REVIEW' | 'NEEDS_REVIEW'
  reason: ArbitrationReason
  note: string
  now: number
  compensation?: number
}

export interface ResolveAnomalyData {
  state: ErrandState
  order: ErrandOrder
  verdict: ReturnType<typeof arbitrate>['verdict']
  record?: CancellationRecord
  /** 本次裁决带出的冲正（非责任方暂扣原路退回） */
  reversals: { role: CreditRole; ledgerId: string; delta: number }[]
}

/**
 * 仲裁裁决争议单（DISPUTED）：
 * 1) 先冲正非责任方的暂扣流水；2) 再按裁决写责任方扣分；3) 按结果取消 / 恢复 / 挂起复核
 */
export const resolveAnomaly = (
  state: ErrandState,
  input: ResolveAnomalyInput
): RuleResult<ResolveAnomalyData> => {
  const next = clone(state)
  const order = getOrderById(next, input.orderId)
  if (!order) return fail('ORDER_NOT_FOUND')
  if (order.stage !== 'DISPUTED') {
    return fail('ILLEGAL_TRANSITION', {
      actionLabel: '仲裁裁决',
      requiredStages: `「${STAGE_LABEL.DISPUTED}」`,
      currentStageLabel: STAGE_LABEL[order.stage]
    })
  }
  if (!order.anomaly) {
    return fail('APPEAL_NOT_ALLOWED', { message: '该订单没有待处理的异常，无法裁决' })
  }

  const result = arbitrate({
    order,
    responsible: input.responsible,
    reason: input.reason,
    note: input.note,
    now: input.now,
    compensation: input.compensation
  })

  // —— 冲正：非责任方的暂扣原路退回（责任方保留，NONE 双方都退回） ——
  const shouldReverse = (role: CreditRole) => {
    if (input.responsible === 'NONE') return true
    if (input.responsible === 'POSTER') return role === 'runner'
    if (input.responsible === 'RUNNER') return role === 'poster'
    return false
  }
  const reversals: { role: CreditRole; ledgerId: string; delta: number }[] = []
  next.credit.ledger
    .filter((e) => e.orderId === order.id && e.appliedDelta < 0 && e.status !== 'reversed')
    .forEach((entry) => {
      if (!shouldReverse(entry.role)) return
      const reversed = reverseLedger(next.credit, {
        ledgerId: entry.id,
        now: input.now,
        reason: `仲裁冲正：${input.note}`
      })
      if (reversed.ok && reversed.data.applied !== 0) {
        reversals.push({
          role: entry.role,
          ledgerId: entry.id,
          delta: reversed.data.applied
        })
      }
    })
  result.verdict.disposition.reversals = reversals

  // —— 责任方扣分 ——
  const ledgerIds: string[] = []
  result.events.forEach((evt) => {
    const userId = evt.role === 'poster' ? order.posterId : order.runnerId
    if (!userId) return
    const res = grantCredit(next.credit, {
      userId,
      userName: evt.role === 'poster' ? order.posterName : order.runnerName,
      role: evt.role,
      event: evt.event,
      orderId: order.id,
      orderNo: order.no,
      now: input.now,
      reasonCode: 'other',
      note: input.note
    })
    if (res.ok) ledgerIds.push(res.data.entry.id)
  })

  let record: CancellationRecord | undefined
  const stageAtCancel = order.stage
  if (result.orderOutcome === 'CANCELLED') {
    const applied = applyTransition(order, 'arbitration_cancel', 'system', input.now, {
      actorName: '平台仲裁',
      detail: result.verdict.liability,
      tone: 'danger'
    })
    if (!applied.ok) return applied as RuleResult<never>
    record = {
      id: uid('cx'),
      orderId: order.id,
      orderNo: order.no,
      stageAtCancel,
      initiator: order.anomaly?.raisedBy === 'runner' ? 'runner' : 'poster',
      reasonCode: input.reason === 'damaged' ? 'item_issue' : 'other',
      reasonText: input.note,
      evidence: order.anomaly?.evidence || [],
      responsible: input.responsible,
      deltaPoster: result.verdict.disposition.posterDelta,
      deltaRunner: result.verdict.disposition.runnerDelta,
      ruleRefs: result.verdict.basis,
      verdict: result.verdict,
      ledgerIds,
      appealDeadlineAt: input.now + 24 * 3600000,
      createdAt: input.now,
      orderOutcome: 'CANCELLED'
    }
    order.cancellation = record
    next.cancellations = [record, ...next.cancellations]
    if (order.anomaly) order.anomaly.pending = false
  } else if (result.verdict.disposition.needsReview) {
    // 证据不足：留在争议中，等待人工复核，不会被自动确认
    const applied = applyTransition(order, 'arbitration_close', 'system', input.now, {
      actorName: '平台仲裁',
      detail: result.verdict.disposition.warnings.join('；') || '证据不足，维持争议中',
      tone: 'warn'
    })
    if (!applied.ok) return applied as RuleResult<never>
  } else {
    // 非责任方：恢复进入争议前的阶段，继续履约
    const fromStage = order.anomaly?.fromStage || 'CONFIRMING'
    const action = RESUME_ACTION[fromStage] || 'arbitration_resume_confirming'
    const applied = applyTransition(order, action, 'system', input.now, {
      actorName: '平台仲裁',
      detail: `${result.verdict.liability}，恢复履约`,
      tone: 'success'
    })
    if (!applied.ok) return applied as RuleResult<never>
    if (order.anomaly) order.anomaly.pending = false
  }
  next.revision += 1
  return ok(
    { state: next, order, verdict: result.verdict, record, reversals },
    `${result.verdict.liability}${reversals.length ? `，已冲正 ${reversals.length} 条` : ''}`
  )
}

/**
 * 争议超时升级：超过 48 小时未裁决的争议单打 escalated 标记（不自动确认、不自动结算）。
 */
export const escalateDisputes = (
  state: ErrandState,
  now: number
): RuleResult<{ state: ErrandState; escalated: string[] }> => {
  const due = state.orders.filter(
    (o) =>
      o.stage === 'DISPUTED' &&
      !!o.anomaly?.pending &&
      !o.anomaly?.escalated &&
      now - o.anomaly.at >= DISPUTE_ESCALATE_HOURS * 3600000
  )
  if (!due.length) return ok({ state, escalated: [] }, '没有需要升级的争议')
  const next = clone(state)
  const escalated: string[] = []
  due.forEach((origin) => {
    const order = getOrderById(next, origin.id) as ErrandOrder
    const applied = applyTransition(order, 'dispute_escalate', 'system', now, {
      actorName: '系统',
      detail: `超过 ${DISPUTE_ESCALATE_HOURS} 小时未裁决，升级人工介入`,
      tone: 'danger'
    })
    if (applied.ok) {
      if (order.anomaly) {
        order.anomaly.escalated = true
        order.anomaly.escalatedAt = now
      }
      escalated.push(order.id)
    }
  })
  next.revision += 1
  return ok({ state: next, escalated }, `已升级 ${escalated.length} 单争议`)
}

/** 已接单后锁定门槛（R-09），仅 OPEN 可改 */
export const setCreditRequirement = (
  state: ErrandState,
  input: { orderId: string; posterId: string; value: number; now: number }
): RuleResult<{ state: ErrandState; order: ErrandOrder }> => {
  const checked = validateCreditRequirement(input.value)
  if (!checked.ok) return checked as RuleResult<never>
  const next = clone(state)
  const order = getOrderById(next, input.orderId)
  if (!order) return fail('ORDER_NOT_FOUND')
  if (order.posterId !== input.posterId) return fail('NOT_PARTICIPANT')
  if (order.stage !== 'OPEN') return fail('CREDIT_REQUIREMENT_LOCKED')
  order.creditRequirement = checked.data
  order.revision += 1
  pushTimeline(
    order,
    '修改接单信用要求',
    order.posterName,
    input.now,
    checked.data === 0 ? '不限' : `跑腿员信用 ≥ ${checked.data}`
  )
  next.revision += 1
  return ok({ state: next, order }, '接单信用要求已更新')
}

export const orderEtaMinutes = (order: ErrandOrder, now: number) =>
  Math.round((order.promisedDeliverAt - now) / 60000)

export const runnerTimeoutGraceMinutes = RUNNER_TIMEOUT_GRACE_MINUTES
