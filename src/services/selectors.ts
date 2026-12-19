/**
 * 列表分区选择器（R-02 / R-03）：发单方订单列表与跑腿员任务列表共用同一套状态归属函数。
 * 只做数据层，不含任何 UI。
 */
import type { ErrandOrder, OrderStage } from './types'
import { AUTO_CANCEL_TEXT, CANCEL_REASON_LABEL, POSTER_ACTIVE_PRIORITY, STAGE_META } from './constants'

export type ListSection = 'active' | 'completed'

export const ACTIVE_STAGES: OrderStage[] = [
  'OPEN',
  'ACCEPTED',
  'PICKED',
  'DELIVERING',
  'DELIVERED',
  'CONFIRMING'
]

export const COMPLETED_STAGES: OrderStage[] = ['DONE', 'CANCELLED']

/** 唯一状态归属函数：两端禁止各写一套 */
export const sectionOfStage = (stage: OrderStage): ListSection => STAGE_META[stage].section

export const listSectionOf = (order: Pick<ErrandOrder, 'stage'>): ListSection =>
  sectionOfStage(order.stage)

/**
 * 超时口径（QA 第四轮）：
 * - 未送达阶段（OPEN/ACCEPTED/PICKED/DELIVERING）：用「当前时间 vs 承诺送达时间」，超时才标记；
 * - 已送达及之后（DELIVERED/CONFIRMING/DONE）：用「实际送达时间 vs 承诺送达时间」，按时不标记；
 * - DISPUTED 单独展示争议状态，不叠加超时结论；CANCELLED 不展示。
 */
export type TimingPhase = 'pending' | 'delivered' | 'disputed' | 'closed'

export const DELIVERED_STAGES: OrderStage[] = ['DELIVERED', 'CONFIRMING', 'DONE']

export const timingPhaseOf = (stage: OrderStage): TimingPhase => {
  if (stage === 'DISPUTED') return 'disputed'
  if (stage === 'CANCELLED') return 'closed'
  return DELIVERED_STAGES.includes(stage) ? 'delivered' : 'pending'
}

/** 迟到分钟数：只有已送达且存在 deliveredAt 才计算；缺失 deliveredAt 返回 undefined */
export const lateMinutesOf = (
  order: Pick<ErrandOrder, 'stage' | 'deliveredAt' | 'promisedDeliverAt'>
): number | undefined => {
  if (!DELIVERED_STAGES.includes(order.stage)) return undefined
  if (order.deliveredAt === undefined || order.deliveredAt === null) return undefined
  return Math.max(0, Math.round((order.deliveredAt - order.promisedDeliverAt) / 60000))
}

export const isOverdue = (
  order: Pick<ErrandOrder, 'stage' | 'promisedDeliverAt' | 'deliveredAt'>,
  now: number
) => {
  const phase = timingPhaseOf(order.stage)
  if (phase === 'pending') return now > order.promisedDeliverAt
  if (phase === 'delivered') {
    const late = lateMinutesOf(order)
    return late !== undefined && late > 0
  }
  return false
}

/** 订单卡片上的时间状态文案；不适用时返回空串（前端不渲染该行） */
export const timingText = (
  order: Pick<ErrandOrder, 'stage' | 'promisedDeliverAt' | 'deliveredAt'>,
  now: number
): string => {
  const phase = timingPhaseOf(order.stage)
  if (phase === 'disputed') return '争议中，等待平台裁决'
  if (phase === 'closed') return ''
  if (phase === 'delivered') {
    const late = lateMinutesOf(order)
    if (late === undefined) return ''
    return late > 0 ? `实际送达晚 ${late} 分钟` : '按时送达'
  }
  const diff = Math.round((now - order.promisedDeliverAt) / 60000)
  return diff > 0 ? `已超时 ${diff} 分钟` : `剩余 ${Math.abs(diff)} 分钟`
}

export const remainingMinutes = (
  order: Pick<ErrandOrder, 'promisedDeliverAt'>,
  now: number
) => Math.round((order.promisedDeliverAt - now) / 60000)

const sortActiveForPoster = (a: ErrandOrder, b: ErrandOrder) => {
  const pa = POSTER_ACTIVE_PRIORITY[a.stage]
  const pb = POSTER_ACTIVE_PRIORITY[b.stage]
  if (pa !== pb) return pa - pb
  if (a.promisedDeliverAt !== b.promisedDeliverAt) return a.promisedDeliverAt - b.promisedDeliverAt
  return a.createdAt - b.createdAt
}

const sortActiveForRunner = (a: ErrandOrder, b: ErrandOrder, now: number) => {
  const oa = isOverdue(a, now) ? 0 : 1
  const ob = isOverdue(b, now) ? 0 : 1
  if (oa !== ob) return oa - ob
  if (oa === 0) return b.promisedDeliverAt - a.promisedDeliverAt
  if (a.promisedDeliverAt !== b.promisedDeliverAt) return a.promisedDeliverAt - b.promisedDeliverAt
  return a.createdAt - b.createdAt
}

const sortCompleted = (a: ErrandOrder, b: ErrandOrder) =>
  (b.completedAt || b.cancelledAt || 0) - (a.completedAt || a.cancelledAt || 0)

export interface SectionOptions {
  view: 'poster' | 'runner'
  now: number
  /** 已完成分区是否已展开 */
  expanded?: boolean
  /** 展开前展示条数，默认 3 */
  collapseThreshold?: number
}

export interface SectionCounts {
  active: number
  completed: number
  /** 已完成中的真实完成单数（不含已取消） */
  done: number
  cancelled: number
  pendingRating: number
  overdue: number
  income: number
}

export interface OrderSections {
  active: ErrandOrder[]
  completed: ErrandOrder[]
  counts: SectionCounts
  completedCollapsed: boolean
  showCompletedPlaceholder: boolean
  visibleCompleted: ErrandOrder[]
}

const pendingRatingOf = (order: ErrandOrder, view: 'poster' | 'runner') => {
  if (order.stage !== 'DONE') return false
  return view === 'poster' ? !order.ratingByPoster : !order.ratingByRunner
}

const incomeOf = (orders: ErrandOrder[]) =>
  orders
    .filter((o) => o.stage === 'DONE')
    .reduce((sum, o) => sum + (o.bounty || 0), 0)

/**
 * 计算两个分区及页头统计。
 * 发单方与跑腿员传入的 orders 已按身份过滤，分区与排序口径完全一致。
 */
export const buildOrderSections = (
  orders: ErrandOrder[],
  opts: SectionOptions
): OrderSections => {
  const threshold = opts.collapseThreshold === undefined ? 3 : opts.collapseThreshold
  const active = orders
    .filter((o) => listSectionOf(o) === 'active')
    .sort((a, b) =>
      opts.view === 'runner' ? sortActiveForRunner(a, b, opts.now) : sortActiveForPoster(a, b)
    )
  const completed = orders.filter((o) => listSectionOf(o) === 'completed').sort(sortCompleted)

  const counts: SectionCounts = {
    active: active.length,
    completed: completed.length,
    done: completed.filter((o) => o.stage === 'DONE').length,
    cancelled: completed.filter((o) => o.stage === 'CANCELLED').length,
    pendingRating: completed.filter((o) => pendingRatingOf(o, opts.view)).length,
    overdue: active.filter((o) => isOverdue(o, opts.now)).length,
    income: incomeOf(opts.view === 'runner' ? orders : [])
  }

  const completedCollapsed = completed.length > threshold && !opts.expanded
  return {
    active,
    completed,
    counts,
    completedCollapsed,
    showCompletedPlaceholder: completed.length === 0,
    visibleCompleted: completedCollapsed ? completed.slice(0, threshold) : completed
  }
}

/** 页头文案，必须与分区数量一致 */
export const summaryText = (counts: SectionCounts, view: 'poster' | 'runner') =>
  view === 'runner'
    ? `进行中 ${counts.active} 单 · 已完成 ${counts.done} 单 · 收入 ¥${counts.income}`
    : `进行中 ${counts.active} 单 · 待评价 ${counts.pendingRating} 单 · 已完成 ${counts.done} 单`

/** 发单方视角：全部订单；跑腿员视角：与自己相关的订单 */
export const ordersOfPoster = (orders: ErrandOrder[], posterId: string) =>
  orders.filter((o) => o.posterId === posterId)

export const ordersOfRunner = (orders: ErrandOrder[], runnerId: string) =>
  orders.filter((o) => o.runnerId === runnerId)

/** 抢单大厅：仍停留在 OPEN 且未超时的订单（R-13 请用 hallOrders 做本人单硬过滤） */
export const openOrders = (orders: ErrandOrder[]) => orders.filter((o) => o.stage === 'OPEN')

/**
 * R-13 抢单大厅：只返回「可被当前用户接」的订单。
 * 硬过滤掉本人发布的单（不返回置灰卡片、不占排序位、不计入页头计数），
 * 并排除已过承诺时间的单（已超时单由 R-12 结算，不再出现在大厅）。
 */
export const hallOrders = (orders: ErrandOrder[], viewerId: string, now: number) =>
  orders.filter(
    (o) => o.stage === 'OPEN' && o.posterId !== viewerId && now <= o.promisedDeliverAt
  )

/** R-13 我的任务：本人作为跑腿员的单，同时排除本人发布的单（与接口 SELF_CONTRACT 双保险） */
export const runnerTaskOrders = (orders: ErrandOrder[], runnerId: string) =>
  orders.filter((o) => o.runnerId === runnerId && o.posterId !== runnerId)

/** R-13 双保险判断：当前用户是否为该单发单方 */
export const isOwnPost = (order: Pick<ErrandOrder, 'posterId'>, userId: string) =>
  order.posterId === userId

/** R-12：是否为「超时无人接单」自动取消 */
export const isAutoCancelled = (order: Pick<ErrandOrder, 'stage' | 'cancelReason'>) =>
  order.stage === 'CANCELLED' && order.cancelReason === 'no_runner_timeout'

/** 已取消订单的展示文案（区分 R-12 与人工取消）；非取消单返回空串 */
export const cancelText = (
  order: Pick<ErrandOrder, 'stage' | 'cancelReason' | 'cancellation'>
): string => {
  if (order.stage !== 'CANCELLED') return ''
  if (isAutoCancelled(order)) return AUTO_CANCEL_TEXT.card
  const code = order.cancelReason || order.cancellation?.reasonCode
  return code ? `已取消 · ${CANCEL_REASON_LABEL[code]}` : '已取消'
}

/** 托管悬赏展示文案（无托管字段返回空串） */
export const escrowText = (order: Pick<ErrandOrder, 'escrow'>): string => {
  if (!order.escrow) return ''
  if (order.escrow.status === 'refunded') {
    return `悬赏 ¥${order.escrow.amount} ${AUTO_CANCEL_TEXT.refunded}`
  }
  if (order.escrow.status === 'settled') return `悬赏 ¥${order.escrow.amount} 已结算`
  return `悬赏 ¥${order.escrow.amount} 托管中`
}

export const canAcceptCard = (order: ErrandOrder, runnerScore: number, now: number) =>
  order.stage === 'OPEN' &&
  now <= order.promisedDeliverAt &&
  (order.creditRequirement === 0 || runnerScore >= order.creditRequirement)

/** 订单卡片上需要外显的辅助标记 */
export const orderFlags = (order: ErrandOrder, now: number) => ({
  overdue: isOverdue(order, now),
  lateMinutes: lateMinutesOf(order),
  timingText: timingText(order, now),
  awaitingConfirm: order.stage === 'CONFIRMING',
  autoConfirmDeadline:
    order.stage === 'CONFIRMING' && order.deliveredAt !== undefined
      ? order.deliveredAt + 24 * 3600000
      : undefined,
  cancelled: order.stage === 'CANCELLED',
  /** R-12：超时无人接单自动取消（页面显示「超时无人接单，已自动取消」） */
  autoCancelled: isAutoCancelled(order),
  cancelText: cancelText(order),
  escrowText: escrowText(order),
  disputed: order.stage === 'DISPUTED' || (!!order.anomaly && order.anomaly.pending),
  escalated: !!order.anomaly?.escalated
})

/** 争议待处理队列（含超时升级标记），平台仲裁台直接消费 */
export const disputedOrders = (orders: ErrandOrder[]) =>
  orders
    .filter((o) => o.stage === 'DISPUTED')
    .sort((a, b) => (a.anomaly?.at || 0) - (b.anomaly?.at || 0))
