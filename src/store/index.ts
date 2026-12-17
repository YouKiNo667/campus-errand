import Taro from '@tarojs/taro'
import { useEffect, useState } from 'react'
import type {
  AppState,
  Dispute,
  Order,
  OrderStatus,
  ProblemEntry,
  Rating,
  Role,
  Severity
} from '../types'
import { STORAGE_KEY } from '../constants'
import { createSeedState, makeOrder, makeProblem, pushTimeline } from './factory'
import { SCENARIO_MAP } from './scenarios'
import { clamp, evaluateAccept, isSuspiciousRating, nowOf } from '../utils/rules'
import { uid } from '../utils/format'

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v))

const load = (): AppState => {
  try {
    const raw = Taro.getStorageSync(STORAGE_KEY)
    if (raw) {
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
      if (parsed && parsed.version === 2 && Array.isArray(parsed.orders)) {
        return { ...parsed, toast: null, scenario: parsed.scenario || null }
      }
    }
  } catch (e) {
    // 忽略损坏的本地缓存，回落到演示数据
  }
  return createSeedState()
}

let state: AppState = load()
const listeners = new Set<() => void>()
let toastTimer: ReturnType<typeof setTimeout> | null = null

const persist = () => {
  try {
    Taro.setStorageSync(STORAGE_KEY, JSON.stringify({ ...state, toast: null }))
  } catch (e) {
    // 本地存储不可用时静默降级为内存态
  }
}

const commit = (next: AppState) => {
  state = { ...next }
  persist()
  listeners.forEach((fn) => fn())
}

const mutate = (fn: (draft: AppState) => void) => {
  const draft = clone(state)
  fn(draft)
  commit(draft)
}

export const subscribe = (fn: () => void) => {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

export const getState = () => state

export const useStore = () => {
  const [snapshot, setSnapshot] = useState<AppState>(state)
  useEffect(() => {
    setSnapshot(state)
    return subscribe(() => setSnapshot({ ...state }))
  }, [])
  return snapshot
}

const toast = (text: string, tone: 'normal' | 'success' | 'danger' = 'normal') => {
  const t = { id: uid('toast'), text, tone }
  state = { ...state, toast: t }
  listeners.forEach((fn) => fn())
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    if (state.toast && state.toast.id === t.id) {
      state = { ...state, toast: null }
      listeners.forEach((fn) => fn())
    }
  }, 2200)
}

const log = (
  d: AppState,
  scene: string,
  severity: Severity,
  text: string,
  role: string,
  orderNo?: string
) => {
  d.problems = [makeProblem(scene, severity, text, role, Date.now(), orderNo), ...d.problems]
}

const getOrder = (d: AppState, id: string) => d.orders.find((o) => o.id === id)
const getRunner = (d: AppState, id: string) => d.runners.find((r) => r.id === id)

export interface ActionFeedback {
  ok: boolean
  message: string
}

export const actions = {
  setRole(role: Role) {
    mutate((d) => {
      d.role = role
    })
  },

  setClockMode(mode: 'day' | 'night') {
    mutate((d) => {
      d.clockMode = mode
    })
    toast(mode === 'night' ? '已切换到 22:41 夜间时段' : '已恢复真实时间', 'normal')
  },

  showToast(text: string, tone: 'normal' | 'success' | 'danger' = 'normal') {
    toast(text, tone)
  },

  dismissToast() {
    state = { ...state, toast: null }
    listeners.forEach((fn) => fn())
  },

  createOrder(input: {
    type: Order['type']
    title: string
    desc: string
    fromWhere: string
    address: string
    bounty: number
    minutes: number
    flags: string[]
  }): ActionFeedback {
    const now = nowOf(state.clockMode)
    const order = makeOrder({
      now,
      type: input.type,
      title: input.title,
      desc: input.desc,
      fromWhere: input.fromWhere,
      address: input.address,
      senderName: state.senderName,
      bounty: input.bounty,
      minutes: input.minutes,
      source: 'user',
      redlineFlags: input.flags
    })
    mutate((d) => {
      d.orders = [order, ...d.orders]
      if (input.flags.length) {
        log(
          d,
          '发单校验',
          'minor',
          `发布时命中提示：${input.flags.join('；')}`,
          '发单方',
          order.no
        )
      }
    })
    toast('需求已发布，等待跑腿员接单', 'success')
    return { ok: true, message: order.id }
  },

  acceptOrder(orderId: string, runnerId?: string): ActionFeedback {
    const rid = runnerId || state.currentRunnerId
    let result: ActionFeedback = { ok: false, message: '' }
    mutate((d) => {
      const order = getOrder(d, orderId)
      const runner = getRunner(d, rid)
      if (!order || !runner) {
        result = { ok: false, message: '订单不存在' }
        return
      }
      const now = nowOf(d.clockMode)
      const verdict = evaluateAccept(order, runner, now)
      if (!verdict.ok) {
        const knownRunner = order.runnerName
        log(
          d,
          verdict.code === 'taken' ? '抢单冲突' : '接单拦截',
          verdict.code === 'taken' ? 'major' : verdict.code === 'redline' || verdict.code === 'frozen' ? 'blocker' : 'minor',
          verdict.code === 'taken'
            ? `${runner.name} 点击接单时订单 ${order.no} 已被${knownRunner || '其他跑腿员'}接走，端上仅提示「手慢了」，没有锁单与排队候补机制。`
            : `${runner.name} 接单被拦截：${verdict.reason}`,
          '跑腿员',
          order.no
        )
        result = { ok: false, message: verdict.reason || '接单失败' }
        return
      }
      order.status = 'ACCEPTED'
      order.runnerId = runner.id
      order.runnerName = runner.name
      order.acceptedAt = now
      pushTimeline(order, '跑腿员接单', runner.name, now, {
        detail: '请在 5 分钟内到达取件点'
      })
      result = { ok: true, message: '接单成功，请尽快取件' }
    })
    toast(result.message, result.ok ? 'success' : 'danger')
    return result
  },

  pickOrder(orderId: string): ActionFeedback {
    let result: ActionFeedback = { ok: false, message: '' }
    mutate((d) => {
      const order = getOrder(d, orderId)
      if (!order) return
      if (order.status !== 'ACCEPTED') {
        result = { ok: false, message: '当前状态不能取件' }
        return
      }
      const now = nowOf(d.clockMode)
      order.status = 'PICKED'
      order.pickedAt = now
      order.evidence = [
        ...order.evidence,
        {
          id: uid('ev'),
          label: '取件照片',
          note: `已取到物品 · ${order.fromWhere}`,
          tint: Math.floor(Math.random() * 4),
          at: now
        }
      ]
      pushTimeline(order, '取件拍照留证', order.runnerName || '跑腿员', now, {
        detail: '照片已上传，可开始配送',
        tone: 'success'
      })
      result = { ok: true, message: '取件成功，照片已留证' }
    })
    toast(result.message, result.ok ? 'success' : 'danger')
    return result
  },

  startDelivery(orderId: string): ActionFeedback {
    let result: ActionFeedback = { ok: false, message: '' }
    mutate((d) => {
      const order = getOrder(d, orderId)
      if (!order) return
      if (order.status !== 'PICKED') {
        result = { ok: false, message: '请先完成取件拍照' }
        return
      }
      const now = nowOf(d.clockMode)
      order.status = 'DELIVERING'
      pushTimeline(order, '开始配送', order.runnerName || '跑腿员', now, {
        detail: `目的地：${order.address}`
      })
      result = { ok: true, message: '已开始配送' }
    })
    toast(result.message, result.ok ? 'success' : 'danger')
    return result
  },

  deliverOrder(orderId: string): ActionFeedback {
    let result: ActionFeedback = { ok: false, message: '' }
    mutate((d) => {
      const order = getOrder(d, orderId)
      if (!order) return
      if (order.status !== 'DELIVERING') {
        result = { ok: false, message: '当前状态不能送达' }
        return
      }
      const hasDeliveryPhoto = order.evidence.some((e) => e.label === '送达照片')
      if (!hasDeliveryPhoto) {
        log(
          d,
          '送达证据',
          'major',
          `订单 ${order.no} 未上传送达照片就点击送达，被系统拦截；提示文案未说明需要拍到门牌/交接点。`,
          '跑腿员',
          order.no
        )
        result = { ok: false, message: '证据不足：请先上传送达照片' }
        return
      }
      const now = nowOf(d.clockMode)
      order.status = 'DELIVERED'
      order.deliveredAt = now
      if (now > order.deadlineAt) {
        order.lateMinutes = Math.round((now - order.deadlineAt) / 60000)
      }
      pushTimeline(order, '送达待确认', order.runnerName || '跑腿员', now, {
        detail: '已进入待确认，等待发单方确认收货',
        tone: 'success'
      })
      // 送达后立即进入待确认，状态机上「已送达」作为一次记录节点
      order.status = 'CONFIRMING'
      result = { ok: true, message: '已送达，等待发单方确认' }
    })
    toast(result.message, result.ok ? 'success' : 'danger')
    return result
  },

  addEvidence(orderId: string, label = '送达照片', note = '送达交接点照片（占位图模拟）'): ActionFeedback {
    let ok = false
    mutate((d) => {
      const order = getOrder(d, orderId)
      if (!order) return
      order.evidence = [
        ...order.evidence,
        {
          id: uid('ev'),
          label,
          note,
          tint: Math.floor(Math.random() * 4),
          at: Date.now()
        }
      ]
      ok = true
    })
    return { ok, message: ok ? '照片已上传' : '订单不存在' }
  },

  confirmOrder(orderId: string): ActionFeedback {
    let result: ActionFeedback = { ok: false, message: '' }
    mutate((d) => {
      const order = getOrder(d, orderId)
      if (!order) return
      if (order.status !== 'CONFIRMING' && order.status !== 'DELIVERED') {
        result = { ok: false, message: '当前状态不能确认' }
        return
      }
      const now = nowOf(d.clockMode)
      order.status = 'COMPLETED'
      order.completedAt = now
      if (order.runnerId) {
        const runner = getRunner(d, order.runnerId)
        if (runner) {
          runner.credit = clamp(runner.credit + 2, 0, 100)
          runner.done += 1
        }
      }
      pushTimeline(order, '发单方确认收货', order.senderName, now, {
        detail: `悬赏 ${order.bounty} 元已结算，跑腿员信用 +2`,
        tone: 'success'
      })
      result = { ok: true, message: '已确认收货，悬赏已结算' }
    })
    toast(result.message, result.ok ? 'success' : 'danger')
    return result
  },

  cancelOrder(orderId: string, by: Role, reason: string): ActionFeedback {
    let result: ActionFeedback = { ok: false, message: '' }
    mutate((d) => {
      const order = getOrder(d, orderId)
      if (!order) return
      if (!['PENDING', 'ACCEPTED'].includes(order.status)) {
        result = { ok: false, message: '当前状态不能取消，请申请仲裁' }
        return
      }
      const fromStatus = order.status
      const fee = fromStatus === 'ACCEPTED' ? 3 : 0
      const now = nowOf(d.clockMode)
      order.status = 'ABNORMAL'
      order.abnormalKind = 'no_show'
      order.cancellation = { by, reason, fee }
      pushTimeline(order, by === 'sender' ? '发单方取消订单' : '跑腿员取消订单', by === 'sender' ? order.senderName : order.runnerName || '跑腿员', now, {
        detail: reason + (fee ? `，补偿跑腿员 ${fee} 元` : '，未产生补偿'),
        tone: 'danger'
      })
      log(
        d,
        '临时取消',
        fee ? 'major' : 'minor',
        `订单 ${order.no} 在「${fromStatus === 'PENDING' ? '待接单' : '已接单'}」后被${by === 'sender' ? '发单方' : '跑腿员'}取消（${reason}），补偿 ${fee} 元；取消动作没有二次确认。`,
        by === 'sender' ? '发单方' : '跑腿员',
        order.no
      )
      result = { ok: true, message: '订单已取消' }
    })
    toast(result.message, result.ok ? 'success' : 'danger')
    return result
  },

  rateOrder(orderId: string, rating: Omit<Rating, 'at' | 'flagged'>): ActionFeedback {
    mutate((d) => {
      const order = getOrder(d, orderId)
      if (!order) return
      const full: Rating = { ...rating, at: Date.now() }
      full.flagged = isSuspiciousRating(full)
      order.rating = full
      const now = Date.now()
      pushTimeline(order, '发单方完成评价', order.senderName, now, {
        detail: `${rating.stars} 星${rating.tags.length ? ' · ' + rating.tags.join('/') : ''}${
          rating.comment ? ' · ' + rating.comment : ''
        }`,
        tone: rating.stars >= 4 ? 'success' : 'warn'
      })
      if (order.runnerId) {
        const runner = getRunner(d, order.runnerId)
        if (runner) {
          runner.credit = clamp(runner.credit + (rating.stars >= 4 ? 2 : -3), 0, 100)
        }
      }
      if (full.flagged) {
        log(
          d,
          '恶意差评',
          'major',
          `订单 ${order.no} 收到 ${rating.stars} 星评价，无标签、说明过短，系统仅标记为「疑似异常」，未拦截计分。`,
          '发单方',
          order.no
        )
      }
    })
    toast('评价已提交', 'success')
    return { ok: true, message: 'ok' }
  },

  openDispute(input: {
    orderId: string
    kind: NonNullable<Order['abnormalKind']>
    claim: string
    claimedBy: Role
  }): ActionFeedback {
    let result: ActionFeedback = { ok: false, message: '' }
    mutate((d) => {
      const order = getOrder(d, input.orderId)
      if (!order) return
      if (order.disputeId && d.disputes.some((x) => x.id === order.disputeId && x.status === 'open')) {
        result = { ok: false, message: '该订单已有进行中的争议' }
        return
      }
      const dispute: Dispute = {
        id: uid('dp'),
        orderId: order.id,
        orderNo: order.no,
        kind: input.kind,
        claim: input.claim,
        claimedBy: input.claimedBy,
        status: 'open',
        creditDelta: 0,
        compensation: 0,
        createdAt: Date.now()
      }
      d.disputes = [dispute, ...d.disputes]
      order.disputeId = dispute.id
      order.status = 'ABNORMAL'
      order.abnormalKind = input.kind
      pushTimeline(order, '发起争议，进入平台仲裁', input.claimedBy === 'sender' ? order.senderName : order.runnerName || '跑腿员', Date.now(), {
        detail: input.claim,
        tone: 'danger'
      })
      log(
        d,
        '争议受理',
        'blocker',
        `订单 ${order.no} 进入争议（${input.claim}），当前没有定损标准与举证清单，判责完全依赖人工。`,
        input.claimedBy === 'sender' ? '发单方' : '跑腿员',
        order.no
      )
      result = { ok: true, message: '已提交，等待平台判责' }
    })
    toast(result.message, result.ok ? 'success' : 'danger')
    return result
  },

  resolveDispute(
    disputeId: string,
    input: {
      fault: Dispute['fault']
      creditDelta: number
      compensation: number
      resolution: string
    }
  ): ActionFeedback {
    mutate((d) => {
      const dispute = d.disputes.find((x) => x.id === disputeId)
      if (!dispute) return
      dispute.status = 'resolved'
      dispute.fault = input.fault
      dispute.creditDelta = input.creditDelta
      dispute.compensation = input.compensation
      dispute.resolution = input.resolution
      dispute.resolvedAt = Date.now()
      const order = getOrder(d, dispute.orderId)
      if (order) {
        const runner = order.runnerId ? getRunner(d, order.runnerId) : undefined
        if (runner && input.creditDelta) {
          runner.credit = clamp(runner.credit + input.creditDelta, 0, 100)
          if (input.creditDelta < 0) runner.complaints += 1
        }
        pushTimeline(order, '平台判责完成', '平台仲裁', Date.now(), {
          detail: `${input.resolution}${input.creditDelta ? ` · 信用 ${input.creditDelta}` : ''}${
            input.compensation ? ` · 赔付 ${input.compensation} 元` : ''
          }`,
          tone: input.fault === 'runner' ? 'danger' : 'warn'
        })
      }
      log(
        d,
        '仲裁处理',
        'info',
        `争议 ${dispute.orderNo} 已判责：${input.resolution}（信用 ${input.creditDelta}，赔付 ${input.compensation} 元）。判责结果未沉淀为规则，同类争议仍需人工。`,
        '平台',
        dispute.orderNo
      )
    })
    toast('判责结果已归档', 'success')
    return { ok: true, message: 'ok' }
  },

  toggleFreeze(runnerId: string): ActionFeedback {
    let message = ''
    mutate((d) => {
      const runner = getRunner(d, runnerId)
      if (!runner) return
      runner.frozen = !runner.frozen
      message = `${runner.name} 已${runner.frozen ? '冻结' : '解冻'}`
      log(
        d,
        '账号冻结',
        runner.frozen ? 'major' : 'info',
        `${runner.name}（信用 ${runner.credit}）账号${runner.frozen ? '被冻结，进行中的订单不会自动改派' : '已解冻恢复接单'}。`,
        '平台'
      )
    })
    toast(message, 'normal')
    return { ok: true, message }
  },

  addProblem(text: string, severity: Severity, scene = '手动记录'): ActionFeedback {
    mutate((d) => {
      d.problems = [makeProblem(scene, severity, text, '手动', Date.now()), ...d.problems]
    })
    toast('已记录到问题面板', 'success')
    return { ok: true, message: 'ok' }
  },

  removeProblem(id: string) {
    mutate((d) => {
      d.problems = d.problems.filter((p) => p.id !== id)
    })
  },

  clearProblems() {
    mutate((d) => {
      d.problems = []
    })
  },

  loadScenario(key: string) {
    const def = SCENARIO_MAP[key]
    if (!def) return
    mutate((d) => {
      d.scenario = { key, cursor: 0, running: false }
      def.apply(d, 0)
      // 重新载入时旧订单会被替换，顺手清理无主的争议记录
      const validIds = new Set(d.orders.map((o) => o.id))
      d.disputes = d.disputes.filter((x) => validIds.has(x.orderId))
      d.scenario = { key, cursor: 1, running: false }
    })
    toast(`已载入场景：${def.title}`, 'success')
  },

  stepScenario() {
    mutate((d) => {
      if (!d.scenario) return
      const def = SCENARIO_MAP[d.scenario.key]
      if (!def) return
      const cursor = d.scenario.cursor
      if (cursor >= def.steps.length) {
        d.scenario.running = false
        return
      }
      def.apply(d, cursor)
      const next = cursor + 1
      d.scenario = { ...d.scenario, cursor: next, running: d.scenario.running && next < def.steps.length }
    })
  },

  setScenarioRunning(running: boolean) {
    mutate((d) => {
      if (!d.scenario) return
      d.scenario.running = running
    })
  },

  closeScenario() {
    mutate((d) => {
      d.scenario = null
    })
  },

  resetDemo() {
    const seed = createSeedState()
    seed.role = state.role
    seed.clockMode = state.clockMode
    commit(seed)
    toast('演示数据已重置', 'success')
  }
}

export const helpers = {
  currentRunner(d: AppState) {
    return d.runners.find((r) => r.id === d.currentRunnerId) || d.runners[0]
  },
  orderOfRunner(orders: Order[], runnerId: string) {
    return orders.filter((o) => o.runnerId === runnerId)
  },
  statusCount(orders: Order[], status: OrderStatus) {
    return orders.filter((o) => o.status === status).length
  },
  openDisputes(d: AppState): Dispute[] {
    return d.disputes.filter((x) => x.status === 'open')
  },
  problemsOf(d: AppState, orderNo: string): ProblemEntry[] {
    return d.problems.filter((p) => p.orderNo === orderNo)
  }
}
