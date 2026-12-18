/**
 * 历史数据迁移（R-01 / Q3）
 * 旧 store 的类型枚举为 express / print / medicine / procedure / queue，
 * 新数据层只允许 takeout / purchase / deliver，迁移映射如下（不再出现「快递」）：
 *   express   → deliver   （原「快递代取」收敛为「代送物品」）
 *   print     → deliver
 *   procedure → deliver
 *   medicine  → purchase
 *   queue     → takeout
 */
import type {
  AnomalyKind,
  CreditRole,
  ErrandOrder,
  ErrandState,
  ErrandType,
  OrderStage
} from './types'
import { ERRAND_STATE_VERSION, INITIAL_CREDIT } from './constants'
import { createEmptyState } from './orders'
import { ensureUser, grantCredit } from './credit'
import { makeTimeline } from './state-machine'

export interface LegacyOrderShape {
  id?: string
  no?: string
  type?: string
  title?: string
  desc?: string
  fromWhere?: string
  address?: string
  senderName?: string
  posterId?: string
  runnerId?: string
  runnerName?: string
  bounty?: number
  createdAt?: number
  deadlineAt?: number
  acceptedAt?: number
  pickedAt?: number
  deliveredAt?: number
  completedAt?: number
  status?: string
  abnormalKind?: string
  evidence?: { id?: string; label?: string; note?: string; at?: number }[]
  rating?: { stars: number; tags?: string[]; comment?: string; at?: number }
  redlineFlags?: string[]
}

export const LEGACY_TYPE_MAPPING: Record<string, ErrandType> = {
  express: 'deliver',
  print: 'deliver',
  procedure: 'deliver',
  medicine: 'purchase',
  queue: 'takeout',
  takeout: 'takeout',
  purchase: 'purchase',
  deliver: 'deliver'
}

export const mapLegacyType = (type?: string): ErrandType =>
  LEGACY_TYPE_MAPPING[(type || '').toLowerCase()] || 'deliver'

export const LEGACY_STAGE_MAPPING: Record<string, OrderStage> = {
  PENDING: 'OPEN',
  ACCEPTED: 'ACCEPTED',
  PICKED: 'PICKED',
  DELIVERING: 'DELIVERING',
  DELIVERED: 'CONFIRMING',
  CONFIRMING: 'CONFIRMING',
  COMPLETED: 'DONE',
  ABNORMAL: 'DISPUTED'
}

export const mapLegacyStage = (status?: string): OrderStage =>
  LEGACY_STAGE_MAPPING[(status || 'PENDING').toUpperCase()] || 'OPEN'

const normalizeAnomaly = (kind?: string): AnomalyKind => {
  const allowed: AnomalyKind[] = ['timeout', 'no_show', 'damaged', 'lost', 'disputed']
  return allowed.includes(kind as AnomalyKind) ? (kind as AnomalyKind) : 'disputed'
}

const uid = (prefix: string) =>
  `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`

const kindOfLabel = (label?: string): ErrandOrder['evidence'][number]['kind'] => {
  if (!label) return 'other'
  if (label.includes('送达')) return 'delivery'
  if (label.includes('取件')) return 'pickup'
  if (label.includes('损坏')) return 'damage'
  return 'other'
}

/** 单条历史订单迁移：类型收敛、状态对齐、异常转 CANCELLED + anomaly 标记 */
export const migrateLegacyOrder = (
  legacy: LegacyOrderShape,
  now: number,
  posterId = 'poster_legacy'
): ErrandOrder => {
  const type = mapLegacyType(legacy.type)
  const stage = mapLegacyStage(legacy.status)
  const createdAt = legacy.createdAt || now
  const promisedDeliverAt = legacy.deadlineAt || createdAt + 45 * 60000
  const evidence = (legacy.evidence || []).map((e, i) => ({
    id: e.id || uid(`ev_mig_${i}`),
    kind: kindOfLabel(e.label),
    note: e.note || e.label || '历史证据',
    placeholder: true,
    at: e.at || createdAt,
    by: (kindOfLabel(e.label) === 'pickup' ? 'runner' : 'runner') as 'poster' | 'runner' | 'system'
  }))
  const order: ErrandOrder = {
    id: legacy.id || uid('ord_mig'),
    no: legacy.no || `CE${String(createdAt).slice(-8)}`,
    type,
    title: legacy.title || '历史订单',
    desc: legacy.desc || '',
    pickup: {
      address: legacy.fromWhere || '历史取件点',
      note: type === 'takeout' ? '取餐点（历史数据）' : type === 'deliver' ? '物品描述（历史数据）' : undefined
    },
    dropoff: { address: legacy.address || '历史送达点' },
    posterId: legacy.posterId || posterId,
    posterName: legacy.senderName || '历史发单方',
    runnerId: legacy.runnerId,
    runnerName: legacy.runnerName,
    bounty: legacy.bounty === undefined ? 8 : legacy.bounty,
    creditRequirement: 80,
    stage,
    createdAt,
    promisedDeliverAt,
    acceptedAt: legacy.acceptedAt,
    pickedAt: legacy.pickedAt,
    deliveredAt: legacy.deliveredAt,
    confirmedAt: legacy.completedAt,
    completedAt: legacy.completedAt,
    cancelledAt: stage === 'CANCELLED' ? legacy.completedAt || now : undefined,
    evidence,
    timeline: [],
    ratingByPoster: legacy.rating
      ? {
          stars: legacy.rating.stars,
          tags: legacy.rating.tags || [],
          comment: legacy.rating.comment || '',
          at: legacy.rating.at || createdAt,
          by: 'poster'
        }
      : undefined,
    system: {
      createdAt,
      acceptedAt: legacy.acceptedAt,
      pickedAt: legacy.pickedAt,
      deliveredAt: legacy.deliveredAt,
      promisedDeliverAt,
      actualDeliverAt: legacy.deliveredAt,
      overdueMinutes:
        legacy.deliveredAt && legacy.deliveredAt > promisedDeliverAt
          ? Math.round((legacy.deliveredAt - promisedDeliverAt) / 60000)
          : 0,
      statusLog: [],
      gpsTrail: []
    },
    anomaly:
      stage === 'DISPUTED'
        ? {
            kind: normalizeAnomaly(legacy.abnormalKind),
            raisedBy: 'system',
            claim: '历史异常订单迁移，待人工复核',
            at: legacy.completedAt || now,
            evidence: [],
            pending: true,
            fromStage: 'CONFIRMING'
          }
        : undefined,
    source: 'migration',
    revision: 1
  }
  order.timeline = [
    makeTimeline(order, '历史订单迁移', '系统', createdAt, `原类型 ${legacy.type || '未知'} → ${type}`)
  ]
  return order
}

export interface LegacyRunnerShape {
  id: string
  name: string
  credit?: number
}

export interface LegacyStateShape {
  orders: LegacyOrderShape[]
  runners?: LegacyRunnerShape[]
  senderName?: string
  posterId?: string
  currentRunnerId?: string
}

export interface MigrationReport {
  totalOrders: number
  typeMapping: { from: string; to: ErrandType }[]
  expressRemoved: number
  abnormalToDisputed: number
  creditCarryover: { userId: string; role: CreditRole; from: number; to: number }[]
}

export interface MigrationResult {
  state: ErrandState
  report: MigrationReport
}

/**
 * 迁移历史数据到新数据层：订单类型收敛 + 单一 credit 拆到 credit_runner，
 * 用 legacy_carryover 流水补记差额，保证「初始分 + Σ流水 = 当前分」对账成立。
 */
export const migrateLegacyState = (
  legacy: LegacyStateShape,
  now: number
): MigrationResult => {
  const state = createEmptyState()
  const posterId = legacy.posterId || 'poster_legacy'
  const posterName = legacy.senderName || '历史发单方'
  ensureUser(state.credit, posterId, posterName)

  const report: MigrationReport = {
    totalOrders: legacy.orders.length,
    typeMapping: [],
    expressRemoved: 0,
    abnormalToDisputed: 0,
    creditCarryover: []
  }
  const mappingSeen = new Set<string>()

  state.orders = legacy.orders.map((l) => {
    const order = migrateLegacyOrder(l, now, posterId)
    if (!mappingSeen.has(l.type || '')) {
      mappingSeen.add(l.type || '')
      report.typeMapping.push({ from: l.type || '未知', to: order.type })
    }
    if ((l.type || '').toLowerCase() === 'express') report.expressRemoved += 1
    if (mapLegacyStage(l.status) === 'DISPUTED') report.abnormalToDisputed += 1
    if (order.runnerId) ensureUser(state.credit, order.runnerId, order.runnerName)
    return order
  })

  ;(legacy.runners || []).forEach((r) => {
    ensureUser(state.credit, r.id, r.name)
    if (r.credit !== undefined && r.credit !== INITIAL_CREDIT) {
      const res = grantCredit(state.credit, {
        userId: r.id,
        userName: r.name,
        role: 'runner',
        event: 'legacy_carryover',
        orderId: `legacy_${r.id}`,
        orderNo: '迁移',
        now,
        deltaOverride: r.credit - INITIAL_CREDIT,
        reasonCode: 'migration',
        note: `原单一信用分 ${r.credit} 迁移为跑腿员信用分`
      })
      if (res.ok) {
        report.creditCarryover.push({
          userId: r.id,
          role: 'runner',
          from: r.credit,
          to: res.data.scoreAfter
        })
      }
    }
  })

  state.version = ERRAND_STATE_VERSION
  state.revision = 1
  return { state, report }
}
