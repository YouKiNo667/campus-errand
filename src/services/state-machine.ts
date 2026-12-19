/**
 * 订单状态机（显式转移表 + 非法转移拒绝文案）
 *
 * 合法链路：
 *   OPEN(待接单) → ACCEPTED(已接单) → PICKED(已取件) → DELIVERING(配送中)
 *   → DELIVERED(已送达) → CONFIRMING(待确认) → DONE(已完成)
 * 终态：DONE / CANCELLED，不可再流转。
 * 异常（超时/爽约/损坏/丢失/争议中）是叠加在阶段上的 anomaly 标记，不新增阶段，
 * 只有仲裁动作 arbitration_cancel / arbitration_close 能改变阶段。
 */
import type {
  Actor,
  AnomalyKind,
  ErrandOrder,
  OrderAction,
  OrderStage,
  OrderTimelineItem
} from './types'
import { AUTO_CONFIRM_HOURS, STAGE_LABEL, STAGE_META } from './constants'
import { fail, ok, type RuleResult } from './codes'

export const ACTOR_LABEL: Record<Actor, string> = {
  poster: '发单方',
  runner: '跑腿员',
  system: '系统'
}

export interface TransitionDef {
  from: OrderStage
  action: OrderAction
  to: OrderStage
  actors: Actor[]
  actionLabel: string
  /** 写进订单时间线的事件名 */
  timelineTitle: string
  note: string
}

export const ACTION_LABEL: Record<OrderAction, string> = {
  runner_accept: '接单',
  runner_pick: '拍照取件',
  runner_start_delivery: '开始配送',
  runner_delivered: '确认送达',
  system_pending_confirm: '进入待确认',
  poster_confirm: '确认收货',
  system_auto_confirm: '超时自动确认',
  poster_cancel: '发单方取消',
  runner_cancel: '跑腿员取消',
  raise_anomaly: '报异常',
  arbitration_cancel: '仲裁取消',
  arbitration_close: '仲裁结案',
  arbitration_resume_accepted: '仲裁恢复已接单',
  arbitration_resume_picked: '仲裁恢复已取件',
  arbitration_resume_delivering: '仲裁恢复配送',
  arbitration_resume_confirming: '仲裁恢复待确认',
  dispute_escalate: '争议升级',
  system_auto_cancel: '超时无人接单自动取消'
}

/**
 * 全部合法转移，顺序与产品链路一致。
 * 同一 from + action 只允许一条定义（保证状态机确定性）。
 */
export const TRANSITIONS: TransitionDef[] = [
  {
    from: 'OPEN',
    action: 'runner_accept',
    to: 'ACCEPTED',
    actors: ['runner'],
    actionLabel: '接单',
    timelineTitle: '跑腿员接单',
    note: '原子接单，同一订单只允许一个跑腿员成功'
  },
  {
    from: 'OPEN',
    action: 'poster_cancel',
    to: 'CANCELLED',
    actors: ['poster'],
    actionLabel: '取消订单',
    timelineTitle: '发单方取消订单',
    note: '无人接单，责任方 NONE，双方 0 分，仅计数'
  },
  {
    from: 'OPEN',
    action: 'system_auto_cancel',
    to: 'CANCELLED',
    actors: ['system'],
    actionLabel: '超时无人接单自动取消',
    timelineTitle: '超时无人接单，系统自动取消',
    note: '承诺送达时间已过仍无人接单，双方 0 分、不计取消率，悬赏原路退回'
  },
  {
    from: 'ACCEPTED',
    action: 'runner_pick',
    to: 'PICKED',
    actors: ['runner'],
    actionLabel: '拍照取件',
    timelineTitle: '取件拍照留证',
    note: '取件需留证，作为后续判责证据'
  },
  {
    from: 'ACCEPTED',
    action: 'poster_cancel',
    to: 'CANCELLED',
    actors: ['poster'],
    actionLabel: '取消订单',
    timelineTitle: '发单方取消订单',
    note: '发单方 −2，跑腿员记 0 流水'
  },
  {
    from: 'ACCEPTED',
    action: 'runner_cancel',
    to: 'OPEN',
    actors: ['runner'],
    actionLabel: '取消订单',
    timelineTitle: '跑腿员取消订单',
    note: '跑腿员 −3，订单回到待接单重新派单'
  },
  {
    from: 'PICKED',
    action: 'runner_start_delivery',
    to: 'DELIVERING',
    actors: ['runner'],
    actionLabel: '开始配送',
    timelineTitle: '开始配送',
    note: '进入配送中后不可单方取消，只能报异常'
  },
  {
    from: 'PICKED',
    action: 'poster_cancel',
    to: 'CANCELLED',
    actors: ['poster'],
    actionLabel: '取消订单',
    timelineTitle: '发单方取消订单',
    note: '发单方 −3，需填写说明'
  },
  {
    from: 'PICKED',
    action: 'runner_cancel',
    to: 'CANCELLED',
    actors: ['runner'],
    actionLabel: '取消订单',
    timelineTitle: '跑腿员取消订单',
    note: '跑腿员 −5，必须上传物品状态照片'
  },
  {
    from: 'DELIVERING',
    action: 'runner_delivered',
    to: 'DELIVERED',
    actors: ['runner'],
    actionLabel: '确认送达',
    timelineTitle: '送达',
    note: '送达 ≠ 完成，必须上传送达照片'
  },
  {
    from: 'DELIVERING',
    action: 'raise_anomaly',
    to: 'DISPUTED',
    actors: ['poster', 'runner'],
    actionLabel: '报异常',
    timelineTitle: '报异常，进入争议中',
    note: '配送中只能报异常，订单进入 DISPUTED，等待仲裁裁决'
  },
  {
    from: 'ACCEPTED',
    action: 'raise_anomaly',
    to: 'DISPUTED',
    actors: ['poster', 'runner'],
    actionLabel: '报异常',
    timelineTitle: '报异常，进入争议中',
    note: '爽约 / 失联等异常进入 DISPUTED'
  },
  {
    from: 'ACCEPTED',
    action: 'arbitration_cancel',
    to: 'CANCELLED',
    actors: ['system'],
    actionLabel: '仲裁取消',
    timelineTitle: '仲裁判定取消订单',
    note: '已接单阶段异常仲裁后转取消'
  },
  {
    from: 'PICKED',
    action: 'arbitration_cancel',
    to: 'CANCELLED',
    actors: ['system'],
    actionLabel: '仲裁取消',
    timelineTitle: '仲裁判定取消订单',
    note: '已取件阶段异常仲裁后转取消'
  },
  {
    from: 'PICKED',
    action: 'raise_anomaly',
    to: 'DISPUTED',
    actors: ['poster', 'runner'],
    actionLabel: '报异常',
    timelineTitle: '报异常，进入争议中',
    note: '损坏 / 丢失等异常进入 DISPUTED'
  },
  {
    from: 'DELIVERED',
    action: 'system_pending_confirm',
    to: 'CONFIRMING',
    actors: ['system'],
    actionLabel: '进入待确认',
    timelineTitle: '进入待确认',
    note: '送达后系统自动进入待确认，开始 24 小时倒计时'
  },
  {
    from: 'DELIVERED',
    action: 'raise_anomaly',
    to: 'DISPUTED',
    actors: ['poster'],
    actionLabel: '未收到 / 有问题',
    timelineTitle: '发单方反馈未收到，进入争议中',
    note: '发单方反馈未收到时进入 DISPUTED，订单不会被自动确认'
  },
  {
    from: 'CONFIRMING',
    action: 'poster_confirm',
    to: 'DONE',
    actors: ['poster'],
    actionLabel: '确认收货',
    timelineTitle: '发单方确认收货',
    note: '确认收货才完成，并在 24h 内确认可 +1 发单方信用'
  },
  {
    from: 'CONFIRMING',
    action: 'system_auto_confirm',
    to: 'DONE',
    actors: ['system'],
    actionLabel: '超时自动确认',
    timelineTitle: '超时自动确认收货',
    note: '送达 24 小时未确认自动完成，标注「超时自动确认」'
  },
  {
    from: 'CONFIRMING',
    action: 'raise_anomaly',
    to: 'DISPUTED',
    actors: ['poster'],
    actionLabel: '未收到 / 有问题',
    timelineTitle: '发单方反馈未收到，进入争议中',
    note: '订单进入 DISPUTED，停止 24h 自动确认'
  },
  {
    from: 'DISPUTED',
    action: 'arbitration_cancel',
    to: 'CANCELLED',
    actors: ['system'],
    actionLabel: '仲裁取消',
    timelineTitle: '仲裁判定取消订单',
    note: '责任方成立，订单取消并按裁决扣分 / 赔付'
  },
  {
    from: 'DISPUTED',
    action: 'arbitration_close',
    to: 'DISPUTED',
    actors: ['system'],
    actionLabel: '仲裁挂起复核',
    timelineTitle: '证据不足，维持争议中',
    note: '证据不足需要人工复核，订单保持 DISPUTED，不会被自动确认'
  },
  {
    from: 'DISPUTED',
    action: 'arbitration_resume_accepted',
    to: 'ACCEPTED',
    actors: ['system'],
    actionLabel: '仲裁恢复订单',
    timelineTitle: '仲裁结案，恢复履约',
    note: '判定非跑腿员责任且物品未取，恢复已接单'
  },
  {
    from: 'DISPUTED',
    action: 'arbitration_resume_picked',
    to: 'PICKED',
    actors: ['system'],
    actionLabel: '仲裁恢复订单',
    timelineTitle: '仲裁结案，恢复履约',
    note: '判定非跑腿员责任，恢复已取件'
  },
  {
    from: 'DISPUTED',
    action: 'arbitration_resume_delivering',
    to: 'DELIVERING',
    actors: ['system'],
    actionLabel: '仲裁恢复订单',
    timelineTitle: '仲裁结案，恢复配送',
    note: '判定非跑腿员责任，恢复配送中，继续履约'
  },
  {
    from: 'DISPUTED',
    action: 'arbitration_resume_confirming',
    to: 'CONFIRMING',
    actors: ['system'],
    actionLabel: '仲裁恢复订单',
    timelineTitle: '仲裁结案，恢复待确认',
    note: '判定非跑腿员责任，恢复待确认，继续 24h 确认倒计时'
  },
  {
    from: 'DISPUTED',
    action: 'dispute_escalate',
    to: 'DISPUTED',
    actors: ['system'],
    actionLabel: '争议升级',
    timelineTitle: '争议超时升级人工介入',
    note: '超过升级时限仍未裁决，标记 escalated 等待人工处理'
  },
  {
    from: 'CONFIRMING',
    action: 'arbitration_cancel',
    to: 'CANCELLED',
    actors: ['system'],
    actionLabel: '仲裁取消',
    timelineTitle: '仲裁判定取消订单',
    note: '未收到申诉成立，订单取消并全额退还托管悬赏'
  },
  {
    from: 'DELIVERING',
    action: 'arbitration_cancel',
    to: 'CANCELLED',
    actors: ['system'],
    actionLabel: '仲裁取消',
    timelineTitle: '仲裁判定取消订单',
    note: '配送中异常仲裁后转取消'
  },
  {
    from: 'CONFIRMING',
    action: 'arbitration_close',
    to: 'CONFIRMING',
    actors: ['system'],
    actionLabel: '仲裁结案',
    timelineTitle: '仲裁结案，维持待确认',
    note: '证据不足需要复核，订单停在待确认继续等待确认或自动确认'
  }
]

const TRANSITION_MAP: Record<string, TransitionDef> = TRANSITIONS.reduce(
  (acc, def) => ({ ...acc, [`${def.from}:${def.action}`]: def }),
  {} as Record<string, TransitionDef>
)

export const findTransition = (from: OrderStage, action: OrderAction) =>
  TRANSITION_MAP[`${from}:${action}`]

/** 某动作要求订单处于哪些阶段（用于拒绝文案） */
export const requiredStagesOf = (action: OrderAction): OrderStage[] =>
  TRANSITIONS.filter((t) => t.action === action).map((t) => t.from)

export const isTerminal = (stage: OrderStage) => STAGE_META[stage].terminal

export const transitionsFrom = (stage: OrderStage) => TRANSITIONS.filter((t) => t.from === stage)

export const canTransition = (from: OrderStage, action: OrderAction, actor: Actor) => {
  const def = findTransition(from, action)
  return !!def && def.actors.includes(actor)
}

const stageList = (stages: OrderStage[]) =>
  Array.from(new Set(stages))
    .map((s) => `「${STAGE_LABEL[s]}」`)
    .join('或')

/** 非法转移的统一拒绝结果（含提示文案） */
export const rejectTransition = (
  from: OrderStage,
  action: OrderAction,
  actor: Actor
): RuleResult<never> => {
  if (isTerminal(from)) {
    return fail('TERMINAL_STATE', { currentStageLabel: STAGE_LABEL[from] })
  }
  const def = findTransition(from, action)
  if (!def) {
    return fail('ILLEGAL_TRANSITION', {
      actionLabel: ACTION_LABEL[action],
      requiredStages: stageList(requiredStagesOf(action)),
      currentStageLabel: STAGE_LABEL[from]
    })
  }
  if (!def.actors.includes(actor)) {
    return fail('NOT_YOUR_ACTION', {
      actionLabel: ACTION_LABEL[action],
      actorLabel: def.actors.map((a) => ACTOR_LABEL[a]).join('或')
    })
  }
  return fail('ILLEGAL_TRANSITION', {
    actionLabel: ACTION_LABEL[action],
    requiredStages: stageList(requiredStagesOf(action)),
    currentStageLabel: STAGE_LABEL[from]
  })
}

const uid = (prefix: string) =>
  `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`

export const makeTimeline = (
  order: ErrandOrder,
  title: string,
  actor: string,
  at: number,
  detail?: string,
  tone: OrderTimelineItem['tone'] = 'normal'
): OrderTimelineItem => ({
  id: uid('tl'),
  at,
  stage: order.stage,
  title,
  actor,
  detail,
  tone
})

export const pushTimeline = (
  order: ErrandOrder,
  title: string,
  actor: string,
  at: number,
  detail?: string,
  tone: OrderTimelineItem['tone'] = 'normal'
) => {
  order.timeline = [...order.timeline, makeTimeline(order, title, actor, at, detail, tone)]
}

/**
 * 执行一次状态转移（会修改传入的订单草稿）。
 * 调用前必须已从 store 克隆状态，本函数不做深拷贝。
 */
export const applyTransition = (
  order: ErrandOrder,
  action: OrderAction,
  actor: Actor,
  now: number,
  opts: { detail?: string; tone?: OrderTimelineItem['tone']; actorName?: string } = {}
): RuleResult<ErrandOrder> => {
  if (!canTransition(order.stage, action, actor)) {
    return rejectTransition(order.stage, action, actor) as RuleResult<never>
  }
  const def = findTransition(order.stage, action) as TransitionDef
  const from = order.stage
  order.stage = def.to
  order.revision += 1
  order.system.statusLog = [
    ...order.system.statusLog,
    { at: now, from, to: def.to, action, actor }
  ]

  switch (action) {
    case 'runner_accept':
      order.acceptedAt = now
      break
    case 'runner_pick':
      order.pickedAt = now
      order.system.pickedAt = now
      break
    case 'runner_delivered':
      order.deliveredAt = now
      order.system.deliveredAt = now
      order.system.actualDeliverAt = now
      break
    case 'poster_confirm':
      order.confirmedAt = now
      order.completedAt = now
      break
    case 'system_auto_confirm':
      order.confirmedAt = now
      order.completedAt = now
      order.autoConfirmed = true
      break
    case 'poster_cancel':
    case 'runner_cancel':
    case 'system_auto_cancel':
    case 'arbitration_cancel':
      order.cancelledAt = now
      break
    default:
      break
  }

  pushTimeline(
    order,
    def.timelineTitle,
    opts.actorName || ACTOR_LABEL[actor],
    now,
    opts.detail,
    opts.tone
  )
  return ok(order, def.note)
}

/** 待确认倒计时截止时间（送达时间 + 24h） */
export const confirmDeadlineOf = (order: ErrandOrder): number | undefined =>
  order.deliveredAt === undefined ? undefined : order.deliveredAt + AUTO_CONFIRM_HOURS * 3600000

/** 是否已到 24 小时自动确认时间 */
export const isAutoConfirmDue = (order: ErrandOrder, now: number): boolean => {
  if (order.stage !== 'CONFIRMING') return false
  const deadline = confirmDeadlineOf(order)
  return deadline !== undefined && now >= deadline
}

/** 异常标记是否属于「当前阶段可上报」的合法异常 */
export const ANOMALY_STAGE_MAP: Record<AnomalyKind, OrderStage[]> = {
  timeout: ['ACCEPTED', 'PICKED', 'DELIVERING', 'CONFIRMING'],
  no_show: ['OPEN', 'ACCEPTED', 'PICKED'],
  damaged: ['PICKED', 'DELIVERING', 'CONFIRMING', 'DELIVERED'],
  lost: ['PICKED', 'DELIVERING', 'CONFIRMING', 'DELIVERED'],
  disputed: ['ACCEPTED', 'PICKED', 'DELIVERING', 'CONFIRMING', 'DELIVERED']
}
