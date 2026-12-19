import { Input, Text, Textarea, View } from '@tarojs/components'
import Taro, { useRouter } from '@tarojs/taro'
import { useEffect, useMemo, useState } from 'react'
import type {
  AnomalyKind,
  ErrandOrder,
  OrderEvidence,
  PartyId,
  ResponsibleParty
} from '../../services/types'
import {
  ANOMALY_META,
  AUTO_CONFIRM_HOURS,
  CANCELLATION_EVIDENCE,
  CANCEL_REASON_LABEL,
  STAGE_LABEL,
  STAGE_META
} from '../../services/constants'
import { ANOMALY_STAGE_MAP } from '../../services/state-machine'
import {
  cancelPermission,
  checkCancelEvidence,
  responsibleLabel
} from '../../services/cancellation'
import { checkRunnerCredit, creditRequirementLabel } from '../../services/validation'
import { getScore } from '../../services/credit'
import { isOverdue, lateMinutesOf, orderFlags, timingPhaseOf, timingText } from '../../services/selectors'
import { APPEAL_STATUS_LABEL, ARBITRATION_REASON_LABEL, checkAppealEligibility } from '../../services/arbitration'
import type { ArbitrationReason } from '../../services/arbitration'
import type { CancelOrderData, ResolveAnomalyData } from '../../services/orders'
import {
  useErrandState,
  errandActions,
  errandHelpers,
  defaultAccount,
  defaultPoster,
  defaultRunner
} from '../../store/errand'
import { fmtClock, fmtDateTime, money } from '../../utils/format'
import NavBar from '../../components/NavBar'
import PageGate from '../../components/PageGate'
import Sheet from '../../components/Sheet'
import StatusProgress from '../../components/StatusProgress'
import CancelSheet from '../../components/CancelSheet'
import AppealSheet from '../../components/AppealSheet'
import Toast from '../../components/Toast'
import { StatusPill, TypeBadge } from '../../components/Common'
import { loadUiRole, roleLabel, showToast, useAutoCancelExpired, useNow, usePageGate } from '../../components/ui'
import './order.scss'

const RATING_TAGS = ['准时', '沟通清楚', '态度好', '包装完好', '有礼貌']

const EVIDENCE_LABEL: Record<OrderEvidence['kind'], string> = {
  pickup: '取件留证',
  delivery: '送达照片',
  handover: '交接照片',
  damage: '损坏照片',
  chat: '沟通记录',
  other: '其他证据'
}

const ANOMALY_ORDER: AnomalyKind[] = ['timeout', 'damaged', 'lost', 'no_show', 'disputed']

const DISPUTE_RESPONSIBLE: { key: ResponsibleParty; label: string }[] = [
  { key: 'RUNNER', label: '跑腿员责任' },
  { key: 'POSTER', label: '发单方责任' },
  { key: 'NONE', label: '双方无责' },
  { key: 'PENDING_REVIEW', label: '证据不足 · 挂起' }
]

// 超时 / 损坏 / 送错为答辩必须走通的三类，其余保留以便演示
const DISPUTE_REASONS: ArbitrationReason[] = [
  'timeout',
  'damaged',
  'wrong_address',
  'lost',
  'not_received',
  'no_show',
  'disputed'
]

const DISPUTE_OUTCOME_LABEL = {
  CANCELLED: '订单已取消',
  COMPLETED: '订单已完成',
  UNCHANGED: '维持争议中，等待人工复核'
} as const

export default function OrderDetail() {
  const router = useRouter()
  const id = (router.params?.id || '') as string
  const state = useErrandState()
  const now = useNow()
  const gate = usePageGate()
  // R-12：详情页同样进页结算，避免从消息/实验室直达时看到过期 OPEN 单
  useAutoCancelExpired()
  const role = loadUiRole() as PartyId
  const order = id ? errandHelpers.order(state, id) : undefined

  const [cancelOpen, setCancelOpen] = useState(false)
  const [cancelResult, setCancelResult] = useState<CancelOrderData | null>(null)
  const [reportOpen, setReportOpen] = useState(false)
  const [appealOpen, setAppealOpen] = useState(false)
  const [reportKind, setReportKind] = useState<AnomalyKind>('disputed')
  const [reportClaim, setReportClaim] = useState('')
  const [reportPhoto, setReportPhoto] = useState(false)
  const [stars, setStars] = useState(5)
  const [tags, setTags] = useState<string[]>([])
  const [comment, setComment] = useState('')
  const [rateResult, setRateResult] = useState<{ targetDelta: number; selfDelta: number } | null>(null)
  const [disputeResponsible, setDisputeResponsible] = useState<ResponsibleParty>('RUNNER')
  const [disputeReason, setDisputeReason] = useState<ArbitrationReason>('timeout')
  const [disputeNote, setDisputeNote] = useState('')
  const [disputeCompensation, setDisputeCompensation] = useState('')
  const [disputeResult, setDisputeResult] = useState<ResolveAnomalyData | null>(null)

  useEffect(() => {
    if (!order) return
    const kind = order.anomaly?.kind
    const reason: ArbitrationReason =
      kind === 'damaged'
        ? 'damaged'
        : kind === 'lost'
        ? 'lost'
        : kind === 'no_show'
        ? 'no_show'
        : kind === 'disputed'
        ? 'disputed'
        : 'timeout'
    setDisputeReason(reason)
    setDisputeNote(order.anomaly?.claim || '')
    setDisputeCompensation('')
    setDisputeResult(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order?.id, order?.anomaly?.kind])

  const runnerScore = getScore(state.credit, defaultRunner.id, 'runner')
  const posterScore = getScore(state.credit, defaultPoster.id, 'poster')

  const reportEvidence: OrderEvidence[] = useMemo(
    () =>
      reportPhoto
        ? [
            {
              id: 'ev_report_ui',
              kind: 'other',
              note: '现场照片（演示占位）',
              placeholder: true,
              at: Date.now(),
              by: role
            }
          ]
        : [],
    [reportPhoto, role]
  )

  if (!order) {
    return (
      <View className="page order-page">
        <NavBar title="订单详情" />
        <PageGate
          phase={gate.phase}
          forced={gate.forced}
          title="订单详情"
          onRetry={gate.retry}
          onFinish={gate.finish}
          onClear={gate.clear}
        >
          <View className="order-missing">
            <Text className="order-missing__title">订单不存在或已被重置</Text>
            <Text className="order-missing__text">返回工作台重新选择订单，或在场景实验室重置演示数据。</Text>
            <View className="btn btn--primary" onClick={() => Taro.navigateBack()}>
              返回
            </View>
          </View>
        </PageGate>
        <Toast />
      </View>
    )
  }

  const flags = orderFlags(order, now)
  const overdue = isOverdue(order, now)
  const lateMinutes = lateMinutesOf(order)
  const timing = timingText(order, now)
  const timingPending = timingPhaseOf(order.stage) === 'pending'
  const overdueMinutes = Math.max(0, Math.round((now - order.promisedDeliverAt) / 60000))
  const perm = cancelPermission(order.stage, role)
  const isPoster = order.posterId === defaultPoster.id
  const isRunner = order.runnerId === defaultRunner.id
  const participant = role === 'poster' ? isPoster : isRunner || order.stage === 'OPEN'
  const creditCheck = checkRunnerCredit(order, runnerScore)
  const activeNeedsCancelEntry =
    participant &&
    order.stage !== 'DONE' &&
    order.stage !== 'CANCELLED' &&
    !(role === 'runner' && order.stage === 'OPEN')

  const stageMeta = STAGE_META[order.stage]
  const myRating = role === 'poster' ? order.ratingByPoster : order.ratingByRunner
  const otherRating = role === 'poster' ? order.ratingByRunner : order.ratingByPoster
  const canRate = order.stage === 'DONE' && participant && !myRating
  const allowedKinds = ANOMALY_ORDER.filter((kind) => ANOMALY_STAGE_MAP[kind].includes(order.stage))
  const reportCheck = checkCancelEvidence(order.stage, reportEvidence, reportClaim)
  const reportReady = reportClaim.trim().length >= 6 && reportCheck.ok
  const orderAppeals = state.appeals.filter((a) => a.orderId === order.id)
  const appealEligibility = checkAppealEligibility(state, order.id, role, now, defaultAccount.id)
  const hold = order.ratingHold
  const autoConfirmBlocked =
    order.stage === 'CONFIRMING' &&
    (!!order.anomaly?.pending ||
      hold?.status === 'HELD' ||
      state.appeals.some((a) => a.orderId === order.id && a.status === 'PENDING'))
  const showAppealCard =
    orderAppeals.length > 0 || !!hold || appealEligibility.ok || order.stage === 'CANCELLED'

  const resolveAppealDemo = (appealId: string, upheld: boolean) => {
    const res = errandActions.resolveAppeal({
      appealId,
      upheld,
      resolution: upheld ? '演示裁决：申诉成立，原判责冲正' : '演示裁决：申诉驳回，维持原判',
      now: Date.now()
    })
    showToast(res.message, res.ok ? 'success' : 'danger')
  }

  const submitDisputeVerdict = () => {
    const note = disputeNote.trim()
    if (note.length < 4) {
      showToast('请填写至少 4 字的裁决依据', 'danger')
      return
    }
    const raw = disputeCompensation.trim()
    const compensation = raw === '' ? undefined : Number(raw)
    if (compensation !== undefined && (!Number.isFinite(compensation) || compensation < 0)) {
      showToast('赔付金额需为不小于 0 的数字', 'danger')
      return
    }
    const res = errandActions.resolveAnomaly({
      orderId: order.id,
      responsible: disputeResponsible,
      reason: disputeReason,
      note,
      now: Date.now(),
      ...(compensation === undefined ? {} : { compensation })
    })
    if (!res.ok) {
      showToast(res.message, 'danger')
      return
    }
    setDisputeResult(res.data)
    showToast(res.message, 'success')
  }

  const toggleTag = (tag: string) => {
    setTags((prev) => (prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]))
  }

  const accept = () => {
    const res = errandActions.acceptOrder({
      orderId: order.id,
      runnerId: defaultRunner.id,
      expectedRevision: order.revision,
      idempotencyKey: `ui:${order.id}:${defaultRunner.id}`
    })
    if (res.ok) {
      showToast(
        res.code === 'IDEMPOTENT_REPLAY' ? '该单已接，重复提交已幂等返回' : '接单成功，请尽快取件',
        'success'
      )
    } else {
      showToast(res.message, 'danger')
    }
  }

  const pick = () => {
    const res = errandActions.pickOrder(order.id)
    showToast(res.message, res.ok ? 'success' : 'danger')
  }

  const start = () => {
    const res = errandActions.startDelivery(order.id)
    showToast(res.message, res.ok ? 'success' : 'danger')
  }

  const deliver = () => {
    const res = errandActions.markDelivered(order.id, { note: '送达交接点照片（演示占位）' })
    showToast(
      res.ok ? '已送达，等待发单方确认收货（跑腿员不能自行完成）' : res.message,
      res.ok ? 'success' : 'danger'
    )
  }

  const confirm = () => {
    const res = errandActions.confirmOrder(order.id, defaultPoster.id)
    showToast(
      res.ok ? '已确认收货，悬赏已结算，双方可互相评价' : res.message,
      res.ok ? 'success' : 'danger'
    )
  }

  const onCancelSubmitted = (result: ReturnType<typeof errandActions.cancelOrder>) => {
    if (!result.ok) {
      showToast(result.message, 'danger')
      return
    }
    setCancelOpen(false)
    setCancelResult(result.data)
    const decision = result.data.decision
    showToast(
      decision.orderOutcome === 'OPEN'
        ? `跑腿员已取消，订单回到待接单（跑腿员 ${decision.deltaRunner} 分）`
        : `订单已取消，责任方：${responsibleLabel(decision.responsible)}`,
      'success'
    )
  }

  const submitReport = () => {
    if (!reportReady) {
      showToast(reportCheck.message || '请填写至少 6 字问题描述', 'danger')
      return
    }
    const res = errandActions.raiseAnomaly({
      orderId: order.id,
      by: role,
      kind: reportKind,
      claim: reportClaim.trim(),
      evidence: reportPhoto ? [{ kind: 'other', note: '现场照片（演示占位）' }] : [],
      now: Date.now()
    })
    if (!res.ok) {
      showToast(res.message, 'danger')
      return
    }
    showToast('已报异常，等待平台判定', 'success')
    setReportOpen(false)
    setReportClaim('')
    setReportPhoto(false)
  }

  const submitRating = () => {
    const res = errandActions.rateOrder({
      orderId: order.id,
      by: role,
      stars,
      tags,
      comment: comment.trim(),
      now: Date.now()
    })
    if (!res.ok) {
      showToast(res.message, 'danger')
      return
    }
    setRateResult({ targetDelta: res.data.targetDelta, selfDelta: res.data.selfDelta })
    setComment('')
    const capped = stars >= 4 && res.data.targetDelta === 0
    showToast(
      capped
        ? '评价已提交，对方信用 +0（今日加分已达上限），我方 0'
        : `评价已提交，对方信用 ${res.data.targetDelta >= 0 ? '+' : ''}${res.data.targetDelta}，我方 0`,
      'success'
    )
  }

  const cancelEntry = (extraClass = '') => (
    <View
      className={`btn grow ${perm.allowed ? 'btn--danger' : 'btn--disabled'} ${extraClass}`}
      onClick={() => {
        if (perm.allowed) setCancelOpen(true)
        else showToast(perm.message, 'normal')
      }}
    >
      取消订单
    </View>
  )

  return (
    <View className="page order-page">
      <NavBar
        title="订单详情"
        subtitle={order.no}
        right={
          <Text className="order-copy" onClick={() => Taro.setClipboardData({ data: order.no })}>
            复制单号
          </Text>
        }
      />

      <PageGate
        phase={gate.phase}
        forced={gate.forced}
        title="订单详情"
        onRetry={gate.retry}
        onFinish={gate.finish}
        onClear={gate.clear}
      >
        <View className="order-body">
          <View className={`status-hero ${overdue ? 'status-hero--danger' : ''}`}>
            <View className="between">
              <View className="grow">
                <View className="row gap-8">
                  <Text className="status-hero__label">{stageMeta.label}</Text>
                  {order.anomaly && order.anomaly.pending ? (
                    <Text className="status-hero__abn">· 争议待判定</Text>
                  ) : null}
                  {order.autoConfirmed ? <Text className="status-hero__abn">· 超时自动确认</Text> : null}
                </View>
                <Text className="status-hero__hint">{stageMeta.hint}</Text>
              </View>
              <View className="status-hero__time">
                <Text className={`status-hero__countdown ${overdue ? 'status-hero__countdown--danger' : ''}`}>
                  {order.stage === 'DONE'
                    ? '已结清'
                    : order.stage === 'CANCELLED'
                    ? '已终止'
                    : order.stage === 'DISPUTED'
                    ? '争议中'
                    : timing}
                </Text>
                <Text className="status-hero__deadline">
                  {order.stage === 'DONE' || order.stage === 'CANCELLED'
                    ? fmtDateTime(order.completedAt || order.cancelledAt || now)
                    : `${fmtClock(order.promisedDeliverAt)} 承诺送达`}
                </Text>
              </View>
            </View>

            <View className="status-hero__progress">
              <StatusProgress order={order} />
            </View>

            {timingPending && overdue ? (
              <View className="inline-alert inline-alert--danger">
                已超时 {overdueMinutes} 分钟（承诺 {fmtClock(order.promisedDeliverAt)} 送达），系统已记录为超时证据，可能触发判责。
              </View>
            ) : null}
            {lateMinutes !== undefined && lateMinutes > 0 ? (
              <View className="inline-alert inline-alert--danger">
                实际送达比承诺时间晚 {lateMinutes} 分钟，将按规则 A 判责。
              </View>
            ) : null}
            {order.stage === 'CONFIRMING' && autoConfirmBlocked ? (
              <View className="inline-alert inline-alert--danger">
                争议处理中，暂不自动确认；需等待异常判定或申诉处理完成。
              </View>
            ) : order.stage === 'CONFIRMING' && flags.autoConfirmDeadline ? (
              <View className="inline-alert">
                送达 ≠ 完成：等待发单方确认收货；若不操作，将在{' '}
                {fmtDateTime(flags.autoConfirmDeadline)} 自动确认（送达满 {AUTO_CONFIRM_HOURS} 小时）。
              </View>
            ) : null}
            {flags.autoCancelled ? (
              <View className="inline-alert">
                {flags.cancelText}
                {flags.escrowText ? ` · ${flags.escrowText}` : ''}
              </View>
            ) : null}
            {order.anomaly && order.anomaly.pending ? (
              <View className="inline-alert inline-alert--danger">
                争议待判定：{ANOMALY_META[order.anomaly.kind].label} · {order.anomaly.claim}
              </View>
            ) : null}
          </View>

          {order.stage === 'DISPUTED' || disputeResult ? (
            <View className="detail-card dispute-card">
              <View className="between">
                <View className="section-title">争议裁决（平台演示）</View>
                <View className="pill dispute-card__pill">
                  {order.stage === 'DISPUTED' ? '待裁决' : '已裁决'}
                </View>
              </View>
              <Text className="dispute-intro">
                调用 services.resolveAnomaly：先冲正非责任方暂扣，再按责任方扣分，最后决定订单落位（规则 A.2 / docs/rules.md §9.9）。
              </Text>

              {order.stage === 'DISPUTED' ? (
                <View className="dispute-form">
                  <Text className="dispute-label">责任归属</Text>
                  <View className="wrap-row">
                    {DISPUTE_RESPONSIBLE.map((item) => (
                      <View
                        key={item.key}
                        className={`chip chip--mini ${
                          disputeResponsible === item.key ? 'chip--active' : ''
                        }`}
                        onClick={() => setDisputeResponsible(item.key)}
                      >
                        {item.label}
                      </View>
                    ))}
                  </View>

                  <Text className="dispute-label">裁决原因</Text>
                  <View className="wrap-row">
                    {DISPUTE_REASONS.map((reason) => (
                      <View
                        key={reason}
                        className={`chip chip--mini ${
                          disputeReason === reason ? 'chip--active' : ''
                        }`}
                        onClick={() => setDisputeReason(reason)}
                      >
                        {ARBITRATION_REASON_LABEL[reason]}
                      </View>
                    ))}
                  </View>

                  <Text className="dispute-label">裁决依据说明</Text>
                  <Textarea
                    className="textarea dispute-textarea"
                    placeholder="写清判定依据，至少 4 字"
                    value={disputeNote}
                    onInput={(e) => setDisputeNote(e.detail.value)}
                  />

                  <View className="dispute-comp">
                    <Text className="dispute-label">赔付金额（元，留空按规则推导）</Text>
                    <Input
                      className="input"
                      type="digit"
                      placeholder="未收到 / 丢失 / 送错默认全额悬赏"
                      value={disputeCompensation}
                      onInput={(e) => setDisputeCompensation(e.detail.value)}
                    />
                  </View>

                  <View className="btn btn--primary" onClick={submitDisputeVerdict}>
                    提交裁决
                  </View>
                  <Text className="dispute-foot">
                    超时、损坏、送错三类均可走通；选「证据不足 · 挂起」会维持争议中，等待人工复核。
                  </Text>
                </View>
              ) : null}

              {disputeResult ? (
                <View className="verdict-box">
                  <Text className="verdict-liability">{disputeResult.verdict.liability}</Text>

                  <View className="verdict-part">
                    <Text className="verdict-part__title">依据</Text>
                    {disputeResult.verdict.basis.map((item, i) => (
                      <Text className="verdict-part__item" key={i}>
                        · {item}
                      </Text>
                    ))}
                  </View>

                  <View className="verdict-part">
                    <Text className="verdict-part__title">处置</Text>
                    <View className="verdict-kv">
                      <Text className="verdict-kv__key">赔付金额</Text>
                      <Text className="verdict-kv__value">
                        {money(disputeResult.verdict.disposition.compensation)}
                      </Text>
                    </View>
                    <View className="verdict-kv">
                      <Text className="verdict-kv__key">信用变动</Text>
                      <Text className="verdict-kv__value">
                        发单方 {disputeResult.verdict.disposition.posterDelta} / 跑腿员{' '}
                        {disputeResult.verdict.disposition.runnerDelta}
                      </Text>
                    </View>
                    <View className="verdict-kv">
                      <Text className="verdict-kv__key">订单落位</Text>
                      <Text className="verdict-kv__value">
                        {DISPUTE_OUTCOME_LABEL[disputeResult.verdict.disposition.orderOutcome]}
                      </Text>
                    </View>
                    {disputeResult.verdict.disposition.warnings.map((item, i) => (
                      <Text className="verdict-part__item" key={i}>
                        · {item}
                      </Text>
                    ))}
                  </View>

                  <View className="verdict-part">
                    <Text className="verdict-part__title">冲正结果</Text>
                    {disputeResult.reversals.length ? (
                      disputeResult.reversals.map((item) => (
                        <Text className="verdict-part__item" key={item.ledgerId}>
                          · {roleLabel(item.role)}暂扣 {Math.abs(item.delta)} 分已冲正（流水 {item.ledgerId}）
                        </Text>
                      ))
                    ) : (
                      <Text className="verdict-part__item">
                        · 本次无冲正：没有可退回的暂扣流水，或责任方保留扣分
                      </Text>
                    )}
                  </View>
                </View>
              ) : null}
            </View>
          ) : null}

          <View className="detail-card">
            <View className="row gap-10">
              <TypeBadge order={order} />
              <View className="grow">
                <View className="row gap-6">
                  <Text className="detail-card__type">
                    {order.type === 'takeout' ? '代取外卖' : order.type === 'purchase' ? '代买商品' : '代送物品'}
                  </Text>
                  <Text className="detail-card__no">{order.no}</Text>
                </View>
                <Text className="detail-card__title">{order.title}</Text>
              </View>
              <StatusPill order={order} />
            </View>

            {order.desc ? <Text className="detail-card__desc">{order.desc}</Text> : null}

            <View className="kv-list">
              <View className="kv">
                <Text className="kv__key">取件地点</Text>
                <Text className="kv__value">
                  {order.pickup.address}
                  {order.pickup.note ? ` · ${order.pickup.note}` : ''}
                </Text>
              </View>
              <View className="kv">
                <Text className="kv__key">送达地址</Text>
                <Text className="kv__value">{order.dropoff.address}</Text>
              </View>
              <View className="kv">
                <Text className="kv__key">悬赏金额</Text>
                <Text className="kv__value kv__value--gold">
                  {money(order.bounty)}
                  {order.escrow?.status === 'refunded'
                    ? '（已退回）'
                    : order.escrow?.status === 'settled'
                    ? '（已结算）'
                    : '（平台托管）'}
                </Text>
              </View>
              <View className="kv">
                <Text className="kv__key">发单方</Text>
                <Text className="kv__value">{order.posterName}</Text>
              </View>
              <View className="kv">
                <Text className="kv__key">跑腿员</Text>
                <Text className="kv__value">{order.runnerName || '待接单'}</Text>
              </View>
              <View className="kv">
                <Text className="kv__key">创建时间</Text>
                <Text className="kv__value">{fmtDateTime(order.createdAt)}</Text>
              </View>
              <View className="kv">
                <Text className="kv__key">承诺送达</Text>
                <Text className="kv__value">{fmtDateTime(order.promisedDeliverAt)}</Text>
              </View>
            </View>

            {order.goods && order.goods.length ? (
              <View className="goods-list">
                <Text className="goods-list__title">商品清单 · 预估价 {money(order.estimatedGoodsPrice || 0)}</Text>
                {order.goods.map((g, i) => (
                  <Text className="goods-list__item" key={i}>
                    · {g.name} × {g.qty}
                    {g.price ? ` · ${money(g.price)}` : ''}
                  </Text>
                ))}
              </View>
            ) : null}
          </View>

          <View className="detail-card">
            <View className="between">
              <View className="section-title">定位与预计送达（P1）</View>
              <View className="p1-tag">演示占位</View>
            </View>
            <View className="kv-list">
              <View className="kv">
                <Text className="kv__key">取件点</Text>
                <Text className="kv__value">{order.pickup.address}</Text>
              </View>
              <View className="kv">
                <Text className="kv__key">送达点</Text>
                <Text className="kv__value">{order.dropoff.address}</Text>
              </View>
              <View className="kv">
                <Text className="kv__key">距离</Text>
                <Text className="kv__value">
                  {order.distanceKm
                    ? `取件 ${order.distanceKm.pickup} km · 全程 ${order.distanceKm.total} km`
                    : '未选点，暂无距离'}
                </Text>
              </View>
              <View className="kv">
                <Text className="kv__key">送达坐标</Text>
                <Text className="kv__value">
                  {order.dropoff.lat !== undefined && order.dropoff.lng !== undefined
                    ? `${order.dropoff.lat}, ${order.dropoff.lng}`
                    : '仅保存文字地址'}
                </Text>
              </View>
            </View>
            <Text className="p1-note">
              P1 仅做 mock 字段展示：不接地图 SDK、无实时轨迹、无定位权限；时间点由时限档位计算。
            </Text>
          </View>

          <View className="detail-card">
            <View className="between">
              <View className="section-title">接单信用门槛</View>
              <View className="pill credit-req-pill">{creditRequirementLabel(order.creditRequirement)}</View>
            </View>
            <View className="kv-list">
              <View className="kv">
                <Text className="kv__key">要求</Text>
                <Text className="kv__value">{creditRequirementLabel(order.creditRequirement)}</Text>
              </View>
              <View className="kv">
                <Text className="kv__key">我的跑腿信用</Text>
                <Text className="kv__value">{runnerScore}</Text>
              </View>
              {!creditCheck.ok ? (
                <View className="kv">
                  <Text className="kv__key">差额</Text>
                  <Text className="kv__value kv__value--danger">差 {creditCheck.shortfall} 分</Text>
                </View>
              ) : null}
              <View className="kv">
                <Text className="kv__key">我的发单信用</Text>
                <Text className="kv__value">{posterScore}</Text>
              </View>
            </View>
            <Text className="p1-note">
              门槛只校验跑腿员信用分；已有跑腿员接单后锁定，修改需取消后重发。
            </Text>
          </View>

          <View className="detail-card">
            <View className="between">
              <View className="section-title">证据链</View>
              <Text className="tiny muted">{order.evidence.length} 张 · 送达需拍照留证</Text>
            </View>
            {order.evidence.length ? (
              <View className="photo-grid">
                {order.evidence.map((ev) => (
                  <View className="photo" key={ev.id}>
                    <View className="photo__img">
                      <Text className="photo__badge">模拟图</Text>
                    </View>
                    <Text className="photo__label">{EVIDENCE_LABEL[ev.kind]}</Text>
                    <Text className="photo__note">{ev.note}</Text>
                    <Text className="photo__time">{fmtClock(ev.at)}</Text>
                  </View>
                ))}
              </View>
            ) : (
              <View className="photo-empty">暂无照片证据，出现争议时平台无法判断交接状态</View>
            )}
          </View>

          {order.cancellation ? (
            <View className="detail-card cancel-record">
              <View className="between">
                <View className="section-title">取消与责任判定</View>
                <View className="pill cancel-record__pill">
                  {responsibleLabel(order.cancellation.responsible)}
                </View>
              </View>
              <View className="kv-list">
                <View className="kv">
                  <Text className="kv__key">取消阶段</Text>
                  <Text className="kv__value">{STAGE_LABEL[order.cancellation.stageAtCancel]}</Text>
                </View>
                <View className="kv">
                  <Text className="kv__key">发起方</Text>
                  <Text className="kv__value">
                    {order.cancellation.initiator === 'poster' ? '发单方' : '跑腿员'}
                  </Text>
                </View>
                <View className="kv">
                  <Text className="kv__key">取消原因</Text>
                  <Text className="kv__value">{CANCEL_REASON_LABEL[order.cancellation.reasonCode]}</Text>
                </View>
                <View className="kv">
                  <Text className="kv__key">扣分结果</Text>
                  <Text className="kv__value kv__value--danger">
                    发单方 {order.cancellation.deltaPoster} · 跑腿员 {order.cancellation.deltaRunner}
                  </Text>
                </View>
                <View className="kv">
                  <Text className="kv__key">申诉截止</Text>
                  <Text className="kv__value">{fmtDateTime(order.cancellation.appealDeadlineAt)}</Text>
                </View>
              </View>
              <View className="verdict-list">
                {order.cancellation.ruleRefs.map((ref, i) => (
                  <Text className="verdict-list__item" key={i}>
                    · {ref}
                  </Text>
                ))}
              </View>
              {order.cancellation.verdict.disposition.warnings.length ? (
                <View className="verdict-warn">
                  {order.cancellation.verdict.disposition.warnings.map((w, i) => (
                    <Text className="verdict-warn__item" key={i}>
                      {w}
                    </Text>
                  ))}
                </View>
              ) : null}
            </View>
          ) : null}

          {showAppealCard ? (
            <View className="detail-card appeal-card">
              <View className="between">
                <View className="section-title">申诉与复核</View>
                <View className="pill appeal-card__pill">
                  {orderAppeals.length
                    ? `${orderAppeals.length} 次申诉`
                    : hold?.status === 'HELD'
                    ? '评价待复核'
                    : appealEligibility.ok
                    ? '可申诉'
                    : '不可申诉'}
                </View>
              </View>

              {hold ? (
                <View className={`rating-hold rating-hold--${hold.status.toLowerCase()}`}>
                  <Text className="rating-hold__title">
                    {hold.status === 'HELD'
                      ? '评价已挂起，等待复核'
                      : hold.status === 'REVOKED'
                      ? '复核结论：评价撤销'
                      : '复核结论：评价有效'}
                  </Text>
                  <Text className="rating-hold__text">{hold.reason}</Text>
                  <Text className="rating-hold__text">
                    {hold.status === 'HELD'
                      ? '差评暂不计分；被评方可在挂起后 24 小时内申诉 1 次。'
                      : hold.status === 'REVOKED'
                      ? '认定恶意评价，差评撤销且始终不计分。'
                      : '评价有效，已补扣对应身份 2 分。'}
                  </Text>
                  {hold.note ? <Text className="rating-hold__note">{hold.note}</Text> : null}
                </View>
              ) : null}

              {orderAppeals.map((appeal) => (
                <View className={`appeal-record appeal-record--${appeal.status.toLowerCase()}`} key={appeal.id}>
                  <View className="between">
                    <Text className="appeal-record__title">
                      {appeal.kind === 'rating' ? '疑似恶意评价申诉' : '判责申诉'} ·{' '}
                      {appeal.role === 'poster' ? '发单方' : '跑腿员'}
                    </Text>
                    <View className={`appeal-status appeal-status--${appeal.status.toLowerCase()}`}>
                      {APPEAL_STATUS_LABEL[appeal.status]}
                    </View>
                  </View>
                  <Text className="appeal-record__reason">
                    {CANCEL_REASON_LABEL[appeal.reasonCode]} · {appeal.reasonText}
                  </Text>
                  <Text className="tiny muted">
                    提交 {fmtDateTime(appeal.createdAt)} · 截止 {fmtDateTime(appeal.deadlineAt)}
                  </Text>
                  <Text className="appeal-record__result">
                    {appeal.status === 'PENDING'
                      ? '申诉中：扣分先保持生效，判定成立后自动冲正。'
                      : appeal.status === 'UPHELD'
                      ? '申诉成立：已生成冲正流水，原扣分已冲正。'
                      : '申诉驳回：维持原判，原扣分继续生效。'}
                  </Text>
                  {appeal.resolvedAt ? (
                    <Text className="appeal-record__resolution">
                      处理结果：{appeal.resolution} · {fmtDateTime(appeal.resolvedAt)}
                    </Text>
                  ) : null}
                  {appeal.status === 'PENDING' ? (
                    <View className="appeal-demo">
                      <Text className="appeal-demo__label">平台演示：</Text>
                      <View
                        className="btn btn--sm btn--ghost"
                        onClick={() => resolveAppealDemo(appeal.id, true)}
                      >
                        成立并冲正
                      </View>
                      <View
                        className="btn btn--sm"
                        onClick={() => resolveAppealDemo(appeal.id, false)}
                      >
                        驳回
                      </View>
                    </View>
                  ) : null}
                </View>
              ))}

              {!orderAppeals.length && appealEligibility.ok ? (
                <View className="appeal-entry">
                  <Text className="appeal-entry__text">{appealEligibility.message}</Text>
                  <View className="btn btn--sm btn--primary" onClick={() => setAppealOpen(true)}>
                    发起申诉
                  </View>
                </View>
              ) : null}
              {!orderAppeals.length && !appealEligibility.ok ? (
                <Text className="p1-note">{appealEligibility.message}</Text>
              ) : null}
              <Text className="p1-note">
                申诉端口位于订单详情与「我的-信用记录」对应流水旁，不是隐藏入口；同一订单同一身份仅 1 次。
              </Text>
            </View>
          ) : null}

          {order.stage === 'DONE' ? (
            <View className="detail-card">
              <View className="section-title">服务评价</View>
              <Text className="rate-note">
                评价只改被评方对应身份分，评价方自身恒为 0；同一订单每人仅 1 次。
              </Text>
              {hold && hold.status === 'HELD' ? (
                <View className="rating-hold rating-hold--held">
                  <Text className="rating-hold__title">评价已挂起，等待复核</Text>
                  <Text className="rating-hold__text">
                    {hold.stars} 星评价被系统判定为疑似恶意评价，暂不计分，也不显示扣分；
                    被评方可在挂起后 24 小时内申诉。
                  </Text>
                </View>
              ) : null}
              {myRating ? (
                <View className="rating-view">
                  <View className="row gap-6">
                    <View className="stars">
                      {[1, 2, 3, 4, 5].map((n) => (
                        <Text className={`star ${n <= myRating.stars ? 'star--on' : ''}`} key={n}>
                          ★
                        </Text>
                      ))}
                    </View>
                    <Text className="tiny muted">{fmtDateTime(myRating.at)}</Text>
                  </View>
                  {myRating.tags.length ? (
                    <View className="wrap-row" style={{ marginTop: '8px' }}>
                      {myRating.tags.map((t) => (
                        <View className="mini-tag" key={t}>
                          {t}
                        </View>
                      ))}
                    </View>
                  ) : null}
                  <Text className="rating-comment">{myRating.comment || '未填写文字评价'}</Text>
                  <Text className="rating-self">
                    {hold && hold.by === role
                      ? '该评价已挂起，等待复核，暂不计分'
                      : '我的信用变动：0（评价方不加分）'}
                  </Text>
                  {rateResult ? (
                    <Text className="rating-result">
                      本次评价已入账：对方信用 {rateResult.targetDelta >= 0 ? '+' : ''}
                      {rateResult.targetDelta}，我方 {rateResult.selfDelta}
                    </Text>
                  ) : null}
                </View>
              ) : canRate ? (
                <View className="rating-form">
                  <View className="stars stars--input">
                    {[1, 2, 3, 4, 5].map((n) => (
                      <Text className={`star ${n <= stars ? 'star--on' : ''}`} key={n} onClick={() => setStars(n)}>
                        ★
                      </Text>
                    ))}
                    <Text className="tiny muted" style={{ marginLeft: '6px' }}>
                      {stars} 星
                    </Text>
                  </View>
                  <View className="wrap-row">
                    {RATING_TAGS.map((t) => (
                      <View
                        className={`chip chip--mini ${tags.includes(t) ? 'chip--active' : ''}`}
                        key={t}
                        onClick={() => toggleTag(t)}
                      >
                        {t}
                      </View>
                    ))}
                  </View>
                  <Textarea
                    className="textarea"
                    placeholder="说说这次代办体验（低于 3 星请写明原因）"
                    value={comment}
                    onInput={(e) => setComment(e.detail.value)}
                  />
                  <View className="btn btn--primary" onClick={submitRating}>
                    提交评价
                  </View>
                  {rateResult ? (
                    <Text className="rating-self">
                      本次评价：对方信用 {rateResult.targetDelta >= 0 ? '+' : ''}
                      {rateResult.targetDelta}，我方 {rateResult.selfDelta}
                    </Text>
                  ) : null}
                </View>
              ) : (
                <View className="photo-empty">当前身份不是该订单参与方，无法评价</View>
              )}

              {otherRating ? (
                <View className="rating-other">
                  <Text className="rating-other__title">
                    {hold && hold.by !== role
                      ? hold.status === 'HELD'
                        ? '对方评价（已挂起）'
                        : hold.status === 'REVOKED'
                        ? '对方评价（已撤销）'
                        : '对方评价（已确认）'
                      : '对方评价'}
                  </Text>
                  <View className="row gap-6">
                    <View className="stars">
                      {[1, 2, 3, 4, 5].map((n) => (
                        <Text className={`star ${n <= otherRating.stars ? 'star--on' : ''}`} key={n}>
                          ★
                        </Text>
                      ))}
                    </View>
                    <Text className="tiny muted">{fmtDateTime(otherRating.at)}</Text>
                  </View>
                  <Text className="rating-comment">{otherRating.comment || '未填写文字评价'}</Text>
                </View>
              ) : null}
            </View>
          ) : null}

          <View className="detail-card">
            <View className="section-title">订单进度</View>
            <View className="timeline">
              {order.timeline.map((item) => (
                <View className="timeline__item" key={item.id}>
                  <View className="timeline__rail">
                    <View
                      className={`timeline__dot ${
                        item.tone === 'danger'
                          ? 'timeline__dot--danger'
                          : item.tone === 'warn'
                          ? 'timeline__dot--warn'
                          : item.tone === 'success'
                          ? 'timeline__dot--success'
                          : ''
                      }`}
                    />
                    <View className="timeline__line" />
                  </View>
                  <View className="grow timeline__content">
                    <View className="between">
                      <Text className="timeline__title">{item.title}</Text>
                      <Text className="tiny muted">{fmtDateTime(item.at)}</Text>
                    </View>
                    {item.detail ? <Text className="timeline__detail">{item.detail}</Text> : null}
                    <Text className="tiny muted">{item.actor}</Text>
                  </View>
                </View>
              ))}
            </View>
          </View>

          <View className="order-bottom-space" />
        </View>
      </PageGate>

      {gate.phase === 'ready' ? (
        <View className="order-actions">
          {!participant ? (
            <View className="btn btn--disabled grow">
              当前{roleLabel(role)}演示账号不是该单参与方，仅可查看
            </View>
          ) : order.stage === 'DONE' || order.stage === 'CANCELLED' ? (
            <View className="btn grow" onClick={() => Taro.navigateBack()}>
              订单已结束，返回列表
            </View>
          ) : role === 'runner' ? (
            <View>
              <View className="action-row">
                {order.stage === 'OPEN' ? (
                  <View className="btn btn--primary grow" onClick={accept}>
                    立即接单
                  </View>
                ) : !isRunner ? (
                  <View className="btn btn--disabled grow">
                    该单由{order.runnerName || '其他跑腿员'}负责，当前账号无法操作
                  </View>
                ) : order.stage === 'ACCEPTED' ? (
                  <View className="btn btn--primary grow" onClick={pick}>
                    拍照取件
                  </View>
                ) : order.stage === 'PICKED' ? (
                  <View className="btn btn--primary grow" onClick={start}>
                    开始配送
                  </View>
                ) : order.stage === 'DELIVERING' ? (
                  <View className="btn btn--primary grow" onClick={deliver}>
                    拍照并送达
                  </View>
                ) : (
                  <View className="btn btn--disabled grow">等待发单方确认收货</View>
                )}
              </View>
              <View className="action-row">
                {order.stage === 'DELIVERING' ? (
                  <View className="btn grow" onClick={() => setReportOpen(true)}>
                    报异常
                  </View>
                ) : null}
                {activeNeedsCancelEntry ? cancelEntry() : null}
              </View>
              {order.stage === 'DELIVERING' || order.stage === 'CONFIRMING' ? (
                <Text className="action-hint">
                  送达 ≠ 完成：进入待确认后必须由发单方确认，或满 24 小时自动确认；跑腿员没有自行完成入口。
                </Text>
              ) : null}
            </View>
          ) : (
            <View>
              <View className="action-row">
                {order.stage === 'CONFIRMING' || order.stage === 'DELIVERED' ? (
                  <View className="btn grow" onClick={() => setReportOpen(true)}>
                    未收到 / 有问题
                  </View>
                ) : null}
                {order.stage === 'CONFIRMING' || order.stage === 'DELIVERED' ? (
                  <View className="btn btn--primary grow" onClick={confirm}>
                    确认收货
                  </View>
                ) : null}
                {order.stage === 'DELIVERING' ? (
                  <View className="btn btn--primary grow" onClick={() => setReportOpen(true)}>
                    报异常（配送中）
                  </View>
                ) : null}
                {order.stage === 'OPEN' || order.stage === 'ACCEPTED' || order.stage === 'PICKED' ? (
                  <View className="btn grow" onClick={() => Taro.navigateBack()}>
                    返回等待进度
                  </View>
                ) : null}
              </View>
              <View className="action-row">
                {activeNeedsCancelEntry ? cancelEntry() : null}
              </View>
            </View>
          )}
        </View>
      ) : null}

      <CancelSheet
        visible={cancelOpen}
        order={order}
        role={role}
        onClose={() => setCancelOpen(false)}
        onSubmitted={onCancelSubmitted}
      />

      <AppealSheet
        visible={appealOpen}
        order={order}
        role={role}
        onClose={() => setAppealOpen(false)}
        onSubmitted={(res) => {
          if (!res.ok) {
            showToast(res.message, 'danger')
            return
          }
          setAppealOpen(false)
          showToast('申诉已提交，页面显示「申诉中」，扣分流水待判定', 'success')
        }}
      />

      <Sheet
        visible={!!cancelResult}
        title="取消结果"
        subtitle={cancelResult ? `${order.no} · ${responsibleLabel(cancelResult.decision.responsible)}` : ''}
        onClose={() => setCancelResult(null)}
        footer={
          <View className="sheet-actions">
            <View className="btn btn--primary grow" onClick={() => setCancelResult(null)}>
              知道了
            </View>
          </View>
        }
      >
        {cancelResult ? (
          <View className="cancel-result">
            <View className="cancel-result__headline">
              责任归属：{responsibleLabel(cancelResult.decision.responsible)}
            </View>
            <View className="cancel-result__grid">
              <View className="cancel-result__cell">
                <Text className="cancel-result__num">{cancelResult.decision.deltaPoster}</Text>
                <Text className="cancel-result__label">发单方扣分</Text>
              </View>
              <View className="cancel-result__cell">
                <Text className="cancel-result__num">{cancelResult.decision.deltaRunner}</Text>
                <Text className="cancel-result__label">跑腿员扣分</Text>
              </View>
              <View className="cancel-result__cell">
                <Text className="cancel-result__num">
                  {cancelResult.decision.orderOutcome === 'OPEN' ? '待接单' : '已取消'}
                </Text>
                <Text className="cancel-result__label">订单去向</Text>
              </View>
            </View>
            <View className="cancel-result__mine">
              本次对你（{roleLabel(role)}）的信用影响：
              {role === 'poster' ? cancelResult.decision.deltaPoster : cancelResult.decision.deltaRunner} 分
            </View>
            <Text className="cancel-result__title">判定依据</Text>
            {cancelResult.decision.verdict.basis.map((b, i) => (
              <Text className="cancel-result__item" key={i}>
                · {b}
              </Text>
            ))}
            {cancelResult.decision.warnings.length ? (
              <View className="verdict-warn">
                {cancelResult.decision.warnings.map((w, i) => (
                  <Text className="verdict-warn__item" key={i}>
                    {w}
                  </Text>
                ))}
              </View>
            ) : null}
            <Text className="cancel-result__foot">
              非责任方记 0 分流水；取消记录已写入双方信用记录，可在「我的」按身份查看。
            </Text>
          </View>
        ) : null}
      </Sheet>

      <Sheet
        visible={reportOpen}
        title={order.stage === 'CONFIRMING' || order.stage === 'DELIVERED' ? '未收到 / 有问题' : '报异常'}
        subtitle={`${order.no} · ${stageMeta.label}`}
        onClose={() => setReportOpen(false)}
        footer={
          <View className="sheet-actions">
            <View className="btn grow" onClick={() => setReportOpen(false)}>
              取消
            </View>
            <View
              className={`btn grow ${reportReady ? 'btn--primary' : 'btn--disabled'}`}
              onClick={submitReport}
            >
              提交
            </View>
          </View>
        }
      >
        <View className="report-sheet">
          <Text className="report-sheet__label">问题类型</Text>
          <View className="wrap-row">
            {allowedKinds.map((kind) => (
              <View
                key={kind}
                className={`chip chip--mini ${reportKind === kind ? 'chip--active' : ''}`}
                onClick={() => setReportKind(kind)}
              >
                {ANOMALY_META[kind].label}
              </View>
            ))}
          </View>
          <Text className="report-sheet__label">情况说明</Text>
          <Textarea
            className="textarea"
            placeholder="写清发生了什么、你的诉求（至少 6 字）"
            value={reportClaim}
            onInput={(e) => setReportClaim(e.detail.value)}
          />
          <View
            className={`photo-upload ${reportPhoto ? 'photo-upload--on' : ''}`}
            onClick={() => setReportPhoto((v) => !v)}
          >
            <View className="photo-upload__box">{reportPhoto ? '✓' : '+'}</View>
            <View className="grow">
              <Text className="photo-upload__title">
                {reportPhoto ? '已上传 1 张现场照片（演示占位）' : '上传现场照片'}
              </Text>
              <Text className="photo-upload__sub">{CANCELLATION_EVIDENCE[order.stage].hint}</Text>
            </View>
          </View>
          <Text className={`cancel-check ${reportCheck.ok ? 'cancel-check--ok' : ''}`}>
            {reportCheck.ok ? '证据要求已满足' : reportCheck.message}
          </Text>
        </View>
      </Sheet>

      <Toast />
    </View>
  )
}
