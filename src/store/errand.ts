/**
 * 新数据层 store（与旧 src/store/index.ts 完全隔离，互不影响）
 * - 独立 storage key：campus_errand_rules_v3
 * - 新能力全部通过新增导出提供，旧 store 导出保持不变
 */
import Taro from '@tarojs/taro'
import { useEffect, useState } from 'react'
import type {
  CreditRole,
  ErrandOrder,
  ErrandState,
  PublishOrderInput
} from '../services/types'
import { ERRAND_STATE_VERSION, ERRAND_STORAGE_KEY } from '../services/constants'
import {
  acceptOrder as acceptOrderOp,
  autoCancelExpiredOrders as autoCancelExpiredOrdersOp,
  autoConfirmDue,
  cancelOrder as cancelOrderOp,
  confirmOrder as confirmOrderOp,
  createEmptyState,
  escalateDisputes as escalateDisputesOp,
  getOrderById,
  markDelivered as markDeliveredOp,
  pickOrder as pickOrderOp,
  publishOrder as publishOrderOp,
  raiseAnomaly as raiseAnomalyOp,
  rateOrder as rateOrderOp,
  resolveAnomaly as resolveAnomalyOp,
  setCreditRequirement as setCreditRequirementOp,
  startDelivery as startDeliveryOp
} from '../services/orders'
import {
  openAppeal as openAppealOp,
  resolveAppeal as resolveAppealOp
} from '../services/arbitration'
import { getScore, creditHistory } from '../services/credit'
import {
  buildOrderSections,
  canAcceptCard,
  disputedOrders,
  hallOrders,
  ordersOfPoster,
  ordersOfRunner,
  runnerTaskOrders
} from '../services/selectors'
import { checkRunnerCredit, creditRequirementCardText } from '../services/validation'
import { buildMockErrandState, DEFAULT_ACCOUNT, MOCK_ACCOUNTS } from '../mock'
import { migrateLegacyState, type LegacyStateShape } from '../services/migration'
import type { RuleResult } from '../services/codes'
import type { CancelOrderInput } from '../services/types'

const load = (): ErrandState => {
  try {
    const raw = Taro.getStorageSync(ERRAND_STORAGE_KEY)
    if (raw) {
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
      if (
        parsed &&
        parsed.version === ERRAND_STATE_VERSION &&
        Array.isArray(parsed.orders) &&
        parsed.credit
      ) {
        return parsed as ErrandState
      }
    }
  } catch (e) {
    // 本地缓存损坏时回落到演示数据
  }
  return buildMockErrandState().state
}

let state: ErrandState = load()
const listeners = new Set<() => void>()

const persist = () => {
  try {
    Taro.setStorageSync(ERRAND_STORAGE_KEY, JSON.stringify(state))
  } catch (e) {
    // 本地存储不可用时降级为内存态
  }
}

const commit = (next: ErrandState) => {
  state = next
  persist()
  listeners.forEach((fn) => fn())
}

export const subscribeErrand = (fn: () => void) => {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

export const getErrandState = () => state

export const useErrandState = () => {
  const [snapshot, setSnapshot] = useState<ErrandState>(state)
  useEffect(() => {
    setSnapshot(state)
    return subscribeErrand(() => setSnapshot({ ...state }))
  }, [])
  return snapshot
}

const commitResult = <D extends { state: ErrandState }>(result: RuleResult<D>): RuleResult<D> => {
  if (result.ok) commit(result.data.state)
  return result
}

/** 演示账号：同一账号同时是发单方与跑腿员，两种身份各一套信用分 */
export const defaultAccount = DEFAULT_ACCOUNT
export const defaultPoster = { id: DEFAULT_ACCOUNT.id, name: DEFAULT_ACCOUNT.name }
export const defaultRunner = DEFAULT_ACCOUNT

export const errandActions = {
  /** 发布订单（缺省发单方 = 演示账号 p1） */
  publishOrder(
    input: Omit<PublishOrderInput, 'posterId' | 'posterName'> & {
      posterId?: string
      posterName?: string
    },
    now = Date.now()
  ) {
    return commitResult(
      publishOrderOp(
        state,
        {
          ...input,
          posterId: input.posterId || defaultPoster.id,
          posterName: input.posterName || defaultPoster.name
        },
        now
      )
    )
  },

  /** 原子接单：runnerId 缺省为演示跑腿员 r1；idempotencyKey 保证重复提交幂等 */
  acceptOrder(
    input: {
      orderId: string
      runnerId?: string
      runnerName?: string
      idempotencyKey?: string
      expectedRevision?: number
      now?: number
    }
  ) {
    const runnerId = input.runnerId || defaultRunner.id
    const profile = MOCK_ACCOUNTS.find((r) => r.id === runnerId)
    return commitResult(
      acceptOrderOp(state, {
        orderId: input.orderId,
        runnerId,
        runnerName: input.runnerName || profile?.name,
        now: input.now || Date.now(),
        idempotencyKey: input.idempotencyKey,
        expectedRevision: input.expectedRevision,
        runnerFrozen: profile?.frozen
      })
    )
  },

  pickOrder(orderId: string, runnerId?: string, now = Date.now()) {
    return commitResult(
      pickOrderOp(state, { orderId, runnerId: runnerId || defaultRunner.id, now })
    )
  },

  startDelivery(orderId: string, runnerId?: string, now = Date.now()) {
    return commitResult(
      startDeliveryOp(state, { orderId, runnerId: runnerId || defaultRunner.id, now })
    )
  },

  markDelivered(
    orderId: string,
    input?: { note?: string; url?: string },
    runnerId?: string,
    now = Date.now()
  ) {
    return commitResult(
      markDeliveredOp(state, {
        orderId,
        runnerId: runnerId || defaultRunner.id,
        now,
        evidence: input?.note
          ? { kind: 'delivery', note: input.note, url: input.url }
          : undefined
      })
    )
  },

  /** 发单方确认收货（缺省 = 演示发单方 p1） */
  confirmOrder(orderId: string, posterId?: string, now = Date.now()) {
    return commitResult(
      confirmOrderOp(state, { orderId, posterId: posterId || defaultPoster.id, now })
    )
  },

  /** 处理 24h 自动确认（进页面或定时调用一次即可） */
  autoConfirm(now = Date.now()) {
    return commitResult(autoConfirmDue(state, now))
  },

  /**
   * R-12 到期无人接单自动取消：进入订单/大厅/任务/详情页时调用一次，
   * 配合 30 秒轮询（AUTO_CANCEL_CHECK_INTERVAL_MS）即为演示版双保险；重复调用幂等。
   */
  autoCancelExpiredOrders(now = Date.now()) {
    return commitResult(autoCancelExpiredOrdersOp(state, now))
  },

  cancelOrder(input: CancelOrderInput) {
    return commitResult(cancelOrderOp(state, input))
  },

  rateOrder(input: {
    orderId: string
    by: 'poster' | 'runner'
    stars: number
    tags?: string[]
    comment?: string
    now?: number
  }) {
    return commitResult(
      rateOrderOp(state, {
        ...input,
        now: input.now || Date.now()
      })
    )
  },

  raiseAnomaly(input: Parameters<typeof raiseAnomalyOp>[1]) {
    return commitResult(raiseAnomalyOp(state, input))
  },

  resolveAnomaly(input: Parameters<typeof resolveAnomalyOp>[1]) {
    return commitResult(resolveAnomalyOp(state, input))
  },

  /** 争议超时升级（48h 未裁决 → escalated），不会自动确认或结算 */
  escalateDisputes(now = Date.now()) {
    return commitResult(escalateDisputesOp(state, now))
  },

  submitAppeal(input: Parameters<typeof openAppealOp>[1]) {
    return commitResult(openAppealOp(state, input))
  },

  resolveAppeal(input: Parameters<typeof resolveAppealOp>[1]) {
    return commitResult(resolveAppealOp(state, input))
  },

  setCreditRequirement(orderId: string, value: number, posterId?: string, now = Date.now()) {
    return commitResult(
      setCreditRequirementOp(state, {
        orderId,
        posterId: posterId || defaultPoster.id,
        value,
        now
      })
    )
  },

  /** 导入旧 store 状态：自动完成 express → deliver 等类型迁移 */
  importLegacy(legacy: LegacyStateShape, now = Date.now()) {
    const { state: migrated, report } = migrateLegacyState(legacy, now)
    commit(migrated)
    return report
  },

  resetDemo(now = Date.now()) {
    const { state: seed } = buildMockErrandState(now)
    commit(seed)
  },

  /** 清空全部订单，保留账号信用（用于现场从零演示） */
  clearOrders() {
    const next = createEmptyState()
    next.credit = state.credit
    commit(next)
  }
}

export const errandHelpers = {
  order(d: ErrandState, orderId: string) {
    return getOrderById(d, orderId)
  },
  posterOrders(d: ErrandState, posterId: string) {
    return ordersOfPoster(d.orders, posterId)
  },
  runnerOrders(d: ErrandState, runnerId: string) {
    return ordersOfRunner(d.orders, runnerId)
  },
  posterSections(d: ErrandState, posterId: string, now: number, expanded = false) {
    return buildOrderSections(ordersOfPoster(d.orders, posterId), {
      view: 'poster',
      now,
      expanded
    })
  },
  runnerSections(d: ErrandState, runnerId: string, now: number, expanded = false) {
    return buildOrderSections(runnerTaskOrders(d.orders, runnerId), {
      view: 'runner',
      now,
      expanded
    })
  },
  /**
   * R-13 抢单大厅：硬过滤本人发布的单与已超时单，不返回置灰自单；
   * 页头计数直接用返回数组长度（hallCount 与之同源）。
   */
  hall(d: ErrandState, runnerId: string, now: number) {
    const score = getScore(d.credit, runnerId, 'runner')
    return hallOrders(d.orders, runnerId, now).map((order) => {
      const credit = checkRunnerCredit(order, score)
      return {
        order,
        runnerScore: score,
        canAccept: canAcceptCard(order, score, now),
        creditBlocked: !credit.ok,
        creditHint: credit.ok ? '' : creditRequirementCardText(order, score),
        creditDetail: credit.ok ? null : credit
      }
    })
  },
  /** 大厅页头计数：与 hall() 同源，过滤自单后计数与卡片天然一致 */
  hallCount(d: ErrandState, runnerId: string, now: number) {
    return hallOrders(d.orders, runnerId, now).length
  },
  /** R-13 我的任务：本人作为跑腿员的单（排除本人发布的单） */
  runnerTasks(d: ErrandState, runnerId: string) {
    return runnerTaskOrders(d.orders, runnerId)
  },
  credits(d: ErrandState, userId: string) {
    return {
      poster: getScore(d.credit, userId, 'poster'),
      runner: getScore(d.credit, userId, 'runner')
    }
  },
  /** 当前登录账号（两套分同屏只展示该账号自己的） */
  account(d: ErrandState, userId: string) {
    const user = d.credit.users[userId]
    return {
      userId,
      name: user?.name || userId,
      poster: getScore(d.credit, userId, 'poster'),
      runner: getScore(d.credit, userId, 'runner')
    }
  },
  /** 全部账号（后台/仲裁台用，页面「我的」不得并排展示他人） */
  accounts(d: ErrandState) {
    return Object.keys(d.credit.users).map((id) => ({
      userId: id,
      name: d.credit.users[id].name,
      poster: d.credit.users[id].poster,
      runner: d.credit.users[id].runner
    }))
  },
  creditHistory(d: ErrandState, userId: string, role: CreditRole) {
    return creditHistory(d.credit, userId, role)
  },
  /** 争议待处理队列（平台仲裁台） */
  disputes(d: ErrandState) {
    return disputedOrders(d.orders)
  },
  orders: (d: ErrandState): ErrandOrder[] => d.orders
}
