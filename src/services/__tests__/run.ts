/**
 * 规则与数据层可执行验证（无第三方测试框架，node 直接运行）
 * 运行方式见 docs/rules.md「验证命令」。
 */
import type { ErrandOrder, ErrandState, PublishOrderInput } from '../types'
import {
  BOUNTY_MAX,
  BOUNTY_MIN,
  CREDIT_MAX,
  CREDIT_MIN,
  DAILY_POSITIVE_CAP,
  ERRAND_TYPES,
  INITIAL_CREDIT
} from '../constants'
import {
  acceptOrder,
  autoCancelExpiredOrders,
  autoConfirmDue,
  confirmOrder,
  createEmptyState,
  escalateDisputes,
  markDelivered,
  pickOrder,
  publishOrder,
  raiseAnomaly,
  rateOrder,
  resolveAnomaly,
  resolveRatingHold,
  setCreditRequirement,
  startDelivery,
  cancelOrder
} from '../orders'
import {
  checkRunnerCredit,
  hasRoomNumber,
  isSuspiciousRating,
  validateCreditRequirement,
  validateOrderDraft
} from '../validation'
import {
  createCreditBook,
  creditHistory,
  dailyPositiveTotal,
  ensureUser,
  getScore,
  grantCredit,
  reconcileCredit,
  reverseLedger
} from '../credit'
import { decideCancellation } from '../cancellation'
import { arbitrate, checkAppealEligibility, openAppeal, resolveAppeal, verdictToText } from '../arbitration'
import {
  buildOrderSections,
  cancelText,
  escrowText,
  hallOrders,
  isAutoCancelled,
  isOverdue,
  lateMinutesOf,
  listSectionOf,
  orderFlags,
  ordersOfPoster,
  ordersOfRunner,
  runnerTaskOrders,
  sectionOfStage,
  timingPhaseOf,
  timingText
} from '../selectors'
import { migrateLegacyState, mapLegacyType } from '../migration'
import { buildMockErrandState, MOCK_ACCOUNTS } from '../../mock'
import { legacyOrderFixtures } from '../../mock/legacy'

let passed = 0
const failures: string[] = []

const test = (name: string, fn: () => void) => {
  try {
    fn()
    passed += 1
  } catch (e) {
    failures.push(`${name} → ${(e as Error).message}`)
  }
}

const assert = (cond: boolean, msg: string) => {
  if (!cond) throw new Error(msg)
}

const eq = (actual: unknown, expected: unknown, msg: string) => {
  const a = JSON.stringify(actual)
  const b = JSON.stringify(expected)
  if (a !== b) throw new Error(`${msg}（期望 ${b}，实际 ${a}）`)
}

const BASE = new Date(2026, 11, 17, 14, 0, 0).getTime()
const at = (h: number, m = 0) => new Date(2026, 11, 17, h, m, 0).getTime()

const newState = (): ErrandState => {
  const state = createEmptyState()
  // 测试账号：p1 发单、r1 跑腿，另建 p2 / r2 / r3 用于多账号场景
  ;[
    ['p1', '林同学'],
    ['p2', '高同学'],
    ['r1', '许一鸣'],
    ['r2', '陈可'],
    ['r3', '林小满']
  ].forEach(([id, name]) => ensureUser(state.credit, id, name))
  return state
}

const draft = (over: Partial<PublishOrderInput> = {}): PublishOrderInput => ({
  type: 'takeout',
  title: '外卖柜取一份餐送到楼下',
  pickup: { address: '第一食堂外卖柜（B 区）', note: '取餐号 12' },
  dropoff: { address: '竹园 3 号楼 · 楼下交接点' },
  bounty: 8,
  deadlineMinutes: 45,
  posterId: 'p1',
  posterName: '林同学',
  ...over
})

const published = (now = BASE, over: Partial<PublishOrderInput> = {}) => {
  const res = publishOrder(newState(), draft(over), now)
  assert(res.ok, `发布失败：${res.ok ? '' : res.message}`)
  return res.ok ? res.data : (null as never)
}

const accepted = (now = BASE, over: Partial<PublishOrderInput> = {}, runnerId = 'r1') => {
  const base = published(now, over)
  const res = acceptOrder(base.state, {
    orderId: base.order.id,
    runnerId,
    runnerName: runnerId,
    now
  })
  assert(res.ok, `接单失败：${res.ok ? '' : res.message}`)
  return res.ok ? res.data : (null as never)
}

const delivered = (now = BASE) => {
  const a = accepted(now)
  const p = pickOrder(a.state, { orderId: a.order.id, runnerId: 'r1', now })
  assert(p.ok, '取件失败')
  if (!p.ok) return null as never
  const d = startDelivery(p.data.state, { orderId: a.order.id, runnerId: 'r1', now })
  assert(d.ok, '开始配送失败')
  if (!d.ok) return null as never
  const m = markDelivered(d.data.state, {
    orderId: a.order.id,
    runnerId: 'r1',
    now,
    evidence: { note: '放在门口，门牌可见' }
  })
  assert(m.ok, `送达失败：${m.ok ? '' : m.message}`)
  return m.ok ? m.data : (null as never)
}

// ———————————— 1. 金额、时限、22:00 截单 ————————————
test('金额下限：2 元拒绝、3 元通过、100 元通过、101 元拒绝', () => {
  eq(validateOrderDraft(draft({ bounty: 2 }), BASE).errors[0].code, 'BOUNTY_OUT_OF_RANGE', '2 元应拒绝')
  eq(validateOrderDraft(draft({ bounty: 3 }), BASE).ok, true, '3 元应通过')
  eq(validateOrderDraft(draft({ bounty: 100 }), BASE).ok, true, '100 元应通过')
  eq(validateOrderDraft(draft({ bounty: 101 }), BASE).errors[0].code, 'BOUNTY_OUT_OF_RANGE', '101 元应拒绝')
  eq([BOUNTY_MIN, BOUNTY_MAX], [3, 100], '金额区间接口')
})

test('时限：14 分钟拒绝、15 分钟通过，1441 拒绝，24 小时与 22:00 截单冲突时按截单拒绝', () => {
  eq(validateOrderDraft(draft({ deadlineMinutes: 14 }), BASE).errors[0].code, 'DEADLINE_OUT_OF_RANGE', '14 分钟')
  eq(validateOrderDraft(draft({ deadlineMinutes: 15 }), BASE).ok, true, '15 分钟')
  eq(
    validateOrderDraft(draft({ deadlineMinutes: 1441 }), BASE).errors[0].code,
    'DEADLINE_OUT_OF_RANGE',
    '1441 分钟'
  )
  const max = validateOrderDraft(draft({ deadlineMinutes: 1440 }), BASE)
  eq(max.ok, false, '14:00 发 24 小时会越过 22:00，应拒绝')
  eq(max.errors[0].code, 'NIGHT_CUTOFF', '按截单拒绝')
})

test('22:00 截单：21:00 可发、21:50+30 分钟被拒并给出剩余分钟、22:30 一律拒绝、07:00 恢复', () => {
  eq(validateOrderDraft(draft({ deadlineMinutes: 30 }), at(21, 0)).ok, true, '21:00 发单应通过')
  const late = validateOrderDraft(draft({ deadlineMinutes: 30 }), at(21, 50))
  eq(late.ok, false, '21:50 发 30 分钟应被拒')
  eq(late.errors[0].code, 'NIGHT_CUTOFF', '错误码应为 NIGHT_CUTOFF')
  assert(late.errors[0].message.includes('10 分钟'), `剩余分钟提示不正确：${late.errors[0].message}`)
  eq(validateOrderDraft(draft({}), at(22, 30)).errors[0].code, 'NIGHT_CUTOFF', '22:30 应拒绝')
  eq(validateOrderDraft(draft({}), at(6, 59)).errors[0].code, 'NIGHT_CUTOFF', '06:59 应拒绝')
  eq(validateOrderDraft(draft({ deadlineMinutes: 30 }), at(7, 0)).ok, true, '07:00 应恢复')
})

test('承诺送达时间点：30/45/60 分钟档位与今天18:00', () => {
  const a = published(BASE, { deadlinePreset: '30m', deadlineMinutes: undefined })
  eq(a.order.promisedDeliverAt, BASE + 30 * 60000, '30 分钟档位')
  const b = published(BASE, { deadlinePreset: '45m', deadlineMinutes: undefined })
  eq(b.order.promisedDeliverAt, BASE + 45 * 60000, '45 分钟档位')
  const c = published(BASE, { deadlinePreset: 'today18', deadlineMinutes: undefined })
  eq(c.order.promisedDeliverAt, at(18, 0), '今天 18:00 档位')
})

// ———————————— 2. 需求类型收敛 + 历史迁移 ————————————
test('需求类型只有三类，express 被拒绝', () => {
  eq(ERRAND_TYPES, ['takeout', 'purchase', 'deliver'], '类型枚举')
  eq(validateOrderDraft(draft({ type: 'express' }), BASE).errors[0].code, 'TYPE_INVALID', 'express 应拒绝')
  eq(mapLegacyType('express'), 'deliver', 'express → deliver')
  eq(mapLegacyType('medicine'), 'purchase', 'medicine → purchase')
  eq(mapLegacyType('queue'), 'takeout', 'queue → takeout')
  eq(mapLegacyType('print'), 'deliver', 'print → deliver')
})

test('历史 express 数据迁移后不再出现 express，且订单类型合法', () => {
  const { state, report } = migrateLegacyState(
    { orders: legacyOrderFixtures(BASE), posterId: 'u1', senderName: '林同学' },
    BASE
  )
  eq(report.totalOrders, 5, '迁移订单数')
  eq(report.expressRemoved, 2, 'express 迁移数量')
  assert(
    state.orders.every((o) => ERRAND_TYPES.includes(o.type)),
    '迁移后仍存在非法类型'
  )
  assert(
    JSON.stringify(state.orders).indexOf('"express"') === -1,
    '迁移结果中仍然出现 express'
  )
  eq(report.typeMapping.length, 4, '类型映射种类数（express/print/medicine/queue）')
})

test('代买商品必填清单与预估价；代送物品必填物品描述', () => {
  const purchaseErr = validateOrderDraft(draft({ type: 'purchase' }), BASE)
  assert(purchaseErr.errors.some((e) => e.field === 'goods'), '缺少商品清单应报错')
  assert(
    purchaseErr.errors.some((e) => e.field === 'estimatedGoodsPrice'),
    '缺少预估价应报错'
  )
  const okPurchase = validateOrderDraft(
    draft({ type: 'purchase', goods: [{ name: '牛奶', qty: 1, price: 5 }], estimatedGoodsPrice: 5 }),
    BASE
  )
  eq(okPurchase.ok, true, '填齐代买字段应通过')
  const deliverErr = validateOrderDraft(
    draft({ type: 'deliver', pickup: { address: '图书馆服务台' }, desc: '' }),
    BASE
  )
  assert(deliverErr.errors.some((e) => e.field === 'itemDesc'), '缺少物品描述应报错')
})

// ———————————— 3. 信用门槛（发布 + 接单两侧） ————————————
test('信用门槛档位：0/80/85/90/95 合法，88/105 拒绝，缺省 80', () => {
  ;[0, 80, 85, 90, 95].forEach((v) => eq(validateCreditRequirement(v).ok, true, `${v} 应合法`))
  eq(validateCreditRequirement(88).ok, false, '88 非法')
  eq(validateCreditRequirement(105).ok, false, '105 非法')
  const d = validateCreditRequirement()
  eq(d.ok && d.data, 80, '缺省 80')
  eq(validateOrderDraft(draft({ creditRequirement: 88 }), BASE).errors[0].code, 'CREDIT_REQUIREMENT_INVALID', '发布侧拒绝')
})

test('接单门槛边界：要求 95 时 95 可接、94 差 1 分被拦', () => {
  const order = published(BASE, { creditRequirement: 95 }).order
  eq(checkRunnerCredit(order, 95).ok, true, '95 分应可接')
  const blocked = checkRunnerCredit(order, 94)
  eq(blocked.ok, false, '94 分应被拦')
  eq(blocked.shortfall, 1, '差额为 1')
  assert(blocked.message.includes('信用分不足'), '提示文案应包含「信用分不足」')
  eq(checkRunnerCredit({ ...order, creditRequirement: 0 }, 0).ok, true, '不限档位应放行')
})

test('接单侧拦截：跑腿员 92 分接 95 门槛订单返回 CREDIT_TOO_LOW', () => {
  const base = published(BASE, { creditRequirement: 95 })
  const res = acceptOrder(base.state, {
    orderId: base.order.id,
    runnerId: 'r1',
    runnerName: '许一鸣',
    now: BASE
  })
  eq(res.ok, false, '应被拦截')
  if (!res.ok) {
    eq(res.code, 'CREDIT_TOO_LOW', '错误码')
    assert(res.message.includes('当前 90'), `提示应包含当前分：${res.message}`)
  }
})

test('已接单后门槛锁定不可修改', () => {
  const a = accepted()
  const res = setCreditRequirement(a.state, {
    orderId: a.order.id,
    posterId: 'p1',
    value: 95,
    now: BASE
  })
  eq(res.ok, false, '已接单应拒绝改门槛')
  if (!res.ok) eq(res.code, 'CREDIT_REQUIREMENT_LOCKED', '错误码')
  const open = published()
  const okRes = setCreditRequirement(open.state, {
    orderId: open.order.id,
    posterId: 'p1',
    value: 95,
    now: BASE
  })
  eq(okRes.ok, true, 'OPEN 阶段应允许修改')
})

// ———————————— 4. 状态机 ————————————
test('合法链路：待接单→已接单→已取件→配送中→已送达→待确认→已完成', () => {
  const a = accepted()
  const p = pickOrder(a.state, { orderId: a.order.id, runnerId: 'r1', now: BASE })
  assert(p.ok, '取件')
  if (!p.ok) return
  const d = startDelivery(p.data.state, { orderId: a.order.id, runnerId: 'r1', now: BASE })
  assert(d.ok, '配送')
  if (!d.ok) return
  const m = markDelivered(d.data.state, {
    orderId: a.order.id,
    runnerId: 'r1',
    now: BASE,
    evidence: { note: '门口交接，门牌可见' }
  })
  assert(m.ok, '送达')
  if (!m.ok) return
  eq(m.data.order.stage, 'CONFIRMING', '送达后应进入待确认')
  const c = confirmOrder(m.data.state, { orderId: a.order.id, posterId: 'p1', now: BASE + 60000 })
  assert(c.ok, '确认收货')
  if (!c.ok) return
  eq(c.data.order.stage, 'DONE', '确认后应完成')
})

test('送达 ≠ 完成：未确认前不结算悬赏与完成加分', () => {
  const m = delivered()
  eq(m.order.stage, 'CONFIRMING', '仍应待确认')
  eq(m.order.completedAt, undefined, '不应有完成时间')
  const doneLedger = m.state.credit.ledger.filter(
    (e) => e.orderId === m.order.id && e.event === 'order_done'
  )
  eq(doneLedger.length, 0, '不应写入完成流水')
})

test('非法转移：越级、越权、终态均被拒并带提示文案', () => {
  const s = published()
  const openConfirm = confirmOrder(s.state, { orderId: s.order.id, posterId: 'p1', now: BASE })
  eq(openConfirm.ok, false, '待接单不能确认')
  if (!openConfirm.ok) {
    eq(openConfirm.code, 'ILLEGAL_TRANSITION', '越级错误码')
    assert(openConfirm.message.includes('要求订单处于'), `越级提示：${openConfirm.message}`)
  }
  const a = accepted()
  const runnerConfirm = confirmOrder(a.state, { orderId: a.order.id, posterId: 'p1', now: BASE })
  assert(runnerConfirm.ok === false, '已接单不能确认')
  const openOrder = published()
  const runnerOnOpen = cancelOrder(openOrder.state, {
    orderId: openOrder.order.id,
    initiator: 'runner',
    reasonCode: 'plan_changed',
    now: BASE
  })
  eq(runnerOnOpen.ok, false, '待接单阶段跑腿员不可取消')
  if (!runnerOnOpen.ok) eq(runnerOnOpen.code, 'CANCEL_NOT_ALLOWED', '错误码')
  const del = delivered()
  const posterCancel = cancelOrder(del.state, {
    orderId: del.order.id,
    initiator: 'poster',
    reasonCode: 'plan_changed',
    now: BASE
  })
  eq(posterCancel.ok, false, '待确认不可取消')
  if (!posterCancel.ok) assert(posterCancel.message.includes('确认收货'), `文案：${posterCancel.message}`)
  const done = confirmOrder(del.state, { orderId: del.order.id, posterId: 'p1', now: BASE })
  assert(done.ok, '确认收货')
  if (!done.ok) return
  const terminal = cancelOrder(done.data.state, {
    orderId: del.order.id,
    initiator: 'poster',
    reasonCode: 'plan_changed',
    now: BASE
  })
  eq(terminal.ok, false, '终态不可操作')
  if (!terminal.ok) eq(terminal.code, 'TERMINAL_STATE', '终态错误码')
})

test('配送中不可单方取消，只能报异常', () => {
  const a = accepted()
  const p = pickOrder(a.state, { orderId: a.order.id, runnerId: 'r1', now: BASE })
  assert(p.ok, '取件')
  if (!p.ok) return
  const d = startDelivery(p.data.state, { orderId: a.order.id, runnerId: 'r1', now: BASE })
  assert(d.ok, '配送')
  if (!d.ok) return
  const cancel = cancelOrder(d.data.state, {
    orderId: a.order.id,
    initiator: 'poster',
    reasonCode: 'plan_changed',
    now: BASE
  })
  eq(cancel.ok, false, '配送中取消应被拒')
  if (!cancel.ok) assert(cancel.message.includes('报异常'), `提示：${cancel.message}`)
  const anomaly = raiseAnomaly(d.data.state, {
    orderId: a.order.id,
    by: 'poster',
    kind: 'timeout',
    claim: '已经超时十分钟还没送到，请平台核实',
    evidence: [{ kind: 'other', note: '聊天记录截图（模拟）' }],
    now: BASE
  })
  eq(anomaly.ok, true, '报异常应成功')
})

test('24 小时自动确认边界：差 1 分钟不触发，满 24 小时触发且不发放发单方准时确认分', () => {
  const m = delivered()
  const near = autoConfirmDue(m.state, BASE + 24 * 3600000 - 60000)
  eq(near.ok && near.data.confirmed.length, 0, '不足 24 小时不应自动确认')
  const due = autoConfirmDue(m.state, BASE + 24 * 3600000)
  assert(due.ok, '自动确认执行')
  if (!due.ok) return
  eq(due.data.confirmed.length, 1, '应确认 1 单')
  const order = due.data.state.orders.find((o) => o.id === m.order.id) as ErrandOrder
  eq(order.stage, 'DONE', '自动确认后完成')
  eq(order.autoConfirmed, true, '应标记超时自动确认')
  const posterLedger = due.data.state.credit.ledger.filter(
    (e) => e.orderId === m.order.id && e.role === 'poster'
  )
  eq(posterLedger.length, 0, '自动确认不应给发单方加分')
})

test('重复确认收货被拒', () => {
  const m = delivered()
  const c1 = confirmOrder(m.state, { orderId: m.order.id, posterId: 'p1', now: BASE })
  assert(c1.ok, '首次确认')
  if (!c1.ok) return
  const c2 = confirmOrder(c1.data.state, { orderId: m.order.id, posterId: 'p1', now: BASE })
  eq(c2.ok, false, '重复确认应拒绝')
  if (!c2.ok) eq(c2.code, 'CONFIRM_NOT_ALLOWED', '错误码')
})

test('送达必须上传送达照片', () => {
  const a = accepted()
  const p = pickOrder(a.state, { orderId: a.order.id, runnerId: 'r1', now: BASE })
  assert(p.ok, '取件')
  if (!p.ok) return
  const d = startDelivery(p.data.state, { orderId: a.order.id, runnerId: 'r1', now: BASE })
  assert(d.ok, '配送')
  if (!d.ok) return
  const m = markDelivered(d.data.state, { orderId: a.order.id, runnerId: 'r1', now: BASE })
  eq(m.ok, false, '无照片应被拦')
  if (!m.ok) eq(m.code, 'EVIDENCE_REQUIRED', '错误码')
})

// ———————————— 5. 原子接单 / 幂等 ————————————
test('同一订单两个跑腿员：只有一个成功，失败方收到「已被接走」', () => {
  const base = published()
  const first = acceptOrder(base.state, {
    orderId: base.order.id,
    runnerId: 'r1',
    runnerName: '许一鸣',
    now: BASE
  })
  assert(first.ok, '第一人成功')
  if (!first.ok) return
  const second = acceptOrder(first.data.state, {
    orderId: base.order.id,
    runnerId: 'r2',
    runnerName: '陈可',
    now: BASE
  })
  eq(second.ok, false, '第二人失败')
  if (!second.ok) {
    eq(second.code, 'ORDER_TAKEN', '错误码')
    assert(second.message.includes('许一鸣'), `提示应说明被谁接走：${second.message}`)
  }
})

test('乐观锁：同一 revision 的并发请求只有一个成功', () => {
  const base = published()
  const rev = base.order.revision
  const first = acceptOrder(base.state, {
    orderId: base.order.id,
    runnerId: 'r1',
    now: BASE,
    expectedRevision: rev
  })
  assert(first.ok, '第一请求成功')
  if (!first.ok) return
  const second = acceptOrder(first.data.state, {
    orderId: base.order.id,
    runnerId: 'r2',
    now: BASE,
    expectedRevision: rev
  })
  eq(second.ok, false, '陈旧版本请求失败')
  if (!second.ok) eq(second.code, 'STALE_STATE', '错误码')
})

test('接单幂等：同一幂等键重复提交返回首次结果且不重复写状态', () => {
  const base = published()
  const key = 'idem-accept-1'
  const first = acceptOrder(base.state, {
    orderId: base.order.id,
    runnerId: 'r1',
    now: BASE,
    idempotencyKey: key
  })
  assert(first.ok, '首次接单成功')
  if (!first.ok) return
  const second = acceptOrder(first.data.state, {
    orderId: base.order.id,
    runnerId: 'r1',
    now: BASE + 1000,
    idempotencyKey: key
  })
  assert(second.ok, '重复请求应返回成功')
  if (!second.ok) return
  eq(second.code, 'IDEMPOTENT_REPLAY', '应命中幂等')
  eq(second.data.order.revision, first.data.order.revision, '订单版本不应变化')
})

test('自接自单、超时、冻结、夜间接单均被拒', () => {
  const own = published(BASE, { posterId: 'r1', posterName: '许一鸣' })
  const self = acceptOrder(own.state, { orderId: own.order.id, runnerId: 'r1', now: BASE })
  if (!self.ok) eq(self.code, 'SELF_CONTRACT', '自接自单')
  else throw new Error('自接自单应被拒')

  const base = published()
  const expired = acceptOrder(base.state, {
    orderId: base.order.id,
    runnerId: 'r1',
    now: BASE + 46 * 60000
  })
  if (!expired.ok) eq(expired.code, 'DEADLINE_EXPIRED', '超时应拒绝')
  else throw new Error('超时应被拒')

  const frozen = acceptOrder(base.state, {
    orderId: base.order.id,
    runnerId: 'r1',
    now: BASE,
    runnerFrozen: true
  })
  if (!frozen.ok) eq(frozen.code, 'CREDIT_FROZEN', '冻结应拒绝')
  else throw new Error('冻结应被拒')

  const night = acceptOrder(base.state, {
    orderId: base.order.id,
    runnerId: 'r1',
    now: at(22, 30)
  })
  if (!night.ok) eq(night.code, 'NIGHT_CUTOFF', '夜间应拒绝')
  else throw new Error('夜间应被拒')
})

// ———————————— 6. 取消判责（附录 A） ————————————
const decisionOf = (
  state: ErrandState,
  orderId: string,
  input: Parameters<typeof decideCancellation>[0] extends infer T
    ? Omit<T, 'order'>
    : never
) => {
  const order = state.orders.find((o) => o.id === orderId) as ErrandOrder
  return decideCancellation({ order, ...(input as object) } as never)
}

test('OPEN 阶段发单方取消：双方 0 分，仅计数', () => {
  const s = published()
  const res = cancelOrder(s.state, {
    orderId: s.order.id,
    initiator: 'poster',
    reasonCode: 'no_runner',
    now: BASE + 60000
  })
  assert(res.ok, `取消失败：${res.ok ? '' : res.message}`)
  if (!res.ok) return
  const record = res.data.record as NonNullable<typeof res.data.record>
  eq(record.responsible, 'NONE', '责任方 NONE')
  eq([record.deltaPoster, record.deltaRunner], [0, 0], '双方 0 分')
  eq(res.data.order.stage, 'CANCELLED', '订单取消')
  const posterLedger = res.data.state.credit.ledger.filter((e) => e.role === 'poster')
  eq(posterLedger.map((e) => e.event), ['cancel_before_accept'], '发单方仅计数流水')
})

test('ACCEPTED 阶段发单方取消：发单方 −2，跑腿员记 0 流水', () => {
  const a = accepted()
  const res = cancelOrder(a.state, {
    orderId: a.order.id,
    initiator: 'poster',
    reasonCode: 'plan_changed',
    reasonText: '临时有课，不需要了',
    now: BASE + 5 * 60000
  })
  assert(res.ok, `取消失败：${res.ok ? '' : res.message}`)
  if (!res.ok) return
  eq(res.data.decision.responsible, 'POSTER', '责任方发单方')
  eq(res.data.decision.deltaPoster, -2, '发单方 −2')
  eq(res.data.decision.deltaRunner, 0, '跑腿员 0')
  const runnerLedger = res.data.state.credit.ledger.filter((e) => e.role === 'runner')
  eq(runnerLedger.length, 1, '跑腿员应有一条 0 流水')
  eq(runnerLedger[0].delta, 0, '跑腿员流水为 0')
  eq(res.data.state.credit.users.p1.poster, INITIAL_CREDIT - 2, '发单方分值 −2')
  assert(res.data.decision.verdict.basis.length > 0, '仲裁依据不能为空')
  assert(res.data.decision.verdict.liability.includes('责任归属'), '仲裁第一段')
  const text = verdictToText(res.data.decision.verdict)
  assert(text.includes('【责任归属】') && text.includes('【依据】') && text.includes('【处置】'), '三段式输出')
})

test('ACCEPTED 阶段跑腿员取消：−3 且订单回到待接单', () => {
  const a = accepted()
  const res = cancelOrder(a.state, {
    orderId: a.order.id,
    initiator: 'runner',
    reasonCode: 'plan_changed',
    now: BASE + 5 * 60000
  })
  assert(res.ok, `取消失败：${res.ok ? '' : res.message}`)
  if (!res.ok) return
  eq(res.data.decision.responsible, 'RUNNER', '责任方跑腿员')
  eq(res.data.decision.deltaRunner, -3, '跑腿员 −3')
  eq(res.data.order.stage, 'OPEN', '订单回到待接单')
  eq(res.data.order.runnerId, undefined, '应释放跑腿员')
  eq(res.data.state.credit.users.r1.runner, INITIAL_CREDIT - 3, '跑腿员分值 −3')
})

test('PICKED 阶段：跑腿员无图片证据被拦，补图后 −5', () => {
  const a = accepted()
  const p = pickOrder(a.state, { orderId: a.order.id, runnerId: 'r1', now: BASE })
  assert(p.ok, '取件')
  if (!p.ok) return
  const noEvidence = cancelOrder(p.data.state, {
    orderId: a.order.id,
    initiator: 'runner',
    reasonCode: 'plan_changed',
    reasonText: '临时有事无法继续配送了',
    now: BASE + 60000
  })
  eq(noEvidence.ok, false, '无图片应被拦')
  if (!noEvidence.ok) eq(noEvidence.code, 'EVIDENCE_REQUIRED', '错误码')
  const ok = cancelOrder(p.data.state, {
    orderId: a.order.id,
    initiator: 'runner',
    reasonCode: 'plan_changed',
    reasonText: '临时有事无法继续配送了',
    evidence: [{ kind: 'handover', note: '物品状态照片（模拟）' }],
    now: BASE + 60000
  })
  assert(ok.ok, `补图后应成功：${ok.ok ? '' : ok.message}`)
  if (!ok.ok) return
  eq(ok.data.decision.deltaRunner, -5, '跑腿员 −5')
  eq(ok.data.decision.responsible, 'RUNNER', '责任方跑腿员')
})

test('PICKED 阶段发单方取消：−3', () => {
  const a = accepted()
  const p = pickOrder(a.state, { orderId: a.order.id, runnerId: 'r1', now: BASE })
  assert(p.ok, '取件')
  if (!p.ok) return
  const res = cancelOrder(p.data.state, {
    orderId: a.order.id,
    initiator: 'poster',
    reasonCode: 'plan_changed',
    reasonText: '计划有变，暂时不需要了',
    evidence: [{ kind: 'handover', note: '物品状态照片（模拟）' }],
    now: BASE + 60000
  })
  assert(res.ok, `应成功：${res.ok ? '' : res.message}`)
  if (!res.ok) return
  eq(res.data.decision.deltaPoster, -3, '发单方 −3')
})

test('跑腿员超时免责：超出承诺 15 分钟整不生效，16 分钟生效判跑腿员 −3', () => {
  const a = accepted()
  const order = a.order
  const at15 = decisionOf(a.state, order.id, {
    initiator: 'poster',
    reasonCode: 'runner_timeout',
    reasonText: '跑腿员一直不到，联系不上',
    now: order.promisedDeliverAt + 15 * 60000,
    mode: 'cancel'
  })
  eq(at15.allowed, false, '刚好 15 分钟不触发免责')
  const at16 = decisionOf(a.state, order.id, {
    initiator: 'poster',
    reasonCode: 'runner_timeout',
    reasonText: '跑腿员一直不到，联系不上',
    now: order.promisedDeliverAt + 16 * 60000,
    mode: 'cancel'
  })
  eq(at16.allowed, true, '16 分钟应允许')
  eq(at16.responsible, 'RUNNER', '责任方跑腿员')
  eq(at16.deltaRunner, -3, '跑腿员 −3')
  eq(at16.deltaPoster, 0, '发单方 0')
})

test('跑腿员取消且发单信息有误：判发单方 −2（规则优先于阶段扣分）', () => {
  const a = accepted()
  const d = decisionOf(a.state, a.order.id, {
    initiator: 'runner',
    reasonCode: 'poster_info_wrong',
    reasonText: '地址写错了，联系不上发单方',
    now: BASE + 60000
  })
  eq(d.allowed, true, '应允许')
  eq(d.responsible, 'POSTER', '责任方发单方')
  eq(d.deltaPoster, -2, '发单方 −2')
  eq(d.deltaRunner, 0, '跑腿员 0')
})

test('损坏索赔证据不足转复核，证据成立扣跑腿员 −3', () => {
  const a = accepted()
  const p = pickOrder(a.state, { orderId: a.order.id, runnerId: 'r1', now: BASE })
  assert(p.ok, '取件')
  if (!p.ok) return
  const d = startDelivery(p.data.state, { orderId: a.order.id, runnerId: 'r1', now: BASE })
  assert(d.ok, '开始配送')
  if (!d.ok) return
  const m = markDelivered(d.data.state, {
    orderId: a.order.id,
    runnerId: 'r1',
    now: BASE,
    evidence: { note: '门口交接' }
  })
  assert(m.ok, `送达失败：${m.ok ? '' : m.message}`)
  if (!m.ok) return
  const pending = decisionOf(m.data.state, a.order.id, {
    initiator: 'poster',
    reasonCode: 'item_issue',
    reasonText: '杯身碎裂，内胆凹陷，要求平台核实赔付',
    now: BASE + 60000,
    mode: 'anomaly'
  })
  eq(pending.responsible, 'PENDING_REVIEW', '证据不足转复核')
  eq(pending.deltaRunner, 0, '复核期间不扣分')
  eq(pending.orderOutcome, 'UNCHANGED', '订单阶段不变')
  const withEvidence = decisionOf(m.data.state, a.order.id, {
    initiator: 'poster',
    reasonCode: 'item_issue',
    reasonText: '杯身碎裂，内胆凹陷，要求平台核实赔付',
    evidence: [{ kind: 'damage', note: '碎裂杯身照片（模拟）' }],
    now: BASE + 60000,
    mode: 'anomaly'
  })
  eq(withEvidence.allowed, true, '带图应允许')
  eq(withEvidence.responsible, 'RUNNER', '责任方跑腿员')
  eq(withEvidence.deltaRunner, -3, '跑腿员 −3')
})

test('配送中异常无有效证据：双方 0 分并标记争议未决', () => {
  const a = accepted()
  const p = pickOrder(a.state, { orderId: a.order.id, runnerId: 'r1', now: BASE })
  assert(p.ok, '取件')
  if (!p.ok) return
  const d = startDelivery(p.data.state, { orderId: a.order.id, runnerId: 'r1', now: BASE })
  assert(d.ok, '配送')
  if (!d.ok) return
  const decision = decisionOf(d.data.state, a.order.id, {
    initiator: 'poster',
    reasonCode: 'other',
    reasonText: '餐洒了，具体责任说不清，请平台看一下监控',
    evidence: [{ kind: 'damage', note: '洒漏照片（模拟）' }],
    now: BASE + 60000,
    mode: 'anomaly'
  })
  eq(decision.allowed, true, '异常模式应允许')
  eq(decision.responsible, 'NONE', '双方无责')
  eq([decision.deltaPoster, decision.deltaRunner], [0, 0], '双方 0 分')
  eq(decision.needsReview, true, '应标记待复核')
  eq(decision.orderOutcome, 'CANCELLED', '订单取消')
})

test('7 日内第 3 次已接单阶段取消：额外 −2 叠加', () => {
  const a = accepted()
  const history = [BASE - 2 * 86400000, BASE - 86400000]
  const res = cancelOrder(a.state, {
    orderId: a.order.id,
    initiator: 'poster',
    reasonCode: 'plan_changed',
    reasonText: '又不需要了',
    now: BASE + 60000,
    posterRecentAcceptedCancels: history
  })
  assert(res.ok, `取消失败：${res.ok ? '' : res.message}`)
  if (!res.ok) return
  eq(res.data.decision.extraPenalty, true, '应触发叠加')
  eq(res.data.decision.deltaPoster, -4, '发单方合计 −4')
})

test('取消记录与申诉闭环：申诉中 → 成立冲正，原流水保留', () => {
  const a = accepted()
  const c = cancelOrder(a.state, {
    orderId: a.order.id,
    initiator: 'poster',
    reasonCode: 'plan_changed',
    reasonText: '计划有变，不需要了',
    now: BASE + 60000
  })
  assert(c.ok, '取消成功')
  if (!c.ok) return
  eq(c.data.state.credit.users.p1.poster, INITIAL_CREDIT - 2, '扣分已生效')
  const appeal = openAppeal(c.data.state, {
    orderId: a.order.id,
    role: 'poster',
    reasonCode: 'plan_changed',
    reasonText: '当时是跑腿员失联在先，我属于无责取消，请平台复核',
    evidence: [{ kind: 'chat', note: '聊天记录（模拟）' }],
    now: BASE + 2 * 60000
  })
  assert(appeal.ok, `申诉失败：${appeal.ok ? '' : appeal.message}`)
  if (!appeal.ok) return
  const penalty = c.data.state.credit.ledger.find(
    (e) => e.orderId === a.order.id && e.role === 'poster' && e.appliedDelta !== 0
  ) as NonNullable<ReturnType<typeof c.data.state.credit.ledger.find>>
  eq(penalty.status, 'pending_appeal', '扣分流水应为申诉中')
  const resolved = resolveAppeal(c.data.state, {
    appealId: appeal.data.appeal.id,
    upheld: true,
    resolution: '复核聊天记录，跑腿员失联在先',
    now: BASE + 3 * 60000
  })
  assert(resolved.ok, `申诉处理失败：${resolved.ok ? '' : resolved.message}`)
  if (!resolved.ok) return
  eq(resolved.data.state.credit.users.p1.poster, INITIAL_CREDIT, '分值回到原值')
  const original = resolved.data.state.credit.ledger.find((e) => e.id === penalty.id)
  eq(original?.status, 'reversed', '原流水标记已冲正')
  const reversal = resolved.data.state.credit.ledger.find((e) => e.reverses === penalty.id)
  assert(!!reversal, '应生成冲正流水')
  eq(reversal?.appliedDelta, 2, '冲正 +2')
})

test('申诉限制：超过 24 小时拒绝，重复申诉拒绝', () => {
  const a = accepted()
  const c = cancelOrder(a.state, {
    orderId: a.order.id,
    initiator: 'poster',
    reasonCode: 'plan_changed',
    now: BASE + 60000
  })
  assert(c.ok, '取消成功')
  if (!c.ok) return
  const late = openAppeal(c.data.state, {
    orderId: a.order.id,
    role: 'poster',
    reasonCode: 'plan_changed',
    reasonText: '这条申诉已经超过二十四小时时限，试试还能不能提交',
    evidence: [{ kind: 'chat', note: '记录' }],
    now: BASE + 26 * 3600000
  })
  eq(late.ok, false, '超时应拒绝')
  if (!late.ok) eq(late.code, 'APPEAL_WINDOW_CLOSED', '错误码')

  const first = openAppeal(c.data.state, {
    orderId: a.order.id,
    role: 'poster',
    reasonCode: 'plan_changed',
    reasonText: '这条申诉理由长度足够十五个字，用于验证重复提交',
    evidence: [{ kind: 'chat', note: '记录' }],
    now: BASE + 2 * 60000
  })
  assert(first.ok, '首次申诉成功')
  if (!first.ok) return
  const dup = openAppeal(c.data.state, {
    orderId: a.order.id,
    role: 'poster',
    reasonCode: 'plan_changed',
    reasonText: '再次提交同样的申诉，应被次数限制拦住不允许',
    evidence: [{ kind: 'chat', note: '记录' }],
    now: BASE + 3 * 60000
  })
  eq(dup.ok, false, '重复申诉应拒绝')
  if (!dup.ok) eq(dup.code, 'APPEAL_ALREADY_SUBMITTED', '错误码')
})

test('仲裁判定未收到：跑腿员 −10 且全额退还托管悬赏', () => {
  const m = delivered()
  const raised = raiseAnomaly(m.state, {
    orderId: m.order.id,
    by: 'poster',
    kind: 'lost',
    claim: '包裹不在交接点，要求平台核实',
    evidence: [{ kind: 'other', note: '交接点现场照片（模拟）' }],
    now: BASE + 60000
  })
  assert(raised.ok, '报异常')
  if (!raised.ok) return
  eq(raised.data.order.stage, 'DISPUTED', '报异常后进入争议中')
  const res = resolveAnomaly(raised.data.state, {
    orderId: m.order.id,
    responsible: 'RUNNER',
    reason: 'not_received',
    note: '发单方反馈包裹不在交接点，跑腿员无法提供交接证据',
    now: BASE + 3600000
  })
  assert(res.ok, '仲裁失败')
  if (!res.ok) return
  eq(res.data.order.stage, 'CANCELLED', '订单取消')
  eq(res.data.verdict.disposition.compensation, m.order.bounty, '全额赔付')
  eq(res.data.verdict.disposition.runnerDelta, -10, '跑腿员 −10')
  eq(res.data.state.credit.users.r1.runner, INITIAL_CREDIT - 10, '分值扣 10')
})

// ———————————— 7. 信用分（双流水、幂等、上限、钳制） ————————————
test('信用初始分 90，单身份独立计算', () => {
  const book = createCreditBook([{ userId: 'u1', name: '测试' }])
  eq(getScore(book, 'u1', 'poster'), 90, '发单方初始分')
  eq(getScore(book, 'u1', 'runner'), 90, '跑腿员初始分')
  eq(INITIAL_CREDIT, 90, '初始分常量')
})

test('评价方恒为 0：review_given 即使传 delta 也不加分', () => {
  const book = createCreditBook([{ userId: 'u1', name: '测试' }])
  const res = grantCredit(book, {
    userId: 'u1',
    role: 'poster',
    event: 'review_given',
    orderId: 'o1',
    now: BASE,
    deltaOverride: 10
  })
  assert(res.ok, '写流水成功')
  if (!res.ok) return
  eq(res.data.entry.delta, 0, '流水 delta 为 0')
  eq(res.data.applied, 0, '生效值 0')
  eq(getScore(book, 'u1', 'poster'), 90, '分值不变')
})

test('幂等：同一 (order, role, event) 重复写入不重复加分', () => {
  const book = createCreditBook([{ userId: 'u1', name: '测试' }])
  const first = grantCredit(book, {
    userId: 'u1',
    role: 'runner',
    event: 'order_done',
    orderId: 'o1',
    now: BASE
  })
  const second = grantCredit(book, {
    userId: 'u1',
    role: 'runner',
    event: 'order_done',
    orderId: 'o1',
    now: BASE + 1000
  })
  assert(first.ok && second.ok, '两次均返回成功')
  if (!first.ok || !second.ok) return
  eq(second.code, 'IDEMPOTENT_REPLAY', '第二次命中幂等')
  eq(getScore(book, 'u1', 'runner'), 92, '只加一次')
  eq(book.ledger.length, 1, '只有一条流水')
})

test('日上限：跑腿员 +6 后第 4 次只记流水不生效', () => {
  const book = createCreditBook([{ userId: 'u1', name: '测试' }])
  const ids = ['o1', 'o2', 'o3']
  ids.forEach((id) =>
    grantCredit(book, { userId: 'u1', role: 'runner', event: 'order_done', orderId: id, now: BASE })
  )
  eq(getScore(book, 'u1', 'runner'), 96, '三次 +6 已满')
  const fourth = grantCredit(book, {
    userId: 'u1',
    role: 'runner',
    event: 'order_done',
    orderId: 'o4',
    now: BASE
  })
  assert(fourth.ok, '仍写流水')
  if (!fourth.ok) return
  eq(fourth.data.capped, true, '应标记触顶')
  eq(fourth.data.entry.delta, 2, '流水记录请求值')
  eq(fourth.data.entry.appliedDelta, 0, '实际生效 0')
  eq(getScore(book, 'u1', 'runner'), 96, '分值不变')
  eq(DAILY_POSITIVE_CAP.runner, 6, '跑腿员日上限 6')
  eq(dailyPositiveTotal(book, 'u1', 'runner', BASE), 6, '当日累计 6')
})

test('日上限：发单方 +4', () => {
  const book = createCreditBook([{ userId: 'p', name: '发单方' }])
  grantCredit(book, { userId: 'p', role: 'poster', event: 'confirm_on_time', orderId: 'a', now: BASE })
  grantCredit(book, { userId: 'p', role: 'poster', event: 'confirm_on_time', orderId: 'b', now: BASE })
  grantCredit(book, { userId: 'p', role: 'poster', event: 'order_done_poster', orderId: 'c', now: BASE })
  eq(getScore(book, 'p', 'poster'), 94, '累计 +4')
  const extra = grantCredit(book, {
    userId: 'p',
    role: 'poster',
    event: 'confirm_on_time',
    orderId: 'd',
    now: BASE
  })
  if (!extra.ok) throw new Error('应写流水')
  eq(extra.data.entry.appliedDelta, 0, '超出部分不生效')
  eq(getScore(book, 'p', 'poster'), 94, '分值不变')
})

test('分值钳制：100 再加分不涨、0 再扣分不降', () => {
  const book = createCreditBook([{ userId: 'u1', name: '测试' }])
  ensureUser(book, 'u1')
  book.users.u1.runner = 100
  const up = grantCredit(book, { userId: 'u1', role: 'runner', event: 'review_good', orderId: 'o1', now: BASE })
  if (!up.ok) throw new Error('应写流水')
  eq(up.data.scoreAfter, CREDIT_MAX, '上限 100')
  eq(up.data.entry.appliedDelta, 0, '钳制后生效 0')
  eq(up.data.clamped, true, '标记钳制')

  book.users.u1.poster = 1
  const down = grantCredit(book, {
    userId: 'u1',
    role: 'poster',
    event: 'cancel_after_pickup',
    orderId: 'o2',
    now: BASE
  })
  if (!down.ok) throw new Error('应写流水')
  eq(down.data.scoreAfter, CREDIT_MIN, '下限 0')
  eq(down.data.entry.appliedDelta, -1, '只扣 1 分')
})

test('双身份隔离：跑腿员完成一单不影响发单方分与流水', () => {
  const s = delivered()
  const before = getScore(s.state.credit, 'p1', 'poster')
  const res = confirmOrder(s.state, { orderId: s.order.id, posterId: 'p1', now: BASE + 60000 })
  assert(res.ok, '确认收货')
  if (!res.ok) return
  const runnerScore = getScore(res.data.state.credit, 'r1', 'runner')
  eq(runnerScore, INITIAL_CREDIT + 3, '跑腿员 +3（完成 +2、准时 +1）')
  const poster = getScore(res.data.state.credit, 'p1', 'poster')
  eq(poster, before + 1, '发单方仅 +1（24h 内主动确认）')
  const runnerEntries = res.data.state.credit.ledger.filter((e) => e.role === 'runner')
  const posterEntries = res.data.state.credit.ledger.filter((e) => e.role === 'poster')
  eq(runnerEntries.length, 2, '跑腿员两条流水')
  eq(posterEntries.length, 1, '发单方一条流水')
})

test('对账：每个身份「初始分 + Σ流水 = 当前分」', () => {
  const { state } = buildMockErrandState(BASE)
  Object.keys(state.credit.users).forEach((userId) => {
    reconcileCredit(state.credit, userId).forEach((r) => {
      assert(r.ok, `${userId}/${r.role} 对账失败：score=${r.score} expected=${r.expected}`)
    })
  })
})

// ———————————— 8. 评价（只改被评方） ————————————
test('发单方 5 星好评：跑腿员 +1，发单方 0 且留一条 0 流水', () => {
  const m = delivered()
  const c = confirmOrder(m.state, { orderId: m.order.id, posterId: 'p1', now: BASE + 60000 })
  assert(c.ok, '确认收货')
  if (!c.ok) return
  const beforePoster = getScore(c.data.state.credit, 'p1', 'poster')
  const beforeRunner = getScore(c.data.state.credit, 'r1', 'runner')
  const res = rateOrder(c.data.state, {
    orderId: m.order.id,
    by: 'poster',
    stars: 5,
    tags: ['准时'],
    comment: '很快',
    now: BASE + 120000
  })
  assert(res.ok, `评价失败：${res.ok ? '' : res.message}`)
  if (!res.ok) return
  eq(res.data.targetDelta, 2, '跑腿员 +2（5 星可演示）')
  eq(res.data.selfDelta, 0, '评价方 0')
  eq(getScore(res.data.state.credit, 'r1', 'runner'), beforeRunner + 2, '跑腿员加分')
  eq(getScore(res.data.state.credit, 'p1', 'poster'), beforePoster, '发单方不变')
  const reviewGiven = res.data.state.credit.ledger.find(
    (e) => e.orderId === m.order.id && e.event === 'review_given' && e.role === 'poster'
  )
  assert(!!reviewGiven, '应写 review_given 0 流水')
  eq(reviewGiven?.appliedDelta, 0, '0 流水')
})

test('发单方 1 星差评：跑腿员 −2；重复评价被拒；未完成不可评价', () => {
  const m = delivered()
  const c = confirmOrder(m.state, { orderId: m.order.id, posterId: 'p1', now: BASE + 60000 })
  assert(c.ok, '确认收货')
  if (!c.ok) return
  const before = getScore(c.data.state.credit, 'r1', 'runner')
  const res = rateOrder(c.data.state, {
    orderId: m.order.id,
    by: 'poster',
    stars: 1,
    tags: ['包装破损'],
    comment: '洒了一半，包装也破了，体验很差',
    now: BASE + 120000
  })
  assert(res.ok, '差评提交')
  if (!res.ok) return
  eq(res.data.targetDelta, -2, '跑腿员 −2')
  eq(getScore(res.data.state.credit, 'r1', 'runner'), before - 2, '分值 −2')
  const dup = rateOrder(res.data.state, {
    orderId: m.order.id,
    by: 'poster',
    stars: 5,
    now: BASE + 180000
  })
  eq(dup.ok, false, '重复评价应拒绝')
  if (!dup.ok) eq(dup.code, 'ALREADY_RATED', '错误码')

  const pending = delivered()
  const early = rateOrder(pending.state, { orderId: pending.order.id, by: 'poster', stars: 5, now: BASE })
  eq(early.ok, false, '未完成不可评价')
  if (!early.ok) eq(early.code, 'RATING_NOT_ALLOWED', '错误码')
})

test('跑腿员评发单方 4 星：发单方 +2，跑腿员自身 0', () => {
  const m = delivered()
  const c = confirmOrder(m.state, { orderId: m.order.id, posterId: 'p1', now: BASE + 60000 })
  assert(c.ok, '确认收货')
  if (!c.ok) return
  const beforeRunner = getScore(c.data.state.credit, 'r1', 'runner')
  const beforePoster = getScore(c.data.state.credit, 'p1', 'poster')
  const res = rateOrder(c.data.state, {
    orderId: m.order.id,
    by: 'runner',
    stars: 4,
    comment: '地址清楚',
    now: BASE + 120000
  })
  assert(res.ok, '评价提交')
  if (!res.ok) return
  eq(res.data.targetDelta, 2, '发单方 +2')
  eq(getScore(res.data.state.credit, 'p1', 'poster'), beforePoster + 2, '发单方加分')
  eq(getScore(res.data.state.credit, 'r1', 'runner'), beforeRunner, '跑腿员不变')
})

test('信用记录按身份隔离，同账号两套流水互不混淆', () => {
  const { state } = buildMockErrandState(BASE)
  const posterHistory = creditHistory(state.credit, 'u1', 'poster')
  const runnerHistory = creditHistory(state.credit, 'u1', 'runner')
  assert(posterHistory.length > 0, '发单方流水不应为空')
  assert(runnerHistory.length > 0, '跑腿员流水不应为空')
  const runnerOnly = ['order_done', 'on_time_bonus', 'review_good', 'not_delivered_confirmed']
  const posterOnly = ['confirm_on_time', 'order_done_poster', 'cancel_after_accept']
  assert(
    posterHistory.every((h) => !runnerOnly.includes(h.event)),
    '发单方流水不应出现跑腿员专属事件'
  )
  assert(
    runnerHistory.every((h) => !posterOnly.includes(h.event)),
    '跑腿员流水不应出现发单方专属事件'
  )
})

// ———————————— 9. 列表分区 ————————————
test('分区归属：进行中含待确认，已完成含已取消', () => {
  eq(sectionOfStage('OPEN'), 'active', '待接单')
  eq(sectionOfStage('CONFIRMING'), 'active', '待确认仍在进行中')
  eq(sectionOfStage('DONE'), 'completed', '已完成')
  eq(sectionOfStage('CANCELLED'), 'completed', '已取消')
  const { state } = buildMockErrandState(BASE)
  state.orders.forEach((o) => eq(listSectionOf(o), sectionOfStage(o.stage), `订单 ${o.no} 分区一致`))
})

test('发单方分区：数量、排序、折叠与占位', () => {
  const { state } = buildMockErrandState(BASE)
  const sections = buildOrderSections(ordersOfPoster(state.orders, 'u1'), {
    view: 'poster',
    now: BASE
  })
  eq(sections.counts.active, sections.active.length, '进行中数量一致')
  eq(sections.counts.completed, sections.completed.length, '已完成数量一致')
  eq(
    sections.counts.done + sections.counts.cancelled,
    sections.counts.completed,
    '已完成 = 完成 + 取消'
  )
  assert(sections.counts.active > 0, '应有进行中订单')
  assert(sections.completed.length > 3, '已完成应超过 3 单')
  eq(sections.completedCollapsed, true, '超过 3 单应折叠')
  eq(sections.visibleCompleted.length, 3, '折叠时展示 3 条')
  const expanded = buildOrderSections(ordersOfPoster(state.orders, 'u1'), {
    view: 'poster',
    now: BASE,
    expanded: true
  })
  eq(expanded.visibleCompleted.length, expanded.completed.length, '展开后全量')
  const firstActive = sections.active[0]
  assert(
    firstActive.stage === 'CONFIRMING' || firstActive.stage === 'DELIVERED',
    `待确认/已送达应排最前，实际 ${firstActive.stage}`
  )
  const empty = buildOrderSections([], { view: 'poster', now: BASE })
  eq(empty.showCompletedPlaceholder, true, '空态应展示占位')
  eq(empty.counts.completed, 0, '空态计数 0')
})

test('跑腿员分区：超时单置顶并高亮', () => {
  const { state } = buildMockErrandState(BASE)
  const sections = buildOrderSections(ordersOfRunner(state.orders, 'u1'), {
    view: 'runner',
    now: BASE
  })
  assert(sections.active.length > 1, '应有多个进行中')
  const first = sections.active[0]
  eq(isOverdue(first, BASE), true, '首单应为超时单')
  assert(sections.counts.overdue >= 1, '超时计数')
  const income = sections.counts.income
  const expectedIncome = ordersOfRunner(state.orders, 'u1')
    .filter((o) => o.stage === 'DONE')
    .reduce((s, o) => s + o.bounty, 0)
  eq(income, expectedIncome, '收入统计一致')
})

test('超时 / 迟到口径：未送达看当前时间，已送达看实际送达时间，争议不叠加超时', () => {
  const P = BASE + 10 * 60000
  const pending = { stage: 'DELIVERING' as const, promisedDeliverAt: P, deliveredAt: undefined }
  eq(timingPhaseOf('DELIVERING'), 'pending', '未送达阶段')
  eq(timingPhaseOf('CONFIRMING'), 'delivered', '待确认属于已送达')
  eq(timingPhaseOf('DISPUTED'), 'disputed', '争议阶段')

  // 未送达：按当前时间判定
  const pendingEarly = { ...pending, promisedDeliverAt: BASE + 10 * 60000 }
  eq(isOverdue(pendingEarly, BASE), false, '未超时')
  eq(timingText(pendingEarly, BASE), '剩余 10 分钟', '剩余时间文案')
  const pendingLate = { ...pending, promisedDeliverAt: BASE - 8 * 60000 }
  eq(isOverdue(pendingLate, BASE), true, '未送达超时应标记')
  eq(lateMinutesOf(pendingLate), undefined, '未送达不得输出迟到分钟')
  eq(timingText(pendingLate, BASE), '已超时 8 分钟', '超时文案')

  // 已送达：按实际送达时间判定
  const onTime = {
    stage: 'CONFIRMING' as const,
    promisedDeliverAt: BASE,
    deliveredAt: BASE
  }
  eq(isOverdue(onTime, BASE + 3600000), false, '刚好按时不算超时')
  eq(lateMinutesOf(onTime), 0, '按时迟到 0 分钟')
  eq(timingText(onTime, BASE + 3600000), '按时送达', '按时文案')
  const lateOne = { ...onTime, deliveredAt: BASE + 60000 }
  eq(isOverdue(lateOne, BASE), true, '迟到 1 分钟应标记')
  eq(lateMinutesOf(lateOne), 1, '迟到 1 分钟')
  eq(timingText(lateOne, BASE), '实际送达晚 1 分钟', '迟到文案')
  const deliveredUnknown = {
    stage: 'DONE' as const,
    promisedDeliverAt: BASE,
    deliveredAt: undefined
  }
  eq(isOverdue(deliveredUnknown, BASE + 7200000), false, '缺 deliveredAt 不判超时')
  eq(lateMinutesOf(deliveredUnknown), undefined, '缺 deliveredAt 不输出分钟')
  eq(timingText(deliveredUnknown, BASE + 7200000), '', '缺 deliveredAt 不展示迟到文案')

  // 争议中：单独展示争议，不叠加超时
  const disputed = {
    stage: 'DISPUTED' as const,
    promisedDeliverAt: BASE - 3600000,
    deliveredAt: undefined
  }
  eq(isOverdue(disputed, BASE), false, '争议单不判超时')
  eq(timingText(disputed, BASE), '争议中，等待平台裁决', '争议文案')
})

test('mock 回归：按时送达的待确认单不显示超时，未送达单不显示迟到', () => {
  const { state } = buildMockErrandState(BASE)
  const onTimeOrder = state.orders.find((o) => o.no === 'CE2612179006') as ErrandOrder
  eq(onTimeOrder.stage, 'CONFIRMING', '9006 待确认')
  eq(
    (onTimeOrder.deliveredAt as number) <= onTimeOrder.promisedDeliverAt,
    true,
    '9006 实际送达早于承诺时间'
  )
  eq(isOverdue(onTimeOrder, BASE), false, '9006 不应标记超时')
  eq(timingText(onTimeOrder, BASE), '按时送达', '9006 显示按时送达')

  const delivering = state.orders.find((o) => o.no === 'CE2612179005') as ErrandOrder
  eq(delivering.stage, 'DELIVERING', '9005 配送中')
  eq(delivering.deliveredAt, undefined, '9005 未送达')
  eq(lateMinutesOf(delivering), undefined, '9005 不得输出迟到分钟')
  eq(timingText(delivering, BASE), '已超时 8 分钟', '9005 显示已超时')
  assert(!timingText(delivering, BASE).includes('实际送达'), '9005 不应出现「实际送达」文案')
})

// ———————————— 10. 异常 / 仲裁输出结构 ————————————
test('仲裁三段式输出字段固定', () => {
  const order = published().order
  const result = arbitrate({
    order,
    responsible: 'RUNNER',
    reason: 'damaged',
    note: '送达时外箱破损',
    now: BASE
  })
  assert(result.verdict.liability.startsWith('责任归属'), '第一段责任归属')
  assert(result.verdict.basis.length > 0, '第二段依据')
  const d = result.verdict.disposition
  assert(typeof d.compensation === 'number', '处置含赔付')
  assert(typeof d.posterDelta === 'number' && typeof d.runnerDelta === 'number', '处置含扣分')
  assert(Array.isArray(d.warnings), '处置含警告')
  eq(d.orderOutcome, 'CANCELLED', '处置含订单去向')
})

test('申诉入口：仅已取消或未收到争议可申诉，且展示剩余时间', () => {
  const a = accepted()
  const c = cancelOrder(a.state, {
    orderId: a.order.id,
    initiator: 'poster',
    reasonCode: 'plan_changed',
    now: BASE + 60000
  })
  assert(c.ok, '取消成功')
  if (!c.ok) return
  const okCheck = checkAppealEligibility(c.data.state, a.order.id, 'poster', BASE + 120000)
  eq(okCheck.ok, true, '可申诉')
  assert((okCheck.remainingMinutes || 0) > 0, '应展示剩余分钟')
  const notAllowed = checkAppealEligibility(c.data.state, a.order.id, 'runner', BASE + 120000)
  eq(notAllowed.ok, false, '无扣分流水的一方不可申诉（取消未扣跑腿员分）')
  assert(
    (notAllowed.message || '').includes('没有可申诉的扣分'),
    `提示应说明无扣分：${notAllowed.message}`
  )
  const done = delivered()
  const doneCheck = checkAppealEligibility(done.state, done.order.id, 'poster', BASE)
  eq(doneCheck.ok, false, '待确认未报异常不可申诉')
})

// ———————————— 11. mock 数据自检 ————————————
test('mock 数据：三类类型、信用基线、迁移报告', () => {
  const { state, migrationReport } = buildMockErrandState(BASE)
  state.orders.forEach((o) => {
    assert(ERRAND_TYPES.includes(o.type), `订单 ${o.no} 类型非法：${o.type}`)
  })
  eq(migrationReport.expressRemoved, 2, '迁移的 express 数量')
  eq(getScore(state.credit, 'u1', 'runner'), 92, 'u1 跑腿员分 92')
  eq(getScore(state.credit, 'u1', 'poster'), 94, 'u1 发单方分 94')
  eq(getScore(state.credit, 'u2', 'runner'), 86, 'u2 跑腿员分 86')
  eq(getScore(state.credit, 'u2', 'poster'), 90, 'u2 发单方分 90')
  eq(getScore(state.credit, 'u3', 'runner'), 74, 'u3 跑腿员分 74')
  eq(getScore(state.credit, 'u4', 'runner'), 61, 'u4 跑腿员分 61')
  assert(state.cancellations.length >= 2, '应有取消记录')
})

test('大厅：95 门槛订单对 92 分跑腿员置灰并给出差额文案', () => {
  const { state } = buildMockErrandState(BASE)
  const target = state.orders.find((o) => o.id === 'ord_open_purchase') as ErrandOrder
  const check = checkRunnerCredit(target, 92)
  eq(check.ok, false, '应被拦')
  eq(check.shortfall, 3, '差 3 分')
  assert(!!check.hint && check.hint.includes('按时送达'), '应给出提升建议')
  eq(target.creditRequirement, 95, '门槛 95')
  eq(target.type, 'purchase', '类型为代买商品')
})

// ———————————— 12. QA 复测回归项 ————————————
test('争议中订单不会被 24 小时自动确认，也不结算完成分', () => {
  const m = delivered()
  const raised = raiseAnomaly(m.state, {
    orderId: m.order.id,
    by: 'poster',
    kind: 'lost',
    claim: '门口没有找到包裹，要求平台核实',
    evidence: [{ kind: 'other', note: '货架现场照片（模拟）' }],
    now: BASE + 60000
  })
  assert(raised.ok, `报异常失败：${raised.ok ? '' : raised.message}`)
  if (!raised.ok) return
  const res = autoConfirmDue(raised.data.state, BASE + 30 * 3600000)
  assert(res.ok, '自动确认执行')
  if (!res.ok) return
  eq(res.data.confirmed.length, 0, '争议中不应自动确认')
  const order = res.data.state.orders.find((o) => o.id === m.order.id) as ErrandOrder
  eq(order.stage, 'DISPUTED', '订单进入争议中并保持')
  eq(order.autoConfirmed, undefined, '不应标记自动确认')
  const settled = res.data.state.credit.ledger.filter(
    (e) => e.orderId === m.order.id && e.event === 'order_done'
  )
  eq(settled.length, 0, '争议中不应结算完成分')
})

test('正向加分流水不可申诉；扣分流水在 24h 内仍可申诉并冲正', () => {
  const m = delivered()
  const c = confirmOrder(m.state, { orderId: m.order.id, posterId: 'p1', now: BASE + 60000 })
  assert(c.ok, '确认收货')
  if (!c.ok) return
  eq(c.data.order.stage, 'DONE', '订单已完成')
  // 该单只有 confirm_on_time +1 这类正向流水 → 不允许申诉
  const positiveOnly = checkAppealEligibility(c.data.state, m.order.id, 'poster', BASE + 120000)
  eq(positiveOnly.ok, false, '只有正向加分的订单不可申诉')
  assert(
    (positiveOnly.message || '').includes('没有可申诉的扣分'),
    `提示应说明无扣分可申诉：${positiveOnly.message}`
  )
  const appealFail = openAppeal(c.data.state, {
    orderId: m.order.id,
    role: 'poster',
    reasonCode: 'item_issue',
    reasonText: '实际没有收到货，跑腿员说放在门口但门口没有，请平台核实',
    evidence: [{ kind: 'other', note: '门口照片（模拟）' }],
    now: BASE + 180000
  })
  eq(appealFail.ok, false, '正向流水订单申诉应被拒')
  if (!appealFail.ok) eq(appealFail.code, 'APPEAL_NOT_ALLOWED', '错误码')

  // 正向流水即使被直接调用冲正也必须拒绝
  const positiveEntry = c.data.state.credit.ledger.find(
    (e) => e.orderId === m.order.id && e.appliedDelta > 0
  )
  assert(!!positiveEntry, '应存在正向流水')
  if (!positiveEntry) return
  const reverseTry = reverseLedger(c.data.state.credit, {
    ledgerId: positiveEntry.id,
    now: BASE + 200000,
    reason: '错误地试图冲正正向流水'
  })
  eq(reverseTry.ok, false, '正向流水不可冲正')
  if (!reverseTry.ok) eq(reverseTry.code, 'APPEAL_NOT_ALLOWED', '冲正拒绝错误码')
  eq(
    getScore(c.data.state.credit, 'p1', 'poster'),
    INITIAL_CREDIT + 1,
    '发单方分值不受影响'
  )

  // 有扣分流水（1 星差评 −2）时，被评方可在 24h 内申诉并冲正
  const rated = rateOrder(c.data.state, {
    orderId: m.order.id,
    by: 'poster',
    stars: 1,
    tags: ['包装破损'],
    comment: '洒了一半，包装也破了，体验很差',
    now: BASE + 240000
  })
  assert(rated.ok, '差评提交')
  if (!rated.ok) return
  const afterBad = getScore(rated.data.state.credit, 'r1', 'runner')
  const appeal = openAppeal(rated.data.state, {
    orderId: m.order.id,
    role: 'runner',
    reasonCode: 'item_issue',
    reasonText: '差评与事实不符，取件和送达都有照片，请求平台复核撤销',
    evidence: [{ kind: 'delivery', note: '送达照片（模拟）' }],
    now: BASE + 300000
  })
  assert(appeal.ok, `扣分申诉应受理：${appeal.ok ? '' : appeal.message}`)
  if (!appeal.ok) return
  const resolved = resolveAppeal(rated.data.state, {
    appealId: appeal.data.appeal.id,
    upheld: true,
    resolution: '送达照片完整，差评不成立',
    now: BASE + 320000
  })
  assert(resolved.ok, '申诉处理')
  if (!resolved.ok) return
  eq(getScore(resolved.data.state.credit, 'r1', 'runner'), afterBad + 2, '扣分已冲正')
  const confirmLedger = resolved.data.state.credit.ledger.find(
    (e) => e.orderId === m.order.id && e.event === 'confirm_on_time'
  )
  eq(confirmLedger?.status, 'effective', '正向流水不应被反转')
})

test('宿舍红线：写「楼下」或只写楼栋房号都不能绕过', () => {
  const blocked: [string, string][] = [
    ['竹园 3 号楼 412 楼下交接点', '楼下 + 房号'],
    ['竹园 3 号楼 412', '只写楼栋房号'],
    ['梅园 7 号楼 · 楼下 412', '女生宿舍楼下 + 房号']
  ]
  blocked.forEach(([address, label]) => {
    const v = validateOrderDraft(draft({ dropoff: { address } }), BASE)
    eq(v.ok, false, `${label} 应被拦截`)
    assert(v.errors.some((e) => e.message.includes('红线')), `${label} 应给红线文案`)
  })
  const female = validateOrderDraft(
    draft({
      type: 'deliver',
      desc: '一本书',
      pickup: { address: '图书馆服务台' },
      dropoff: { address: '梅园 7 号楼 · 女生宿舍 412' }
    }),
    BASE
  )
  eq(female.ok, false, '女生宿舍房号应被拦截')
  assert(female.errors.some((e) => e.message.includes('女生宿舍')), '女生宿舍文案')
  eq(
    validateOrderDraft(draft({ dropoff: { address: '竹园 3 号楼 · 楼下交接点' } }), BASE).ok,
    true,
    '合法楼下地址应通过'
  )
  eq(hasRoomNumber('竹园 3 号楼 412'), true, '房号识别')
  eq(hasRoomNumber('竹园 3 号楼 · 楼下交接点'), false, '楼栋号不算房号')
})

test('疑似恶意评价先挂起不计分，被评方可申诉（成立撤销 / 驳回补扣）', () => {
  const m = delivered()
  const c = confirmOrder(m.state, { orderId: m.order.id, posterId: 'p1', now: BASE + 60000 })
  assert(c.ok, '确认收货')
  if (!c.ok) return
  const before = getScore(c.data.state.credit, 'r1', 'runner')
  const res = rateOrder(c.data.state, {
    orderId: m.order.id,
    by: 'poster',
    stars: 1,
    tags: [],
    comment: '差',
    now: BASE + 120000
  })
  assert(res.ok, '评价提交')
  if (!res.ok) return
  eq(res.data.ratingHeld, true, '疑似恶意评价应挂起')
  eq(res.data.targetDelta, 0, '挂起期间不计分')
  eq(getScore(res.data.state.credit, 'r1', 'runner'), before, '分值不变')
  const held = res.data.order.ratingHold
  assert(!!held && held.status === 'HELD', '应生成挂起记录')
  eq(
    res.data.state.credit.ledger.filter((e) => e.orderId === m.order.id && e.event === 'review_bad')
      .length,
    0,
    '不应写差评扣分流水'
  )
  const eligible = checkAppealEligibility(res.data.state, m.order.id, 'runner', BASE + 180000)
  eq(eligible.ok, true, '被评方可申诉')
  const appeal = openAppeal(res.data.state, {
    orderId: m.order.id,
    role: 'runner',
    reasonCode: 'other',
    reasonText: '发单方只写了一个字，明显是恶意差评，请求撤销处理',
    evidence: [{ kind: 'chat', note: '聊天记录（模拟）' }],
    now: BASE + 200000
  })
  assert(appeal.ok, `申诉失败：${appeal.ok ? '' : appeal.message}`)
  if (!appeal.ok) return
  eq(appeal.data.appeal.kind, 'rating', '申诉类型为评价申诉')
  const resolved = resolveAppeal(res.data.state, {
    appealId: appeal.data.appeal.id,
    upheld: true,
    resolution: '评价内容与订单事实不符，撤销',
    now: BASE + 220000
  })
  assert(resolved.ok, '申诉处理')
  if (!resolved.ok) return
  const order = resolved.data.state.orders.find((o) => o.id === m.order.id) as ErrandOrder
  eq(order.ratingHold?.status, 'REVOKED', '差评撤销')
  eq(getScore(resolved.data.state.credit, 'r1', 'runner'), before, '仍不计分')

  // 平台复核认定差评有效 → 补扣 −2
  const m2 = delivered()
  const c2 = confirmOrder(m2.state, { orderId: m2.order.id, posterId: 'p1', now: BASE + 60000 })
  assert(c2.ok, '确认收货 2')
  if (!c2.ok) return
  const afterConfirm = getScore(c2.data.state.credit, 'r1', 'runner')
  const r2 = rateOrder(c2.data.state, {
    orderId: m2.order.id,
    by: 'poster',
    stars: 2,
    tags: [],
    comment: '差',
    now: BASE + 120000
  })
  assert(r2.ok, '评价 2')
  if (!r2.ok) return
  const confirmed = resolveRatingHold(r2.data.state, {
    orderId: m2.order.id,
    malicious: false,
    note: '有送达照片与聊天记录支撑，判定差评有效',
    now: BASE + 200000
  })
  assert(confirmed.ok, '复核处理')
  if (!confirmed.ok) return
  eq(confirmed.data.order.ratingHold?.status, 'CONFIRMED', '差评有效')
  eq(getScore(confirmed.data.state.credit, 'r1', 'runner'), afterConfirm - 2, '补扣 2 分')
})

test('双身份账号模型：同一账号两套分，不跨账号并排', () => {
  const { state } = buildMockErrandState(BASE)
  assert(!state.credit.users.p1 && !state.credit.users.r1, '不应再存在 p1 / r1 这类单身份账号')
  Object.keys(state.credit.users).forEach((id) => {
    const u = state.credit.users[id]
    assert(
      typeof u.poster === 'number' && typeof u.runner === 'number',
      `${id} 应同时持有发单方与跑腿员两套分`
    )
  })
  eq(getScore(state.credit, 'u1', 'poster'), 94, 'u1 发单方分')
  eq(getScore(state.credit, 'u1', 'runner'), 92, 'u1 跑腿员分')
  const myPosterOrders = ordersOfPoster(state.orders, 'u1')
  const myRunnerOrders = ordersOfRunner(state.orders, 'u1')
  assert(myPosterOrders.length > 0, '应有我发布的订单')
  assert(myRunnerOrders.length > 0, '应有我接的订单')
  assert(
    myPosterOrders.every((o) => o.posterId === 'u1'),
    '发单方订单只属于当前账号'
  )
  assert(
    myRunnerOrders.every((o) => o.runnerId === 'u1'),
    '跑腿订单只属于当前账号'
  )
})

test('5 星好评加 2 分可演示，且当日额度未被种子占满', () => {
  const { state } = buildMockErrandState(BASE)
  const todayRunner = state.credit.ledger.filter(
    (e) =>
      e.userId === 'u1' &&
      e.role === 'runner' &&
      e.appliedDelta > 0 &&
      new Date(e.createdAt).toDateString() === new Date(BASE).toDateString()
  )
  eq(todayRunner.length, 0, '演示账号当日不应有种子加分')
  const m = delivered()
  const c = confirmOrder(m.state, { orderId: m.order.id, posterId: 'p1', now: BASE + 60000 })
  assert(c.ok, '确认收货')
  if (!c.ok) return
  eq(
    getScore(c.data.state.credit, 'r1', 'runner'),
    INITIAL_CREDIT + 3,
    '完成一单 +3（完成 +2、准时 +1）'
  )
  const rated = rateOrder(c.data.state, {
    orderId: m.order.id,
    by: 'poster',
    stars: 5,
    tags: ['准时'],
    comment: '很快很稳',
    now: BASE + 120000
  })
  assert(rated.ok, '5 星评价')
  if (!rated.ok) return
  eq(rated.data.targetDelta, 2, '5 星好评 +2')
  assert(!rated.message.includes('+0'), `提示不应为 +0：${rated.message}`)
})

// ———————————— 13. QA 第三轮：争议状态 / 申诉范围 / 发单方差评 ————————————
const raiseDispute = (
  base: ReturnType<typeof delivered>,
  kind: 'timeout' | 'damaged' | 'lost',
  claim: string,
  now = BASE + 60000
) => {
  const raised = raiseAnomaly(base.state, {
    orderId: base.order.id,
    by: 'poster',
    kind,
    claim,
    evidence: [{ kind: kind === 'damaged' ? 'damage' : 'other', note: '证据照片（模拟）' }],
    now
  })
  assert(raised.ok, `报异常失败：${raised.ok ? '' : raised.message}`)
  return raised.ok ? raised.data : (null as never)
}

test('异常上报进入 DISPUTED，三类异常（超时 / 损坏 / 送错）都有裁决出口', () => {
  // 1) 超时：ACCEPTED 阶段报异常
  const acceptedBase = accepted()
  const timeoutDispute = raiseDispute(
    { ...acceptedBase, order: acceptedBase.order },
    'timeout',
    '跑腿员接单后一直没取件，已经超时十五分钟'
  )
  eq(timeoutDispute.order.stage, 'DISPUTED', '超时异常进入争议中')
  const timeoutRes = resolveAnomaly(timeoutDispute.state, {
    orderId: timeoutDispute.order.id,
    responsible: 'RUNNER',
    reason: 'timeout',
    note: '超出承诺时间 15 分钟仍未取件',
    now: BASE + 120000
  })
  assert(timeoutRes.ok, `超时裁决失败：${timeoutRes.ok ? '' : timeoutRes.message}`)
  if (!timeoutRes.ok) return
  eq(timeoutRes.data.order.stage, 'CANCELLED', '超时裁决后取消')
  eq(timeoutRes.data.verdict.disposition.runnerDelta, -3, '超时扣跑腿员 3 分')
  assert(timeoutRes.data.verdict.basis.length > 0, '裁决依据非空')
  eq(timeoutRes.data.verdict.disposition.orderOutcome, 'CANCELLED', '处置含订单去向')

  // 2) 损坏：DELIVERING 阶段报异常
  const a = accepted()
  const p = pickOrder(a.state, { orderId: a.order.id, runnerId: 'r1', now: BASE })
  assert(p.ok, '取件')
  if (!p.ok) return
  const d = startDelivery(p.data.state, { orderId: a.order.id, runnerId: 'r1', now: BASE })
  assert(d.ok, '配送')
  if (!d.ok) return
  const damagedDispute = raiseDispute(
    { ...d.data, order: d.data.order },
    'damaged',
    '奶茶杯身破裂洒了一半，要求平台判定赔付'
  )
  eq(damagedDispute.order.stage, 'DISPUTED', '损坏异常进入争议中')
  const damagedRes = resolveAnomaly(damagedDispute.state, {
    orderId: damagedDispute.order.id,
    responsible: 'RUNNER',
    reason: 'damaged',
    note: '取件后保管不当导致洒漏',
    now: BASE + 120000
  })
  assert(damagedRes.ok, `损坏裁决失败：${damagedRes.ok ? '' : damagedRes.message}`)
  if (!damagedRes.ok) return
  eq(damagedRes.data.verdict.disposition.runnerDelta, -3, '损坏扣跑腿员 3 分')
  eq(damagedRes.data.order.stage, 'CANCELLED', '损坏裁决后取消')

  // 3) 送错：CONFIRMING 阶段报异常，按未送达档扣 10
  const m = delivered()
  const wrongDispute = raiseDispute(m, 'lost', '教材被送到别的楼栋，我没有收到')
  eq(wrongDispute.order.stage, 'DISPUTED', '送错异常进入争议中')
  const wrongRes = resolveAnomaly(wrongDispute.state, {
    orderId: wrongDispute.order.id,
    responsible: 'RUNNER',
    reason: 'wrong_address',
    note: '送达照片门牌与约定楼栋不一致',
    now: BASE + 120000
  })
  assert(wrongRes.ok, `送错裁决失败：${wrongRes.ok ? '' : wrongRes.message}`)
  if (!wrongRes.ok) return
  eq(wrongRes.data.verdict.disposition.runnerDelta, -10, '送错按未送达扣 10 分')
  eq(wrongRes.data.verdict.disposition.compensation, m.order.bounty, '全额赔付')
  const record = wrongRes.data.record
  assert(!!record, '应生成取消记录')
  eq(record?.verdict.basis.length ? true : false, true, '记录包含裁决依据')
})

test('判非责任方时自动冲正已存在的扣分流水', () => {
  const m = delivered()
  const dispute = raiseDispute(m, 'lost', '我没有收到货，请平台核查送达记录')
  // 先给发单方造一条暂扣（模拟此前误判）
  const seeded = grantCredit(dispute.state.credit, {
    userId: 'p1',
    role: 'poster',
    event: 'poster_info_fault',
    orderId: dispute.order.id,
    orderNo: dispute.order.no,
    now: BASE + 70000,
    note: '暂扣待仲裁'
  })
  assert(seeded.ok, '暂扣写入')
  if (!seeded.ok) return
  const before = getScore(dispute.state.credit, 'p1', 'poster')
  const res = resolveAnomaly(dispute.state, {
    orderId: dispute.order.id,
    responsible: 'RUNNER',
    reason: 'not_received',
    note: '送达照片门牌不符，认定跑腿员责任',
    now: BASE + 120000
  })
  assert(res.ok, `裁决失败：${res.ok ? '' : res.message}`)
  if (!res.ok) return
  eq(res.data.reversals.length, 1, '应冲正 1 条暂扣')
  eq(getScore(res.data.state.credit, 'p1', 'poster'), before + 2, '发单方暂扣已退回')
  eq(res.data.verdict.disposition.reversals?.length, 1, '裁决处置包含冲正明细')
})

test('争议单不会被自动确认，超时升级仍保持争议中', () => {
  const m = delivered()
  const dispute = raiseDispute(m, 'lost', '我没有收到货，请平台核查送达记录')
  const auto = autoConfirmDue(dispute.state, BASE + 24 * 3600000 + 60000)
  assert(auto.ok, '自动确认执行')
  if (!auto.ok) return
  eq(auto.data.confirmed.length, 0, '争议单不自动确认')

  const early = escalateDisputes(dispute.state, BASE + 47 * 3600000)
  assert(early.ok && early.data.escalated.length === 0, '未满 48h 不升级')
  const escalated = escalateDisputes(dispute.state, BASE + 49 * 3600000)
  assert(escalated.ok, '升级执行')
  if (!escalated.ok) return
  eq(escalated.data.escalated.length, 1, '应升级 1 单')
  const order = escalated.data.state.orders.find((o) => o.id === dispute.order.id) as ErrandOrder
  eq(order.stage, 'DISPUTED', '升级后仍为争议中')
  eq(order.anomaly?.escalated, true, '标记已升级')
  eq(
    escalated.data.state.credit.ledger.filter((e) => e.orderId === order.id && e.event === 'order_done')
      .length,
    0,
    '升级不结算完成分'
  )
})

test('非争议状态不可直接裁决', () => {
  const m = delivered()
  const res = resolveAnomaly(m.state, {
    orderId: m.order.id,
    responsible: 'RUNNER',
    reason: 'damaged',
    note: '未报异常直接裁决',
    now: BASE
  })
  eq(res.ok, false, '待确认单不可直接裁决')
  if (!res.ok) eq(res.code, 'ILLEGAL_TRANSITION', '错误码')
})

test('发单方差评 review_bad_poster −2（附录 B.3 v1.2）', () => {
  const m = delivered()
  const c = confirmOrder(m.state, { orderId: m.order.id, posterId: 'p1', now: BASE + 60000 })
  assert(c.ok, '确认收货')
  if (!c.ok) return
  const before = getScore(c.data.state.credit, 'p1', 'poster')
  const beforeRunner = getScore(c.data.state.credit, 'r1', 'runner')
  const res = rateOrder(c.data.state, {
    orderId: m.order.id,
    by: 'runner',
    stars: 1,
    tags: ['地址不清'],
    comment: '地址写得不清楚，找了很久才找到',
    now: BASE + 120000
  })
  assert(res.ok, '差评提交')
  if (!res.ok) return
  eq(res.data.targetDelta, -2, '发单方 −2')
  eq(getScore(res.data.state.credit, 'p1', 'poster'), before - 2, '发单方分值 −2')
  eq(getScore(res.data.state.credit, 'r1', 'runner'), beforeRunner, '跑腿员自身不变')
  const entry = res.data.state.credit.ledger.find(
    (e) => e.orderId === m.order.id && e.event === 'review_bad_poster'
  )
  assert(!!entry, '应写入 review_bad_poster 流水')
  eq(entry?.delta, -2, '流水数值 −2')
})

// ———————————— 14. QA 第五轮：R-12 到期无人接单 / R-13 大厅过滤 ————————————
const expiredSeedOf = (state: ErrandState) =>
  state.orders.find((o) => o.id === 'ord_open_expired') as ErrandOrder

test('R-12 边界：差 1 分钟不取消，正好到点取消且托管只退回一次', () => {
  // 用一单独立订单验证边界：把承诺送达时间对齐到 BASE，避免 mock 其它过期单干扰
  const base = published(BASE)
  const state: ErrandState = {
    ...base.state,
    orders: base.state.orders.map((o) =>
      o.id === base.order.id ? { ...o, promisedDeliverAt: BASE } : o
    )
  }
  const seed = state.orders.find((o) => o.id === base.order.id) as ErrandOrder
  eq(seed.stage, 'OPEN', '订单初始为待接单')
  eq(seed.escrow?.status, 'held', '发布即托管 held')

  const beforePoster = getScore(state.credit, 'p1', 'poster')
  const beforeRunner = getScore(state.credit, 'p1', 'runner')

  // 差 1 分钟：不触发
  const early = autoCancelExpiredOrders(state, BASE - 60000)
  assert(early.ok, '提前调用')
  if (!early.ok) return
  eq(early.data.cancelled.length, 0, '差 1 分钟不取消')
  const stillOpen = early.data.state.orders.find((o) => o.id === seed.id) as ErrandOrder
  eq(stillOpen.stage, 'OPEN', '仍为待接单')
  eq(stillOpen.escrow?.status, 'held', '托管保持 held')
  eq(cancelText(stillOpen), '', '未取消不显示取消文案')

  // 正好到点：触发
  const due = autoCancelExpiredOrders(state, BASE)
  assert(due.ok, '到点调用')
  if (!due.ok) return
  eq(due.data.cancelled, [seed.id], '正好到点应取消')
  const order = due.data.state.orders.find((o) => o.id === seed.id) as ErrandOrder
  eq(order.stage, 'CANCELLED', '自动取消')
  eq(order.cancelReason, 'no_runner_timeout', '取消原因码')
  eq(order.escrow?.status, 'refunded', '托管已退回')
  eq(order.escrow?.refundedAt, seed.promisedDeliverAt, '退回时间 = 结算时间')
  eq(isAutoCancelled(order), true, 'isAutoCancelled 判定')
  eq(cancelText(order), '超时无人接单，已自动取消', '卡片文案')
  assert(escrowText(order).includes('已退回'), `退回文案：${escrowText(order)}`)
  eq(timingText(order, BASE), '', '取消单不再叠加超时结论')
  const flags = orderFlags(order, BASE)
  eq(flags.autoCancelled, true, 'flags.autoCancelled')
  eq(flags.cancelText, '超时无人接单，已自动取消', 'flags.cancelText')
  eq(flags.timingText, '', 'flags 不再显示超时')

  eq(getScore(due.data.state.credit, 'u1', 'poster'), beforePoster, '发单方 0 分')
  eq(getScore(due.data.state.credit, 'u1', 'runner'), beforeRunner, '跑腿员 0 分')
  const zero = due.data.state.credit.ledger.filter(
    (e) => e.orderId === seed.id && e.event === 'auto_cancel_no_runner'
  )
  eq(zero.length, 2, '双方各 1 条 0 分流水')
  assert(zero.every((e) => e.delta === 0 && e.appliedDelta === 0), '流水 delta / appliedDelta 均为 0')

  const record = due.data.state.cancellations.find((c) => c.orderId === seed.id)
  assert(!!record, '应生成取消记录')
  eq(record?.stageAtCancel, 'OPEN', '在 OPEN 阶段取消，不计入 ACCEPTED 取消率')
  eq(record?.initiator, 'system', '系统发起')
  eq(record?.reasonCode, 'no_runner_timeout', '取消记录原因码')
  eq(
    due.data.state.credit.ledger.filter(
      (e) => e.orderId === seed.id && e.event === 'cancel_before_accept'
    ).length,
    0,
    '不写人工取消流水'
  )
})

test('R-12 已接单及之后不自动取消，只保留超时标记', () => {
  const a = accepted()
  const later = a.order.promisedDeliverAt + 60000
  const res = autoCancelExpiredOrders(a.state, later)
  assert(res.ok, '调用')
  if (!res.ok) return
  eq(res.data.cancelled.length, 0, '已接单不触发自动取消')
  const order = res.data.state.orders.find((o) => o.id === a.order.id) as ErrandOrder
  eq(order.stage, 'ACCEPTED', '仍为已接单')
  eq(isOverdue(order, later), true, '仅标记超时，走 R-07 判定')
  eq(order.escrow?.status, 'held', '托管不变')
})

test('R-12 幂等：重复调用只结算一次，0 分流水与取消记录不重复', () => {
  const { state } = buildMockErrandState(BASE)
  const seed = expiredSeedOf(state)
  const first = autoCancelExpiredOrders(state, BASE)
  assert(first.ok, '首次结算')
  if (!first.ok) return
  assert(first.data.cancelled.includes(seed.id), '首次结算应包含过期种子单')

  const second = autoCancelExpiredOrders(first.data.state, BASE + 30000)
  assert(second.ok, '重复调用')
  if (!second.ok) return
  eq(second.data.cancelled.length, 0, '重复调用不再结算')
  eq(second.data.ledgerIds.length, 0, '重复调用不写流水')
  eq(
    second.data.state.credit.ledger.filter(
      (e) => e.orderId === seed.id && e.event === 'auto_cancel_no_runner'
    ).length,
    2,
    '0 分流水仍只有 2 条'
  )
  eq(
    second.data.state.cancellations.filter((c) => c.orderId === seed.id).length,
    1,
    '取消记录只有 1 条'
  )
  const order = second.data.state.orders.find((o) => o.id === seed.id) as ErrandOrder
  eq(order.escrow?.refundedAt, BASE, '托管退回时间保持首次，不重复退回')
})

test('R-13 大厅与任务列表硬过滤本人单，列表与页头计数一致', () => {
  const { state } = buildMockErrandState(BASE)
  const hall = hallOrders(state.orders, 'u1', BASE)
  assert(hall.length > 0, '应存在可接订单')
  assert(
    hall.every((o) => o.posterId !== 'u1'),
    '大厅不得出现本人发布的单（无置灰卡片）'
  )
  eq(hall.length, hall.filter((o) => o.stage === 'OPEN').length, '大厅计数与卡片一致')
  assert(!hall.some((o) => o.id === 'ord_open_expired'), '已超时单不再出现在大厅')

  const tasks = runnerTaskOrders(state.orders, 'u1')
  assert(tasks.every((o) => o.posterId !== 'u1'), '我的任务不含本人发布的单')
  const sections = buildOrderSections(tasks, { view: 'runner', now: BASE })
  eq(sections.counts.active, sections.active.length, '任务页头计数与进行中列表一致')
  eq(sections.counts.completed, sections.completed.length, '已完成计数与列表一致')

  const own = ordersOfPoster(state.orders, 'u1')
  assert(own.length > 0, '本人订单仍完整出现在发单方视角')
  const ownOpen = own.find((o) => o.stage === 'OPEN') as ErrandOrder
  const selfAccept = acceptOrder(state, { orderId: ownOpen.id, runnerId: 'u1', now: BASE })
  eq(selfAccept.ok, false, '自接自单仍被接口拦截（双保险）')
  if (!selfAccept.ok) eq(selfAccept.code, 'SELF_CONTRACT', '错误码 SELF_CONTRACT')
})

// 汇总输出
const total = passed + failures.length
console.log(`\n规则验证：${passed}/${total} 通过`)
if (failures.length) {
  console.log('\n失败用例：')
  failures.forEach((f, i) => console.log(`${i + 1}. ${f}`))
  process.exitCode = 1
} else {
  console.log('全部通过 ✅')
}
