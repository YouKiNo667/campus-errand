import type {
  AppState,
  EvidenceItem,
  Order,
  OrderStatus,
  ProblemEntry,
  RunnerProfile,
  Severity,
  TimelineItem
} from '../types'
import { ORDER_TYPE_MAP } from '../constants'
import { makeOrderNo, uid } from '../utils/format'

export const makeTimeline = (
  title: string,
  actor: string,
  at: number,
  opts: { detail?: string; tone?: TimelineItem['tone'] } = {}
): TimelineItem => ({
  id: uid('tl'),
  at,
  title,
  actor,
  detail: opts.detail,
  tone: opts.tone || 'normal'
})

export const makeEvidence = (label: string, note: string, tint: number, at: number): EvidenceItem => ({
  id: uid('ev'),
  label,
  note,
  tint,
  at
})

interface OrderSeed {
  type: Order['type']
  title: string
  desc: string
  fromWhere: string
  address: string
  senderName: string
  bounty: number
  minutes: number
  status?: OrderStatus
  runner?: RunnerProfile
  abnormalKind?: Order['abnormalKind']
  evidence?: EvidenceItem[]
  redlineFlags?: string[]
  source?: Order['source']
  createdAt?: number
  acceptedAgo?: number
  pickedAgo?: number
  deliveredAgo?: number
  completedAgo?: number
  rating?: Order['rating']
  disputeId?: string
  now: number
  no?: string
}

export const makeOrder = (seed: OrderSeed): Order => {
  const meta = ORDER_TYPE_MAP[seed.type]
  const now = seed.now
  const createdAt = seed.createdAt ?? now
  const status = seed.status || 'PENDING'
  const timeline: TimelineItem[] = [
    makeTimeline('发布需求', seed.senderName, createdAt, {
      detail: `${meta.label} · 悬赏 ${seed.bounty} 元 · 限时 ${seed.minutes} 分钟`
    })
  ]
  if (seed.acceptedAgo != null && seed.runner) {
    timeline.push(
      makeTimeline('跑腿员接单', seed.runner.name, now - seed.acceptedAgo * 60000, {
        detail: '接单后 5 分钟内需到达取件点'
      })
    )
  }
  if (seed.pickedAgo != null && seed.runner) {
    timeline.push(
      makeTimeline('已取件并留证', seed.runner.name, now - seed.pickedAgo * 60000, {
        detail: '取件照片已上传',
        tone: 'success'
      })
    )
  }
  if (seed.deliveredAgo != null && seed.runner) {
    timeline.push(
      makeTimeline('送达待确认', seed.runner.name, now - seed.deliveredAgo * 60000, {
        detail: '已上传送达照片，等待发单方确认',
        tone: 'success'
      })
    )
  }
  if (seed.completedAgo != null) {
    timeline.push(
      makeTimeline('发单方确认收货', seed.senderName, now - seed.completedAgo * 60000, {
        detail: `悬赏 ${seed.bounty} 元已结算`,
        tone: 'success'
      })
    )
  }

  return {
    id: uid('ord'),
    no: seed.no || makeOrderNo(),
    type: seed.type,
    title: seed.title,
    desc: seed.desc,
    fromWhere: seed.fromWhere,
    address: seed.address,
    senderName: seed.senderName,
    runnerId: seed.runner?.id,
    runnerName: seed.runner?.name,
    bounty: seed.bounty,
    createdAt,
    deadlineAt: createdAt + seed.minutes * 60000,
    acceptedAt: seed.acceptedAgo != null ? now - seed.acceptedAgo * 60000 : undefined,
    pickedAt: seed.pickedAgo != null ? now - seed.pickedAgo * 60000 : undefined,
    deliveredAt: seed.deliveredAgo != null ? now - seed.deliveredAgo * 60000 : undefined,
    completedAt: seed.completedAgo != null ? now - seed.completedAgo * 60000 : undefined,
    status,
    abnormalKind: seed.abnormalKind,
    evidence: seed.evidence || [],
    timeline,
    rating: seed.rating,
    disputeId: seed.disputeId,
    needPhoto: meta.needPhoto,
    redlineFlags: seed.redlineFlags || [],
    source: seed.source || 'seed'
  }
}

export const pushTimeline = (
  order: Order,
  title: string,
  actor: string,
  at: number,
  opts: { detail?: string; tone?: TimelineItem['tone'] } = {}
) => {
  order.timeline = [...order.timeline, makeTimeline(title, actor, at, opts)]
}

export const makeProblem = (
  scene: string,
  severity: Severity,
  text: string,
  role: string,
  at: number,
  orderNo?: string
): ProblemEntry => ({
  id: uid('pr'),
  at,
  scene,
  severity,
  text,
  role,
  orderNo
})

export const makeRunner = (seed: {
  id: string
  name: string
  college: string
  credit: number
  done: number
  onTimeRate: number
  complaints: number
  frozen?: boolean
  avatarTint: number
}): RunnerProfile => ({ ...seed, frozen: !!seed.frozen })

export const createSeedState = (): AppState => {
  const now = Date.now()
  const runners: RunnerProfile[] = [
    makeRunner({
      id: 'r1',
      name: '许一鸣',
      college: '计算机学院 · 大三',
      credit: 92,
      done: 128,
      onTimeRate: 0.96,
      complaints: 1,
      avatarTint: 0
    }),
    makeRunner({
      id: 'r2',
      name: '陈可',
      college: '外国语学院 · 大二',
      credit: 86,
      done: 74,
      onTimeRate: 0.91,
      complaints: 2,
      avatarTint: 1
    }),
    makeRunner({
      id: 'r3',
      name: '林小满',
      college: '机械学院 · 研一',
      credit: 74,
      done: 39,
      onTimeRate: 0.83,
      complaints: 3,
      avatarTint: 2
    }),
    makeRunner({
      id: 'r4',
      name: '赵子昂',
      college: '体育学院 · 大四',
      credit: 61,
      done: 21,
      onTimeRate: 0.7,
      complaints: 4,
      avatarTint: 3
    })
  ]

  const r1 = runners[0]
  const orders: Order[] = [
    makeOrder({
      now,
      type: 'express',
      title: '南门驿站取一个中号纸箱',
      desc: '取件码 8-2-1043，纸箱有点重（约 4kg），介意勿接。',
      fromWhere: '菜鸟驿站（南门）',
      address: '竹园 3 号楼 · 楼下交接点',
      senderName: '林同学',
      bounty: 6,
      minutes: 45,
      createdAt: now - 9 * 60000
    }),
    makeOrder({
      now,
      type: 'print',
      title: '图书馆打印 3 页 A4 双面',
      desc: '文件已发到打印店邮箱，黑白即可，装订左上角。',
      fromWhere: '图书馆 1F 自助打印机',
      address: '图书馆南门',
      senderName: '林同学',
      bounty: 5,
      minutes: 30,
      createdAt: now - 4 * 60000
    }),
    makeOrder({
      now,
      type: 'queue',
      title: '校医院帮取一个专家号',
      desc: '7:30 开始放号，需要排队取号后拍照发我。',
      fromWhere: '校医院挂号窗口',
      address: '梅园 7 号楼 · 楼下交接点',
      senderName: '林同学',
      bounty: 15,
      minutes: 90,
      createdAt: now - 16 * 60000
    }),
    makeOrder({
      now,
      type: 'medicine',
      title: '校医院药房代取感冒药',
      desc: '处方已开好，报手机号尾号 4021，注意别拿错。',
      fromWhere: '校医院药房',
      address: '竹园 3 号楼 · 楼下交接点',
      senderName: '林同学',
      bounty: 12,
      minutes: 50,
      createdAt: now - 22 * 60000,
      status: 'PICKED',
      runner: r1,
      acceptedAgo: 18,
      pickedAgo: 6,
      evidence: [makeEvidence('取件照片', '药房窗口取药后拍摄，清晰可见药盒', 0, now - 6 * 60000)]
    }),
    makeOrder({
      now,
      type: 'express',
      title: '杏园自提点取两件小包裹',
      desc: '两个小件，帮我放到 6 号楼楼下快递架即可。',
      fromWhere: '杏园快递自提点',
      address: '杏园 6 号楼 · 楼下交接点',
      senderName: '高同学',
      bounty: 8,
      minutes: 40,
      createdAt: now - 50 * 60000,
      status: 'CONFIRMING',
      runner: r1,
      acceptedAgo: 44,
      pickedAgo: 30,
      deliveredAgo: 9,
      evidence: [
        makeEvidence('取件照片', '两件包裹在自提点货架前拍摄', 1, now - 30 * 60000),
        makeEvidence('送达照片', '包裹放在楼下快递架，编号可见', 2, now - 9 * 60000)
      ]
    }),
    makeOrder({
      now,
      type: 'procedure',
      title: '教务处代交纸质实习鉴定表',
      desc: '材料在宿舍楼下取，交到教务处 3 号窗口盖章后送回。',
      fromWhere: '竹园 3 号楼 · 楼下',
      address: '教务处 3 号窗口',
      senderName: '林同学',
      bounty: 15,
      minutes: 120,
      createdAt: now - 26 * 3600000,
      status: 'COMPLETED',
      runner: r1,
      acceptedAgo: 25 * 60,
      pickedAgo: 24 * 60,
      deliveredAgo: 23 * 60,
      completedAgo: 23 * 60 - 5,
      rating: {
        stars: 5,
        tags: ['准时', '沟通清楚'],
        comment: '很快，还提醒我盖章位置。',
        at: now - 22 * 3600000
      },
      evidence: [
        makeEvidence('取件照片', '材料袋正面（含姓名栏）', 3, now - 24 * 60 * 60000),
        makeEvidence('送达照片', '盖章后的鉴定表', 0, now - 23 * 60 * 60000)
      ]
    })
  ]

  return {
    version: 2,
    role: 'sender',
    clockMode: 'day',
    senderName: '林同学',
    currentRunnerId: 'r1',
    orders,
    runners,
    disputes: [],
    problems: [],
    scenario: null,
    toast: null
  }
}
