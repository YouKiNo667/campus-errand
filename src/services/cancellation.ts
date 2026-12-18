/**
 * 取消责任判定（附录 A，可直接执行的规则实现）
 * 输入：阶段 + 发起方 + 原因 + 证据 + 系统证据
 * 输出：唯一责任方、双方扣分、证据要求、仲裁三段式结论
 */
import type {
  ArbitrationVerdict,
  CreditEvent,
  CreditRole,
  ErrandOrder,
  OrderEvidence,
  OrderStage,
  PartyId,
  ResponsibleParty
} from './types'
import {
  CANCEL_ABUSE_EXTRA_DELTA,
  CANCEL_ABUSE_THRESHOLD,
  CANCEL_ABUSE_WINDOW_DAYS,
  CANCEL_REASON_META,
  CANCELLATION_EVIDENCE,
  MESSAGE_RESPONSE_GAP_MINUTES,
  RUNNER_TIMEOUT_GRACE_MINUTES,
  STAGE_LABEL,
  STAGE_META,
  creditEventRule
} from './constants'
import { fail, type RuleErrorCode } from './codes'
import type { EvidenceRequirement } from './constants'

export interface CancelPermission {
  allowed: boolean
  code?: RuleErrorCode
  message: string
  /** 附加说明：扣几分、订单去向 */
  consequence?: string
}

const AFTER_DELIVERED: CancelPermission = {
  allowed: false,
  code: 'CANCEL_NOT_ALLOWED',
  message: '已送达，请确认收货或发起申诉，不可取消'
}

/** A.1 可取消矩阵：每个阶段 × 身份的唯一权限 */
export const cancelPermission = (stage: OrderStage, initiator: PartyId): CancelPermission => {
  if (stage === 'OPEN') {
    return initiator === 'poster'
      ? { allowed: true, message: '待接单阶段可取消，双方不扣分', consequence: '本次取消：发单方信用 ±0' }
      : {
          allowed: false,
          code: 'CANCEL_NOT_ALLOWED',
          message: '待接单阶段没有跑腿员，跑腿员不可取消'
        }
  }
  if (stage === 'ACCEPTED') {
    return initiator === 'poster'
      ? { allowed: true, message: '已接单阶段可取消', consequence: '本次取消：发单方信用 −2' }
      : {
          allowed: true,
          message: '已接单阶段可取消，订单回到待接单',
          consequence: '本次取消：跑腿员信用 −3'
        }
  }
  if (stage === 'PICKED') {
    return initiator === 'poster'
      ? {
          allowed: true,
          message: '已取件阶段可取消，需填写说明',
          consequence: '本次取消：发单方信用 −3'
        }
      : {
          allowed: true,
          message: '已取件阶段可取消，必须上传物品状态照片',
          consequence: '本次取消：跑腿员信用 −5'
        }
  }
  if (stage === 'DELIVERING') {
    return {
      allowed: false,
      code: 'CANCEL_NOT_ALLOWED',
      message: '配送中不可单方取消，请「报异常」进入仲裁'
    }
  }
  if (stage === 'DELIVERED' || stage === 'CONFIRMING') {
    return AFTER_DELIVERED
  }
  if (stage === 'DISPUTED') {
    return {
      allowed: false,
      code: 'CANCEL_NOT_ALLOWED',
      message: '争议中只能由平台仲裁裁决，双方不可单方取消'
    }
  }
  return {
    allowed: false,
    code: 'TERMINAL_STATE',
    message: `订单已是「${STAGE_LABEL[stage]}」终态，不可取消`
  }
}

/** 取消可取消阶段内，原因是否适用 */
export const isReasonAllowed = (
  stage: OrderStage,
  initiator: PartyId,
  reasonCode: string
) => {
  const meta = CANCEL_REASON_META[reasonCode as keyof typeof CANCEL_REASON_META]
  if (!meta) return { ok: false, label: reasonCode }
  if (meta.stages && !meta.stages.includes(stage)) return { ok: false, label: meta.label }
  if (meta.initiators && !meta.initiators.includes(initiator)) return { ok: false, label: meta.label }
  return { ok: true, label: meta.label }
}

const countImages = (evidence: OrderEvidence[]) => evidence.filter((e) => e.kind !== 'chat').length

const textLength = (s?: string) => (s || '').trim().length

/** A.4 证据校验 */
export const checkCancelEvidence = (
  stage: OrderStage,
  evidence: OrderEvidence[],
  reasonText?: string
): { ok: boolean; message?: string; requirement: EvidenceRequirement } => {
  const requirement = CANCELLATION_EVIDENCE[stage]
  const images = countImages(evidence)
  const text = textLength(reasonText)
  if (requirement.either) {
    if (images >= 1 || text >= requirement.textMin) return { ok: true, requirement }
    return { ok: false, message: requirement.hint, requirement }
  }
  if (images < requirement.images) return { ok: false, message: requirement.hint, requirement }
  if (text < requirement.textMin) return { ok: false, message: requirement.hint, requirement }
  return { ok: true, requirement }
}

const fmt = (ts?: number) => (ts ? new Date(ts).toLocaleString('zh-CN', { hour12: false }) : '无')

export interface CancelEvidenceInput {
  kind: OrderEvidence['kind']
  note: string
  url?: string
}

export interface CancelDecisionInput {
  order: ErrandOrder
  initiator: PartyId
  reasonCode: string
  reasonText?: string
  evidence?: CancelEvidenceInput[]
  now: number
  /** cancel = 主动取消（OPEN/ACCEPTED/PICKED）；anomaly = 配送中/待确认的异常仲裁 */
  mode?: 'cancel' | 'anomaly'
  messageResponseGapMinutes?: number
  /** 近 7 日该发单方在 ACCEPTED 阶段的取消时间戳 */
  posterRecentAcceptedCancels?: number[]
  /** 仲裁判定赔付金额，缺省 0（托管悬赏原路退回） */
  compensation?: number
}

export interface CancelDecision {
  allowed: boolean
  code?: RuleErrorCode
  message: string
  stageAtCancel: OrderStage
  initiator: PartyId
  reasonCode: string
  reasonLabel: string
  responsible: ResponsibleParty
  deltaPoster: number
  deltaRunner: number
  events: { role: CreditRole; event: CreditEvent; delta: number }[]
  orderOutcome: 'CANCELLED' | 'OPEN' | 'UNCHANGED'
  ruleRefs: string[]
  evidenceRequirement: EvidenceRequirement
  needsReview: boolean
  warnings: string[]
  extraPenalty: boolean
  verdict: ArbitrationVerdict
}

const RESPONSIBLE_LABEL: Record<ResponsibleParty, string> = {
  POSTER: '发单方',
  RUNNER: '跑腿员',
  NONE: '双方无责',
  PENDING_REVIEW: '待复核（暂不扣分）',
  NEEDS_REVIEW: '待人工复核（暂不扣分）'
}

export const responsibleLabel = (r: ResponsibleParty) => RESPONSIBLE_LABEL[r]

const toEvidence = (order: ErrandOrder, input: CancelEvidenceInput[] = []): OrderEvidence[] =>
  input.map((e, i) => ({
    id: `ev_cancel_${order.id}_${i}_${Date.now().toString(36)}`,
    kind: e.kind,
    note: e.note,
    url: e.url,
    placeholder: true,
    at: Date.now(),
    by: 'poster'
  }))

export interface VerdictSeed {
  order: ErrandOrder
  responsible: ResponsibleParty
  deltaPoster: number
  deltaRunner: number
  events: { role: CreditRole; event: CreditEvent; delta: number; label?: string }[]
  basis: string[]
  compensation?: number
  warnings?: string[]
  orderOutcome: 'CANCELLED' | 'COMPLETED' | 'UNCHANGED'
  needsReview?: boolean
}

/** 组装仲裁三段式输出：责任归属 / 依据 / 处置 */
export const buildVerdict = (seed: VerdictSeed): ArbitrationVerdict => {
  const basis = [
    ...seed.basis,
    `系统证据：创建 ${fmt(seed.order.system.createdAt)}，承诺送达 ${fmt(
      seed.order.system.promisedDeliverAt
    )}，状态流转 ${seed.order.system.statusLog.length} 条`
  ]
  return {
    liability: `责任归属：${RESPONSIBLE_LABEL[seed.responsible]}（${seed.responsible}）`,
    basis,
    disposition: {
      compensation: seed.compensation || 0,
      posterDelta: seed.deltaPoster,
      runnerDelta: seed.deltaRunner,
      warnings: seed.warnings || [],
      orderOutcome: seed.orderOutcome,
      events: seed.events.map((e) => ({ role: e.role, event: e.event, delta: e.delta })),
      needsReview: !!seed.needsReview
    }
  }
}

const eventDelta = (role: CreditRole, event: CreditEvent, delta: number) => ({
  role,
  event,
  delta
})

/**
 * 附录 A 唯一判定入口。
 * 先做权限与证据校验（不通过直接返回 allowed=false），再按规则 1→10 顺序短路。
 */
export const decideCancellation = (input: CancelDecisionInput): CancelDecision => {
  const { order, now } = input
  const stage = order.stage
  const mode = input.mode || 'cancel'
  const evidence = toEvidence(order, input.evidence)
  const requirement = CANCELLATION_EVIDENCE[stage]
  const base = {
    stageAtCancel: stage,
    initiator: input.initiator,
    reasonCode: input.reasonCode,
    reasonLabel: input.reasonCode,
    responsible: 'NEEDS_REVIEW' as ResponsibleParty,
    deltaPoster: 0,
    deltaRunner: 0,
    events: [] as { role: CreditRole; event: CreditEvent; delta: number }[],
    orderOutcome: 'UNCHANGED' as const,
    ruleRefs: [] as string[],
    evidenceRequirement: requirement,
    needsReview: false,
    warnings: [] as string[],
    extraPenalty: false,
    verdict: buildVerdict({
      order,
      responsible: 'NEEDS_REVIEW',
      deltaPoster: 0,
      deltaRunner: 0,
      events: [],
      basis: [],
      orderOutcome: 'UNCHANGED'
    })
  }

  const reasonMeta = CANCEL_REASON_META[input.reasonCode as keyof typeof CANCEL_REASON_META]
  if (!reasonMeta) {
    const f = fail('CANCEL_REASON_INVALID', { reasonLabel: input.reasonCode })
    return { ...base, allowed: false, code: f.code, message: f.message }
  }

  // —— 权限校验 ——
  if (mode === 'cancel') {
    const perm = cancelPermission(stage, input.initiator)
    if (!perm.allowed) {
      return {
        ...base,
        allowed: false,
        code: perm.code,
        message: perm.message,
        reasonLabel: reasonMeta.label
      }
    }
  } else if (!['ACCEPTED', 'PICKED', 'DELIVERING', 'DELIVERED', 'CONFIRMING'].includes(stage)) {
    return {
      ...base,
      allowed: false,
      code: 'CANCEL_NOT_ALLOWED',
      message: `「${STAGE_LABEL[stage]}」阶段不适用异常仲裁`,
      reasonLabel: reasonMeta.label
    }
  }

  // —— 原因适用性 ——
  if (mode === 'cancel') {
    const applicable = isReasonAllowed(stage, input.initiator, input.reasonCode)
    if (!applicable.ok) {
      return {
        ...base,
        allowed: false,
        code: 'CANCEL_REASON_INVALID',
        message: `当前阶段不支持该取消原因：${reasonMeta.label}`,
        reasonLabel: reasonMeta.label
      }
    }
  }
  if (reasonMeta.requireText && textLength(input.reasonText) < 4) {
    return {
      ...base,
      allowed: false,
      code: 'CANCEL_REASON_INVALID',
      message: `选择「${reasonMeta.label}」需填写至少 4 字说明`,
      reasonLabel: reasonMeta.label
    }
  }

  // —— 证据要求（A.4） ——
  const evidenceCheck = checkCancelEvidence(stage, evidence, input.reasonText)
  if (!evidenceCheck.ok) {
    return {
      ...base,
      allowed: false,
      code: 'EVIDENCE_REQUIRED',
      message: evidenceCheck.message || requirement.hint,
      reasonLabel: reasonMeta.label
    }
  }

  const images = countImages(evidence)
  const text = textLength(input.reasonText)
  const promised = order.system.promisedDeliverAt
  const gap = input.messageResponseGapMinutes
  const runnerOverdue =
    now > promised + RUNNER_TIMEOUT_GRACE_MINUTES * 60000 ||
    (gap !== undefined && gap >= MESSAGE_RESPONSE_GAP_MINUTES)
  const evidenceBasis = `用户证据：${images} 张图片、${text} 字说明`

  const finalize = (
    responsible: ResponsibleParty,
    posterEvent: CreditEvent | null,
    runnerEvent: CreditEvent | null,
    refs: string[],
    orderOutcome: 'CANCELLED' | 'OPEN' | 'UNCHANGED',
    basis: string[],
    opts: { needsReview?: boolean; warnings?: string[]; compensation?: number; extra?: boolean } = {}
  ): CancelDecision => {
    const posterDelta = posterEvent ? creditEventRule('poster', posterEvent)?.delta ?? 0 : 0
    const runnerDelta = runnerEvent ? creditEventRule('runner', runnerEvent)?.delta ?? 0 : 0
    const events: { role: CreditRole; event: CreditEvent; delta: number }[] = []
    // 非责任方也要写一条 0 流水，便于审计（A.3）
    events.push(
      posterEvent
        ? eventDelta('poster', posterEvent, posterDelta)
        : eventDelta('poster', 'no_fault_cancel', 0)
    )
    events.push(
      runnerEvent
        ? eventDelta('runner', runnerEvent, runnerDelta)
        : eventDelta('runner', 'no_fault_cancel', 0)
    )
    const extra = !!opts.extra
    const posterTotal = posterDelta + (extra ? CANCEL_ABUSE_EXTRA_DELTA : 0)
    const warnings = opts.warnings ? opts.warnings.slice() : []
    if (extra) {
      warnings.push(
        `发单方 7 日内已在「已接单」阶段取消 ${CANCEL_ABUSE_THRESHOLD} 次及以上，额外 −2 分`
      )
    }
    const verdict = buildVerdict({
      order,
      responsible,
      deltaPoster: posterTotal,
      deltaRunner: runnerDelta,
      events,
      basis: [...refs, ...basis, evidenceBasis],
      compensation: opts.compensation,
      warnings,
      orderOutcome: orderOutcome === 'OPEN' ? 'CANCELLED' : orderOutcome,
      needsReview: opts.needsReview
    })
    return {
      ...base,
      allowed: true,
      message:
        responsible === 'NONE'
          ? '订单已取消，双方信用不受影响'
          : `订单已取消，责任方：${RESPONSIBLE_LABEL[responsible]}`,
      responsible,
      deltaPoster: posterTotal,
      deltaRunner: runnerDelta,
      events,
      orderOutcome,
      ruleRefs: refs,
      needsReview: !!opts.needsReview,
      warnings,
      extraPenalty: extra,
      verdict,
      reasonLabel: reasonMeta.label
    }
  }

  // 规则 1：OPEN + 发单方 → 双方 0 分，仅计数
  if (stage === 'OPEN' && input.initiator === 'poster') {
    return finalize('NONE', 'cancel_before_accept', null, ['规则 A.2-1：待接单阶段发单方取消，双方 0 分，仅计数（poster_cancel_before_accept +1）'], 'CANCELLED', [
      `发起方：发单方，原因：${reasonMeta.label}`,
      '无人接单，未产生履约成本'
    ])
  }

  // 规则 2：跑腿员超时 / 失联 → 跑腿员 −3，发单方可无责取消
  if (input.reasonCode === 'runner_timeout' && input.initiator === 'poster' && runnerOverdue) {
    return finalize('RUNNER', null, 'runner_timeout_fault', ['规则 A.2-2：跑腿员超时或失联，责任方为跑腿员'], 'CANCELLED', [
      `承诺送达 ${fmt(promised)}，当前 ${fmt(now)}，超出宽限 ${RUNNER_TIMEOUT_GRACE_MINUTES} 分钟`,
      gap !== undefined ? `双方消息响应间隔 ${gap} 分钟（阈值 ${MESSAGE_RESPONSE_GAP_MINUTES} 分钟）` : '消息响应间隔未达失联阈值，按超时判定'
    ])
  }
  // 规则 2 的前置条件不满足时，runner_timeout 只能走后续阶段判定
  if (input.reasonCode === 'runner_timeout' && input.initiator === 'poster' && !runnerOverdue) {
    return {
      ...base,
      allowed: false,
      code: 'EVIDENCE_REQUIRED',
      message: `跑腿员尚未超出承诺时间 ${RUNNER_TIMEOUT_GRACE_MINUTES} 分钟，无法按超时免责取消`,
      reasonLabel: reasonMeta.label
    }
  }

  // 规则 3：发单信息有误 / 联系不上对方，由跑腿员发起 → 发单方 −2
  if (
    (input.reasonCode === 'poster_info_wrong' || input.reasonCode === 'cannot_contact') &&
    input.initiator === 'runner' &&
    (stage === 'ACCEPTED' || stage === 'PICKED' || mode === 'anomaly')
  ) {
    return finalize('POSTER', 'poster_info_fault', null, ['规则 A.2-3：发单方信息有误或失联，责任方为发单方'], 'CANCELLED', [
      `发起方：跑腿员，原因：${reasonMeta.label}`,
      stage === 'PICKED' ? '物品已在跑腿员手上，已按 A.4 要求留证' : '尚未产生取件成本'
    ])
  }

  // 规则 4：商品/餐品损坏、洒漏、错拿（stage ≥ PICKED）→ 证据成立扣跑腿员 −3，否则转复核
  if (input.reasonCode === 'item_issue' && stage !== 'OPEN' && stage !== 'ACCEPTED') {
    if (images >= 1) {
      return finalize('RUNNER', null, 'damage_confirmed', ['规则 A.2-4：商品损坏且有图片证据，责任方为跑腿员'], 'CANCELLED', [
        `物品状态照片 ${images} 张`,
        '取件后物品由跑腿员保管，交付前损坏由其承担'
      ])
    }
    return finalize('PENDING_REVIEW', null, null, ['规则 A.2-4：损坏证据不足，转申诉复核，暂不扣分'], 'UNCHANGED', [
      '未提供有效图片证据'
    ], {
      needsReview: true,
      warnings: ['证据不足，暂不扣分；补传照片后可在 24 小时内申诉']
    })
  }

  // 规则 5：ACCEPTED 阶段
  if (stage === 'ACCEPTED') {
    if (input.initiator === 'poster') {
      const recent = (input.posterRecentAcceptedCancels || []).filter(
        (t) => t >= now - CANCEL_ABUSE_WINDOW_DAYS * 86400000
      )
      const extra = recent.length + 1 >= CANCEL_ABUSE_THRESHOLD
      return finalize('POSTER', 'cancel_after_accept', null, ['规则 A.2-5：已接单阶段发单方取消'], 'CANCELLED', [
        `发起方：发单方，原因：${reasonMeta.label}`,
        `近 ${CANCEL_ABUSE_WINDOW_DAYS} 日该发单方已接单阶段取消 ${recent.length} 次`
      ], { extra })
    }
    return finalize('RUNNER', null, 'cancel_after_accept', ['规则 A.2-5：已接单阶段跑腿员取消'], 'OPEN', [
      `发起方：跑腿员，原因：${reasonMeta.label}`,
      '尚未取件，订单回到待接单重新派单'
    ])
  }

  // 规则 6：PICKED 阶段
  if (stage === 'PICKED') {
    if (input.initiator === 'poster') {
      return finalize('POSTER', 'cancel_after_pickup', null, ['规则 A.2-6：已取件阶段发单方取消'], 'CANCELLED', [
        `发起方：发单方，原因：${reasonMeta.label}`,
        '物品已在跑腿员手上，取件与保管成本已发生'
      ])
    }
    return finalize('RUNNER', null, 'cancel_after_pickup', ['规则 A.2-6：已取件阶段跑腿员取消（需图片证据）'], 'CANCELLED', [
      `发起方：跑腿员，原因：${reasonMeta.label}`,
      '物品状态照片已作为交接证据'
    ])
  }

  // 规则 7：DELIVERING 异常流
  if (stage === 'DELIVERING') {
    if (input.reasonCode === 'runner_timeout' && runnerOverdue) {
      return finalize('RUNNER', null, 'runner_timeout_fault', ['规则 A.2-7 / A.2-2：配送中超时且超过宽限，责任方为跑腿员'], 'CANCELLED', [
        `承诺送达 ${fmt(promised)}，已超时`,
        `用户证据：${images} 张，说明 ${text} 字`
      ])
    }
    return finalize('NONE', null, null, ['规则 A.2-7：配送中异常但无有效证据，双方 0 分，标记「争议未决」'], 'CANCELLED', [
      '未命中超时/信息错误规则',
      '证据链不足，平台不做扣分'
    ], {
      needsReview: true,
      warnings: ['争议未决：订单已取消，双方均不扣分']
    })
  }

  // 规则 10：兜底
  return finalize('NEEDS_REVIEW', null, null, ['规则 A.2-10：未命中任何判责规则，双方 0 分，打 NEEDS_REVIEW 标签'], 'CANCELLED', [
    `阶段：${STAGE_LABEL[stage]}，发起方：${input.initiator}`
  ], {
    needsReview: true,
    warnings: ['需要人工复核，本次不扣分']
  })
}

/** 取消后订单可见的「已完成」标签文案（R-06） */
export const cancellationSummary = (decision: CancelDecision) =>
  `已被${decision.initiator === 'poster' ? '发单方' : '跑腿员'}取消（${
    decision.reasonLabel
  }）· 责任方：${RESPONSIBLE_LABEL[decision.responsible]}`

/** 阶段是否允许进入异常流 */
export const anomalyStageAllowed = (stage: OrderStage) =>
  !STAGE_META[stage].terminal && stage !== 'OPEN' && stage !== 'DISPUTED'
