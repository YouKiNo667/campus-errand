/**
 * 新数据层 mock 数据（R-01 ~ R-11 全覆盖，可直接用于现场演示）
 * - 已包含历史 express 等旧类型订单，启动时经 migration 迁移为三类
 * - 信用分通过 legacy_carryover 基线 + 真实事件流水生成，保证「初始分 + Σ流水 = 当前分」
 */
import type {
  AnomalyRecord,
  CancellationRecord,
  CreditEvent,
  CreditRole,
  ErrandOrder,
  ErrandState,
  OrderEvidence,
  OrderStage,
  Rating
} from '../services/types'
import { ERRAND_STATE_VERSION } from '../services/constants'
import { buildVerdict } from '../services/cancellation'
import { ensureUser, grantCredit } from '../services/credit'
import { migrateLegacyState, type MigrationReport } from '../services/migration'
import { legacyOrderFixtures } from './legacy'

const MIN = 60000
const HOUR = 3600000

const uid = (prefix: string, i: number) => `${prefix}_${i}`

export const MOCK_POSTERS = [
  { id: 'p1', name: '林同学' },
  { id: 'p2', name: '高同学' }
]

export interface MockRunnerProfile {
  id: string
  name: string
  college: string
  /** 目标跑腿员信用分（演示值） */
  credit: number
  done: number
  onTimeRate: number
  complaints: number
  frozen: boolean
  avatarTint: number
}

export const MOCK_RUNNERS: MockRunnerProfile[] = [
  {
    id: 'r1',
    name: '许一鸣',
    college: '计算机学院 · 大三',
    credit: 92,
    done: 128,
    onTimeRate: 0.96,
    complaints: 1,
    frozen: false,
    avatarTint: 0
  },
  {
    id: 'r2',
    name: '陈可',
    college: '外国语学院 · 大二',
    credit: 86,
    done: 74,
    onTimeRate: 0.91,
    complaints: 2,
    frozen: false,
    avatarTint: 1
  },
  {
    id: 'r3',
    name: '林小满',
    college: '机械学院 · 研一',
    credit: 74,
    done: 39,
    onTimeRate: 0.83,
    complaints: 3,
    frozen: false,
    avatarTint: 2
  },
  {
    id: 'r4',
    name: '赵子昂',
    college: '体育学院 · 大四',
    credit: 61,
    done: 21,
    onTimeRate: 0.7,
    complaints: 4,
    frozen: false,
    avatarTint: 3
  }
]

/**
 * 演示基线：历史流水未落库，用 legacy_carryover 补记差额，
 * 使 runner 初始分对齐演示值（92/86/74/61），对账仍然成立。
 */
export const MOCK_BASELINE_CARRYOVER: { userId: string; delta: number; note: string }[] = [
  { userId: 'r1', delta: -6, note: '演示基线校准' },
  { userId: 'r2', delta: -4, note: '演示基线校准' },
  { userId: 'r3', delta: -16, note: '演示基线校准' },
  { userId: 'r4', delta: -29, note: '演示基线校准' }
]

interface MockOrderSeed {
  id: string
  no: string
  type: ErrandOrder['type']
  title: string
  desc: string
  posterId: string
  posterName: string
  runnerId?: string
  runnerName?: string
  bounty: number
  creditRequirement: number
  stage: OrderStage
  createdAt: number
  promisedDeliverAt: number
  acceptedAt?: number
  pickedAt?: number
  deliveredAt?: number
  completedAt?: number
  cancelledAt?: number
  pickupAddress: string
  pickupNote?: string
  dropoffAddress: string
  evidence?: OrderEvidence[]
  anomaly?: AnomalyRecord
  ratingByPoster?: Rating
  ratingByRunner?: Rating
  lateMinutes?: number
  distanceKm?: { pickup: number; total: number }
  goods?: ErrandOrder['goods']
  estimatedGoodsPrice?: number
}

const evidenceOf = (
  id: string,
  kind: OrderEvidence['kind'],
  note: string,
  at: number
): OrderEvidence => ({
  id,
  kind,
  note,
  placeholder: true,
  at,
  by: 'runner'
})

const buildOrder = (seed: MockOrderSeed): ErrandOrder => {
  const timeline: ErrandOrder['timeline'] = [
    {
      id: uid('tl', 0),
      at: seed.createdAt,
      stage: 'OPEN',
      title: '发布需求',
      actor: seed.posterName,
      detail: `悬赏 ${seed.bounty} 元 · 承诺送达 ${new Date(seed.promisedDeliverAt).toLocaleString(
        'zh-CN',
        { hour12: false }
      )}`,
      tone: 'normal'
    }
  ]
  if (seed.acceptedAt) {
    timeline.push({
      id: uid('tl', 1),
      at: seed.acceptedAt,
      stage: 'ACCEPTED',
      title: '跑腿员接单',
      actor: seed.runnerName || '跑腿员',
      tone: 'normal'
    })
  }
  if (seed.pickedAt) {
    timeline.push({
      id: uid('tl', 2),
      at: seed.pickedAt,
      stage: 'PICKED',
      title: '取件拍照留证',
      actor: seed.runnerName || '跑腿员',
      detail: '取件照片已上传',
      tone: 'success'
    })
  }
  if (seed.deliveredAt) {
    timeline.push({
      id: uid('tl', 3),
      at: seed.deliveredAt,
      stage: 'CONFIRMING',
      title: '送达，等待发单方确认',
      actor: seed.runnerName || '跑腿员',
      detail: '送达照片已上传',
      tone: 'success'
    })
  }
  if (seed.completedAt) {
    timeline.push({
      id: uid('tl', 4),
      at: seed.completedAt,
      stage: 'DONE',
      title: '发单方确认收货',
      actor: seed.posterName,
      detail: `悬赏 ${seed.bounty} 元已结算`,
      tone: 'success'
    })
  }
  if (seed.cancelledAt) {
    timeline.push({
      id: uid('tl', 5),
      at: seed.cancelledAt,
      stage: 'CANCELLED',
      title: '订单取消',
      actor: seed.posterName,
      detail: '原订单保留，可在「已完成」区查看',
      tone: 'danger'
    })
  }
  return {
    id: seed.id,
    no: seed.no,
    type: seed.type,
    title: seed.title,
    desc: seed.desc,
    pickup: { address: seed.pickupAddress, note: seed.pickupNote },
    dropoff: { address: seed.dropoffAddress, lat: 31.2304, lng: 121.4737 },
    posterId: seed.posterId,
    posterName: seed.posterName,
    runnerId: seed.runnerId,
    runnerName: seed.runnerName,
    bounty: seed.bounty,
    creditRequirement: seed.creditRequirement,
    stage: seed.stage,
    createdAt: seed.createdAt,
    promisedDeliverAt: seed.promisedDeliverAt,
    acceptedAt: seed.acceptedAt,
    pickedAt: seed.pickedAt,
    deliveredAt: seed.deliveredAt,
    confirmedAt: seed.completedAt,
    completedAt: seed.completedAt,
    cancelledAt: seed.cancelledAt,
    lateMinutes: seed.lateMinutes,
    distanceKm: seed.distanceKm || { pickup: 0.6, total: 1.8 },
    goods: seed.goods,
    estimatedGoodsPrice: seed.estimatedGoodsPrice,
    evidence: seed.evidence || [],
    timeline,
    anomaly: seed.anomaly,
    ratingByPoster: seed.ratingByPoster,
    ratingByRunner: seed.ratingByRunner,
    system: {
      createdAt: seed.createdAt,
      acceptedAt: seed.acceptedAt,
      pickedAt: seed.pickedAt,
      deliveredAt: seed.deliveredAt,
      promisedDeliverAt: seed.promisedDeliverAt,
      actualDeliverAt: seed.deliveredAt,
      overdueMinutes: seed.lateMinutes || 0,
      messageResponseGapMinutes: 2,
      statusLog: [],
      gpsTrail: [{ at: seed.createdAt, lat: 31.2304, lng: 121.4737 }]
    },
    source: 'mock',
    revision: 1
  }
}

const seedEvents = (
  state: ErrandState,
  order: ErrandOrder,
  at: number,
  events: { role: CreditRole; event: CreditEvent }[]
) => {
  const ids: string[] = []
  events.forEach((e) => {
    const userId = e.role === 'poster' ? order.posterId : order.runnerId
    if (!userId) return
    const res = grantCredit(state.credit, {
      userId,
      userName: e.role === 'poster' ? order.posterName : order.runnerName,
      role: e.role,
      event: e.event,
      orderId: order.id,
      orderNo: order.no,
      now: at,
      note: '演示历史结算'
    })
    if (res.ok) ids.push(res.data.entry.id)
  })
  return ids
}

const makeCancellation = (params: {
  order: ErrandOrder
  id: string
  stageAtCancel: OrderStage
  initiator: 'poster' | 'runner'
  reasonCode: CancellationRecord['reasonCode']
  reasonText: string
  responsible: CancellationRecord['responsible']
  deltaPoster: number
  deltaRunner: number
  ruleRefs: string[]
  ledgerIds: string[]
  at: number
}): CancellationRecord => {
  const verdict = buildVerdict({
    order: params.order,
    responsible: params.responsible,
    deltaPoster: params.deltaPoster,
    deltaRunner: params.deltaRunner,
    events: [],
    basis: params.ruleRefs,
    orderOutcome: 'CANCELLED'
  })
  return {
    id: params.id,
    orderId: params.order.id,
    orderNo: params.order.no,
    stageAtCancel: params.stageAtCancel,
    initiator: params.initiator,
    reasonCode: params.reasonCode,
    reasonText: params.reasonText,
    evidence: [],
    responsible: params.responsible,
    deltaPoster: params.deltaPoster,
    deltaRunner: params.deltaRunner,
    ruleRefs: params.ruleRefs,
    verdict,
    ledgerIds: params.ledgerIds,
    appealDeadlineAt: params.at + 24 * HOUR,
    createdAt: params.at,
    orderOutcome: 'CANCELLED'
  }
}

export interface MockBuildResult {
  state: ErrandState
  migrationReport: MigrationReport
}

/** 构建新数据层演示数据（含历史订单迁移） */
export const buildMockErrandState = (now = Date.now()): MockBuildResult => {
  const migrated = migrateLegacyState(
    {
      orders: legacyOrderFixtures(now),
      posterId: 'p1',
      senderName: '林同学'
    },
    now
  )
  const state = migrated.state
  state.version = ERRAND_STATE_VERSION

  MOCK_POSTERS.forEach((p) => ensureUser(state.credit, p.id, p.name))
  MOCK_RUNNERS.forEach((r) => ensureUser(state.credit, r.id, r.name))

  MOCK_BASELINE_CARRYOVER.forEach((c) => {
    grantCredit(state.credit, {
      userId: c.userId,
      role: 'runner',
      event: 'legacy_carryover',
      orderId: `mock_baseline_${c.userId}`,
      orderNo: '基线',
      now: now - 30 * 24 * HOUR,
      deltaOverride: c.delta,
      reasonCode: 'migration',
      note: c.note
    })
  })

  const orders: ErrandOrder[] = [
    buildOrder({
      id: 'ord_open_takeout',
      no: 'CE2612179001',
      type: 'takeout',
      title: '外卖柜取麻辣烫送到楼下',
      desc: '两份微辣，不要香菜，取餐号 26。',
      posterId: 'p1',
      posterName: '林同学',
      bounty: 6,
      creditRequirement: 80,
      stage: 'OPEN',
      createdAt: now - 6 * MIN,
      promisedDeliverAt: now + 39 * MIN,
      pickupAddress: '第一食堂外卖柜（B 区）',
      pickupNote: '取餐号 26',
      dropoffAddress: '竹园 3 号楼 · 楼下交接点',
      distanceKm: { pickup: 0.4, total: 1.6 }
    }),
    buildOrder({
      id: 'ord_open_purchase',
      no: 'CE2612179002',
      type: 'purchase',
      title: '超市代买两支笔和一包纸巾',
      desc: '中性笔 0.5mm，黑色。',
      posterId: 'p2',
      posterName: '高同学',
      bounty: 9,
      creditRequirement: 95,
      stage: 'OPEN',
      createdAt: now - 3 * MIN,
      promisedDeliverAt: now + 42 * MIN,
      pickupAddress: '教育超市（北门）',
      pickupNote: '教育超市',
      dropoffAddress: '梅园 1 号楼 · 楼下自提点',
      goods: [
        { name: '中性笔 0.5mm', qty: 2, price: 2 },
        { name: '抽纸', qty: 1, price: 6 }
      ],
      estimatedGoodsPrice: 10,
      distanceKm: { pickup: 0.7, total: 2.2 }
    }),
    buildOrder({
      id: 'ord_accepted_deliver',
      no: 'CE2612179003',
      type: 'deliver',
      title: '把宿舍钥匙送到图书馆南门',
      desc: '钥匙一把，装在信封里。',
      posterId: 'p1',
      posterName: '林同学',
      runnerId: 'r2',
      runnerName: '陈可',
      bounty: 8,
      creditRequirement: 85,
      stage: 'ACCEPTED',
      createdAt: now - 20 * MIN,
      acceptedAt: now - 12 * MIN,
      promisedDeliverAt: now + 18 * MIN,
      pickupAddress: '竹园 3 号楼 · 楼下',
      pickupNote: '宿舍门禁钥匙一把，装在信封里',
      dropoffAddress: '图书馆南门',
      distanceKm: { pickup: 0.5, total: 1.9 }
    }),
    buildOrder({
      id: 'ord_picked_purchase',
      no: 'CE2612179004',
      type: 'purchase',
      title: '便利店代买退烧贴',
      desc: '成人款即可。',
      posterId: 'p2',
      posterName: '高同学',
      runnerId: 'r1',
      runnerName: '许一鸣',
      bounty: 10,
      creditRequirement: 80,
      stage: 'PICKED',
      createdAt: now - 18 * MIN,
      acceptedAt: now - 12 * MIN,
      pickedAt: now - 5 * MIN,
      promisedDeliverAt: now + 7 * MIN,
      pickupAddress: '全家便利店（东门）',
      pickupNote: '全家便利店',
      dropoffAddress: '竹园 5 号楼 · 楼下交接点',
      goods: [{ name: '退烧贴（成人）', qty: 1, price: 15 }],
      estimatedGoodsPrice: 15,
      evidence: [evidenceOf('ev_mock_4', 'pickup', '便利店取货后拍摄，商品完好', now - 5 * MIN)],
      distanceKm: { pickup: 0.9, total: 1.2 }
    }),
    buildOrder({
      id: 'ord_delivering_takeout',
      no: 'CE2612179005',
      type: 'takeout',
      title: '奶茶送到实验楼 402',
      desc: '少冰三分糖，别洒。',
      posterId: 'p1',
      posterName: '林同学',
      runnerId: 'r1',
      runnerName: '许一鸣',
      bounty: 7,
      creditRequirement: 80,
      stage: 'DELIVERING',
      createdAt: now - 35 * MIN,
      acceptedAt: now - 28 * MIN,
      pickedAt: now - 20 * MIN,
      promisedDeliverAt: now - 8 * MIN,
      lateMinutes: 8,
      pickupAddress: '茶百道（南门）',
      pickupNote: '取餐号 118',
      dropoffAddress: '实验楼 A 区 402',
      evidence: [evidenceOf('ev_mock_5', 'pickup', '奶茶封口完整', now - 20 * MIN)],
      distanceKm: { pickup: 0.8, total: 2.1 }
    }),
    buildOrder({
      id: 'ord_confirming_deliver',
      no: 'CE2612179006',
      type: 'deliver',
      title: '实习鉴定表送至教务处 3 号窗口',
      desc: '盖完章后送回宿舍楼下。',
      posterId: 'p2',
      posterName: '高同学',
      runnerId: 'r2',
      runnerName: '陈可',
      bounty: 15,
      creditRequirement: 85,
      stage: 'CONFIRMING',
      createdAt: now - 3 * HOUR,
      acceptedAt: now - 2.6 * HOUR,
      pickedAt: now - 2.3 * HOUR,
      deliveredAt: now - 2 * HOUR,
      promisedDeliverAt: now - 1 * HOUR,
      pickupAddress: '竹园 3 号楼 · 楼下',
      pickupNote: '纸质实习鉴定表两份，已装文件袋',
      dropoffAddress: '教务处 3 号窗口',
      evidence: [
        evidenceOf('ev_mock_6a', 'pickup', '文件袋正面（含姓名栏）', now - 2.3 * HOUR),
        evidenceOf('ev_mock_6b', 'delivery', '盖章后的鉴定表放在窗口', now - 2 * HOUR)
      ],
      distanceKm: { pickup: 0.6, total: 1.7 }
    }),
    buildOrder({
      id: 'ord_confirming_anomaly',
      no: 'CE2612179007',
      type: 'deliver',
      title: '教材送到 6 号楼一楼货架',
      desc: '两本教材，放在货架第二层。',
      posterId: 'p1',
      posterName: '林同学',
      runnerId: 'r1',
      runnerName: '许一鸣',
      bounty: 9,
      creditRequirement: 80,
      stage: 'CONFIRMING',
      createdAt: now - 150 * MIN,
      acceptedAt: now - 140 * MIN,
      pickedAt: now - 120 * MIN,
      deliveredAt: now - 30 * MIN,
      promisedDeliverAt: now - 20 * MIN,
      lateMinutes: 10,
      pickupAddress: '图书馆 1F 服务台',
      pickupNote: '两本教材，一本《数据结构》',
      dropoffAddress: '竹园 6 号楼 · 一楼货架',
      evidence: [
        evidenceOf('ev_mock_7a', 'pickup', '两本教材在服务台拍摄', now - 120 * MIN),
        evidenceOf('ev_mock_7b', 'delivery', '教材放在货架，画面略暗', now - 30 * MIN)
      ],
      anomaly: {
        kind: 'lost',
        raisedBy: 'poster',
        claim: '货架上没有找到教材，要求平台核实是否送错楼栋',
        at: now - 10 * MIN,
        evidence: [],
        pending: true
      },
      distanceKm: { pickup: 0.5, total: 1.5 }
    }),
    buildOrder({
      id: 'ord_done_purchase',
      no: 'CE2612179008',
      type: 'purchase',
      title: '代买创可贴和碘伏',
      desc: '药店最普通的就行，不挑品牌。',
      posterId: 'p1',
      posterName: '林同学',
      runnerId: 'r1',
      runnerName: '许一鸣',
      bounty: 9,
      creditRequirement: 80,
      stage: 'DONE',
      createdAt: now - 5 * HOUR,
      acceptedAt: now - 4.8 * HOUR,
      pickedAt: now - 4.5 * HOUR,
      deliveredAt: now - 4 * HOUR,
      completedAt: now - 3.9 * HOUR,
      promisedDeliverAt: now - 3.5 * HOUR,
      pickupAddress: '校医院药房',
      pickupNote: '校医院药房',
      dropoffAddress: '竹园 3 号楼 · 楼下交接点',
      goods: [
        { name: '创可贴', qty: 1, price: 5 },
        { name: '碘伏', qty: 1, price: 8 }
      ],
      estimatedGoodsPrice: 13,
      evidence: [
        evidenceOf('ev_mock_8a', 'pickup', '药房取药后拍摄', now - 4.5 * HOUR),
        evidenceOf('ev_mock_8b', 'delivery', '放在楼下交接点，可见门牌', now - 4 * HOUR)
      ],
      ratingByPoster: {
        stars: 5,
        tags: ['准时', '沟通清楚'],
        comment: '很快，还提醒我查看药品有效期。',
        at: now - 3.8 * HOUR,
        by: 'poster'
      },
      ratingByRunner: {
        stars: 4,
        tags: ['好沟通'],
        comment: '地址清楚，交接顺利。',
        at: now - 3.7 * HOUR,
        by: 'runner'
      }
    }),
    buildOrder({
      id: 'ord_done_deliver',
      no: 'CE2612179011',
      type: 'deliver',
      title: '打印装订材料送到实验楼 402',
      desc: '彩色打印 12 页，装订成册。',
      posterId: 'p1',
      posterName: '林同学',
      runnerId: 'r1',
      runnerName: '许一鸣',
      bounty: 11,
      creditRequirement: 90,
      stage: 'DONE',
      createdAt: now - 2 * 24 * HOUR,
      acceptedAt: now - 2 * 24 * HOUR + 10 * MIN,
      pickedAt: now - 2 * 24 * HOUR + 20 * MIN,
      deliveredAt: now - 2 * 24 * HOUR + 40 * MIN,
      completedAt: now - 2 * 24 * HOUR + 50 * MIN,
      promisedDeliverAt: now - 2 * 24 * HOUR + 60 * MIN,
      pickupAddress: '图书馆 1F 自助打印机',
      pickupNote: '彩色打印 12 页并装订',
      dropoffAddress: '实验楼 A 区 402',
      evidence: [
        evidenceOf('ev_mock_11a', 'pickup', '打印件页数齐全', now - 2 * 24 * HOUR + 20 * MIN),
        evidenceOf('ev_mock_11b', 'delivery', '放在 402 门口，门牌可见', now - 2 * 24 * HOUR + 40 * MIN)
      ],
      ratingByPoster: {
        stars: 4,
        tags: ['准时'],
        comment: '打印质量不错。',
        at: now - 2 * 24 * HOUR + 70 * MIN,
        by: 'poster'
      },
      ratingByRunner: {
        stars: 5,
        tags: ['好沟通'],
        comment: '需求描述清楚。',
        at: now - 2 * 24 * HOUR + 80 * MIN,
        by: 'runner'
      }
    }),
    buildOrder({
      id: 'ord_done_takeout',
      no: 'CE2612179012',
      type: 'takeout',
      title: '早餐代取送到自习室',
      desc: '两个包子一杯豆浆。',
      posterId: 'p1',
      posterName: '林同学',
      runnerId: 'r2',
      runnerName: '陈可',
      bounty: 6,
      creditRequirement: 80,
      stage: 'DONE',
      createdAt: now - 26 * HOUR,
      acceptedAt: now - 26 * HOUR + 5 * MIN,
      pickedAt: now - 26 * HOUR + 10 * MIN,
      deliveredAt: now - 26 * HOUR + 20 * MIN,
      completedAt: now - 26 * HOUR + 25 * MIN,
      promisedDeliverAt: now - 26 * HOUR + 30 * MIN,
      pickupAddress: '第一食堂二层 3 号窗口',
      pickupNote: '早餐窗口 3 号',
      dropoffAddress: '图书馆 3 层自习室',
      evidence: [evidenceOf('ev_mock_12', 'delivery', '放在自习室前台', now - 26 * HOUR + 20 * MIN)]
    }),
    buildOrder({
      id: 'ord_cancelled_takeout',
      no: 'CE2612179009',
      type: 'takeout',
      title: '食堂代取两份盖浇饭',
      desc: '二楼 8 号窗口。',
      posterId: 'p1',
      posterName: '林同学',
      runnerId: 'r3',
      runnerName: '林小满',
      bounty: 8,
      creditRequirement: 80,
      stage: 'CANCELLED',
      createdAt: now - 2 * HOUR,
      acceptedAt: now - 1.8 * HOUR,
      cancelledAt: now - 1 * HOUR,
      promisedDeliverAt: now - 1.2 * HOUR,
      pickupAddress: '第一食堂二层 8 号窗口',
      pickupNote: '取餐号 88',
      dropoffAddress: '竹园 3 号楼 · 楼下交接点'
    }),
    buildOrder({
      id: 'ord_cancelled_deliver',
      no: 'CE2612179010',
      type: 'deliver',
      title: '雨伞送到教学楼 A 座',
      desc: '一把长柄伞。',
      posterId: 'p2',
      posterName: '高同学',
      bounty: 5,
      creditRequirement: 0,
      stage: 'CANCELLED',
      createdAt: now - 80 * MIN,
      cancelledAt: now - 70 * MIN,
      promisedDeliverAt: now + 20 * MIN,
      pickupAddress: '梅园 1 号楼 · 楼下',
      pickupNote: '长柄伞一把',
      dropoffAddress: '教学楼 A 座 · 门厅'
    })
  ]

  state.orders = [...orders, ...state.orders]

  const byId = (id: string) => state.orders.find((o) => o.id === id) as ErrandOrder

  // DONE 单的历史结算流水（与订单上的评价一致）
  const doneOrder = byId('ord_done_purchase')
  seedEvents(state, doneOrder, doneOrder.completedAt as number, [
    { role: 'runner', event: 'order_done' },
    { role: 'runner', event: 'on_time_bonus' },
    { role: 'runner', event: 'review_good' },
    { role: 'runner', event: 'review_given' },
    { role: 'poster', event: 'confirm_on_time' },
    { role: 'poster', event: 'order_done_poster' },
    { role: 'poster', event: 'review_given' }
  ])

  // 历史完成单（两天前）同样保留流水，保证信用记录可追溯
  const doneDeliver = byId('ord_done_deliver')
  seedEvents(state, doneDeliver, doneDeliver.completedAt as number, [
    { role: 'runner', event: 'order_done' },
    { role: 'runner', event: 'on_time_bonus' },
    { role: 'runner', event: 'review_good' },
    { role: 'runner', event: 'review_given' },
    { role: 'poster', event: 'confirm_on_time' },
    { role: 'poster', event: 'order_done_poster' },
    { role: 'poster', event: 'review_given' }
  ])

  // 已取消单（发单方在已接单阶段取消，−2）
  const cancelled = byId('ord_cancelled_takeout')
  const cancelledLedger = seedEvents(state, cancelled, cancelled.cancelledAt as number, [
    { role: 'poster', event: 'cancel_after_accept' },
    { role: 'runner', event: 'no_fault_cancel' }
  ])
  cancelled.cancellation = makeCancellation({
    order: cancelled,
    id: 'cx_mock_1',
    stageAtCancel: 'ACCEPTED',
    initiator: 'poster',
    reasonCode: 'plan_changed',
    reasonText: '临时有课，不需要了',
    responsible: 'POSTER',
    deltaPoster: -2,
    deltaRunner: 0,
    ruleRefs: [
      '规则 A.2-5：已接单阶段发单方取消',
      '用户证据：0 张图片、8 字说明',
      '系统证据：接单时间与承诺送达时间均在有效期'
    ],
    ledgerIds: cancelledLedger,
    at: cancelled.cancelledAt as number
  })
  state.cancellations = [cancelled.cancellation as CancellationRecord]

  // 无人接单取消（双方 0 分）
  const noRunner = byId('ord_cancelled_deliver')
  const noRunnerLedger = seedEvents(state, noRunner, noRunner.cancelledAt as number, [
    { role: 'poster', event: 'cancel_before_accept' }
  ])
  noRunner.cancellation = makeCancellation({
    order: noRunner,
    id: 'cx_mock_2',
    stageAtCancel: 'OPEN',
    initiator: 'poster',
    reasonCode: 'no_runner',
    reasonText: '一直没人接单',
    responsible: 'NONE',
    deltaPoster: 0,
    deltaRunner: 0,
    ruleRefs: ['规则 A.2-1：待接单阶段发单方取消，双方 0 分，仅计数'],
    ledgerIds: noRunnerLedger,
    at: noRunner.cancelledAt as number
  })
  state.cancellations = [noRunner.cancellation as CancellationRecord, ...state.cancellations]

  state.revision = state.orders.length + state.credit.ledger.length
  return { state, migrationReport: migrated.report }
}

/** 默认当前跑腿员（演示用） */
export const DEFAULT_RUNNER_ID = 'r1'
/** 默认发单方（演示用） */
export const DEFAULT_POSTER_ID = 'p1'
