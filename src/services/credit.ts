/**
 * 双身份信用分引擎（附录 B）
 * - 发单方 poster / 跑腿员 runner 两套分、两套流水，结构上互不影响
 * - 评价方恒为 0（review_given），被评方才变分
 * - 幂等键 (order_id, role, event)，重复请求返回首次结果
 * - 日累计加分上限跑腿员 +6 / 发单方 +4，超出只记流水不生效
 * - 分值钳制 0—100，不报错只截断
 */
import type {
  CreditBook,
  CreditEvent,
  CreditLedgerEntry,
  CreditRole,
  UserCredit
} from './types'
import {
  CREDIT_MAX,
  CREDIT_MIN,
  DAILY_POSITIVE_CAP,
  INITIAL_CREDIT,
  creditEventRule
} from './constants'
import { fail, ok, replay, type RuleResult } from './codes'

const uid = (prefix: string) =>
  `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v))

const dayKey = (ts: number) => new Date(ts).toDateString()

export const createCreditBook = (
  users: { userId: string; name: string; poster?: number; runner?: number; updatedAt?: number }[]
): CreditBook => {
  const book: CreditBook = { users: {}, ledger: [] }
  users.forEach((u) => {
    book.users[u.userId] = {
      userId: u.userId,
      name: u.name,
      poster: u.poster === undefined ? INITIAL_CREDIT : u.poster,
      runner: u.runner === undefined ? INITIAL_CREDIT : u.runner,
      updatedAt: u.updatedAt || Date.now()
    }
  })
  return book
}

export const ensureUser = (book: CreditBook, userId: string, name?: string): UserCredit => {
  if (!book.users[userId]) {
    book.users[userId] = {
      userId,
      name: name || userId,
      poster: INITIAL_CREDIT,
      runner: INITIAL_CREDIT,
      updatedAt: Date.now()
    }
  }
  if (name) book.users[userId].name = name
  return book.users[userId]
}

export const getScore = (book: CreditBook, userId: string, role: CreditRole): number => {
  const user = book.users[userId]
  if (!user) return INITIAL_CREDIT
  return role === 'poster' ? user.poster : user.runner
}

export const ledgerOf = (book: CreditBook, userId: string, role: CreditRole) =>
  book.ledger
    .filter((e) => e.userId === userId && e.role === role)
    .slice()
    .sort((a, b) => b.createdAt - a.createdAt)

export const idempotencyKeyOf = (orderId: string, role: CreditRole, event: CreditEvent) =>
  `${orderId}:${role}:${event}`

/** 当日已生效的加分合计（只统计正向、生效中的流水） */
export const dailyPositiveTotal = (
  book: CreditBook,
  userId: string,
  role: CreditRole,
  now: number
) =>
  book.ledger
    .filter(
      (e) =>
        e.userId === userId &&
        e.role === role &&
        e.appliedDelta > 0 &&
        dayKey(e.createdAt) === dayKey(now)
    )
    .reduce((sum, e) => sum + e.appliedDelta, 0)

export interface GrantCreditInput {
  userId: string
  userName?: string
  role: CreditRole
  event: CreditEvent
  orderId: string
  orderNo?: string
  now: number
  /** 规则表外允许调用方指定变动值（迁移补记、申诉冲正） */
  deltaOverride?: number
  reasonCode?: CreditLedgerEntry['reasonCode']
  evidenceRef?: string
  note?: string
}

export interface GrantCreditData {
  entry: CreditLedgerEntry
  scoreBefore: number
  scoreAfter: number
  applied: number
  replayed: boolean
  capped: boolean
  clamped: boolean
  dailyCap: number
}

/**
 * 写入一条信用流水并结算分值（直接修改传入的 book 草稿）。
 * 调用方负责先克隆状态。
 */
export const grantCredit = (
  book: CreditBook,
  input: GrantCreditInput
): RuleResult<GrantCreditData> => {
  const rule = creditEventRule(input.role, input.event)
  if (!rule) {
    return fail('EVENT_NOT_ALLOWED', {
      actorLabel: input.role === 'poster' ? '发单方' : '跑腿员',
      event: input.event
    })
  }

  ensureUser(book, input.userId, input.userName)
  const scoreBefore = getScore(book, input.userId, input.role)
  const key = idempotencyKeyOf(input.orderId, input.role, input.event)
  const existing = book.ledger.find((e) => e.idempotencyKey === key)
  if (existing) {
    return replay({
      entry: existing,
      scoreBefore: existing.scoreBefore,
      scoreAfter: existing.scoreAfter,
      applied: 0,
      replayed: true,
      capped: !!existing.capped,
      clamped: !!existing.clamped,
      dailyCap: DAILY_POSITIVE_CAP[input.role]
    })
  }

  // 硬规则：评价方自身变动恒为 0
  let requested = input.event === 'review_given' ? 0 : rule.delta
  if (input.event !== 'review_given' && rule.allowDeltaOverride && input.deltaOverride !== undefined) {
    requested = input.deltaOverride
  }

  let applied = requested
  let capped = false
  const dailyCap = DAILY_POSITIVE_CAP[input.role]
  if (requested > 0 && !rule.skipDailyCap && rule.countsTowardDailyCap !== false) {
    const used = dailyPositiveTotal(book, input.userId, input.role, input.now)
    const remaining = Math.max(0, dailyCap - used)
    if (requested > remaining) {
      applied = remaining
      capped = true
    }
  }

  const scoreAfter = clamp(scoreBefore + applied, CREDIT_MIN, CREDIT_MAX)
  const effective = scoreAfter - scoreBefore
  const clamped = effective !== applied

  const entry: CreditLedgerEntry = {
    id: uid('lg'),
    userId: input.userId,
    role: input.role,
    orderId: input.orderId,
    orderNo: input.orderNo || '',
    event: input.event,
    delta: requested,
    appliedDelta: effective,
    scoreBefore,
    scoreAfter,
    status: 'effective',
    reasonCode: input.reasonCode,
    evidenceRef: input.evidenceRef,
    note: input.note,
    idempotencyKey: key,
    createdAt: input.now,
    capped: capped || undefined,
    clamped: clamped || undefined
  }
  book.ledger = [...book.ledger, entry]
  const user = book.users[input.userId]
  if (input.role === 'poster') user.poster = scoreAfter
  else user.runner = scoreAfter
  user.updatedAt = input.now

  return ok({
    entry,
    scoreBefore,
    scoreAfter,
    applied: effective,
    replayed: false,
    capped,
    clamped,
    dailyCap
  })
}

/** 申诉期间把流水置为「可回滚」，分值仍生效 */
export const markPendingAppeal = (book: CreditBook, ledgerIds: string[]) => {
  book.ledger = book.ledger.map((e) =>
    ledgerIds.includes(e.id) && e.status === 'effective' ? { ...e, status: 'pending_appeal' } : e
  )
  return book.ledger.filter((e) => ledgerIds.includes(e.id))
}

/** 申诉驳回：流水回到 effective */
export const markAppealRejected = (book: CreditBook, ledgerIds: string[]) => {
  book.ledger = book.ledger.map((e) =>
    ledgerIds.includes(e.id) && e.status === 'pending_appeal' ? { ...e, status: 'effective' } : e
  )
}

export interface ReverseLedgerInput {
  ledgerId: string
  now: number
  reason: string
}

/**
 * 申诉成立：生成冲正流水，原流水保留并标记 reversed。
 * 冲正不受日加分上限约束。
 */
export const reverseLedger = (
  book: CreditBook,
  input: ReverseLedgerInput
): RuleResult<GrantCreditData> => {
  const original = book.ledger.find((e) => e.id === input.ledgerId)
  if (!original) {
    return fail('ORDER_NOT_FOUND', {}, { ledgerId: input.ledgerId })
  }
  if (original.status === 'reversed') {
    const reversal = book.ledger.find((e) => e.reverses === original.id)
    if (reversal) {
      return replay({
        entry: reversal,
        scoreBefore: reversal.scoreBefore,
        scoreAfter: reversal.scoreAfter,
        applied: 0,
        replayed: true,
        capped: false,
        clamped: false,
        dailyCap: DAILY_POSITIVE_CAP[original.role]
      })
    }
  }
  // 只有扣分类流水可以冲正；正向加分流水（完成、准时、好评等）不可申诉反转
  if (original.appliedDelta > 0) {
    return fail('APPEAL_NOT_ALLOWED', {
      message: '正向加分流水不可申诉冲正（申诉只受理扣分记录）'
    })
  }
  if (original.appliedDelta === 0) {
    return ok({
      entry: original,
      scoreBefore: getScore(book, original.userId, original.role),
      scoreAfter: getScore(book, original.userId, original.role),
      applied: 0,
      replayed: false,
      capped: false,
      clamped: false,
      dailyCap: DAILY_POSITIVE_CAP[original.role]
    }, '该流水无分值变动，无需冲正')
  }

  const scoreBefore = getScore(book, original.userId, original.role)
  const requested = -original.appliedDelta
  const scoreAfter = clamp(scoreBefore + requested, CREDIT_MIN, CREDIT_MAX)
  const effective = scoreAfter - scoreBefore
  const reversal: CreditLedgerEntry = {
    id: uid('lg'),
    userId: original.userId,
    role: original.role,
    orderId: original.orderId,
    orderNo: original.orderNo,
    event: 'appeal_reversal',
    delta: requested,
    appliedDelta: effective,
    scoreBefore,
    scoreAfter,
    status: 'effective',
    reasonCode: 'appeal',
    note: input.reason,
    idempotencyKey: `${original.idempotencyKey}:reversal`,
    createdAt: input.now,
    reverses: original.id
  }
  book.ledger = [
    ...book.ledger.map((e) =>
      e.id === original.id ? { ...e, status: 'reversed' as const, reversedBy: reversal.id } : e
    ),
    reversal
  ]
  const user = book.users[original.userId]
  if (!user) ensureUser(book, original.userId)
  const target = book.users[original.userId]
  if (original.role === 'poster') target.poster = scoreAfter
  else target.runner = scoreAfter
  target.updatedAt = input.now

  return ok({
    entry: reversal,
    scoreBefore,
    scoreAfter,
    applied: effective,
    replayed: false,
    capped: false,
    clamped: effective !== requested,
    dailyCap: DAILY_POSITIVE_CAP[original.role]
  }, '申诉成立，已生成冲正流水')
}

/** 对账：任一身份「初始分 + Σ 该身份流水 = 当前分」 */
export const reconcileCredit = (book: CreditBook, userId: string) => {
  const user = book.users[userId]
  const roles: CreditRole[] = ['poster', 'runner']
  return roles.map((role) => {
    const sum = book.ledger
      .filter((e) => e.userId === userId && e.role === role)
      .reduce((s, e) => s + e.appliedDelta, 0)
    const expected = clamp(INITIAL_CREDIT + sum, CREDIT_MIN, CREDIT_MAX)
    const score = user ? (role === 'poster' ? user.poster : user.runner) : INITIAL_CREDIT
    return { role, score, expected, ok: score === expected, ledgerSum: sum }
  })
}

export interface CreditHistoryItem {
  id: string
  orderNo: string
  event: CreditEvent
  eventLabel: string
  delta: number
  appliedDelta: number
  status: CreditLedgerEntry['status']
  statusLabel: string
  createdAt: number
  note?: string
}

const STATUS_LABEL: Record<CreditLedgerEntry['status'], string> = {
  effective: '已生效',
  pending_appeal: '申诉中',
  reversed: '已冲正'
}

/** 「我的-信用记录」列表数据（按身份隔离） */
export const creditHistory = (
  book: CreditBook,
  userId: string,
  role: CreditRole
): CreditHistoryItem[] =>
  ledgerOf(book, userId, role).map((e) => ({
    id: e.id,
    orderNo: e.orderNo,
    event: e.event,
    eventLabel: creditEventRule(role, e.event)?.label || e.event,
    delta: e.delta,
    appliedDelta: e.appliedDelta,
    status: e.status,
    statusLabel: STATUS_LABEL[e.status],
    createdAt: e.createdAt,
    note: e.note
  }))
