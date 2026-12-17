import { Input, Text, Textarea, View } from '@tarojs/components'
import Taro, { useRouter } from '@tarojs/taro'
import { useState } from 'react'
import { ABNORMAL_META, ORDER_TYPE_MAP, RED_LINES, STATUS_META } from '../../constants'
import { actions, useStore } from '../../store'
import { nowOf } from '../../utils/rules'
import { deadlineText, fmtClock, fmtDateTime, money } from '../../utils/format'
import NavBar from '../../components/NavBar'
import Toast from '../../components/Toast'
import Sheet from '../../components/Sheet'
import StatusProgress from '../../components/StatusProgress'
import { StatusPill, TypeBadge } from '../../components/Common'
import './order.scss'

const RATING_TAGS = ['准时', '沟通清楚', '态度好', '包装完好', '有礼貌']

const CANCEL_REASONS = ['计划有变，不需要了', '信息填错了，重新发', '等太久了，不办了']

const DISPUTE_FAULTS: { key: 'runner' | 'sender' | 'both' | 'none'; label: string }[] = [
  { key: 'runner', label: '跑腿员全责' },
  { key: 'sender', label: '发单方全责' },
  { key: 'both', label: '双方责任' },
  { key: 'none', label: '平台兜底' }
]

export default function OrderDetail() {
  const router = useRouter()
  const id = (router.params?.id || '') as string
  const state = useStore()
  const now = nowOf(state.clockMode)
  const order = state.orders.find((o) => o.id === id)

  const [cancelOpen, setCancelOpen] = useState(false)
  const [cancelReason, setCancelReason] = useState(CANCEL_REASONS[0])
  const [cancelNote, setCancelNote] = useState('')

  const [stars, setStars] = useState(5)
  const [tags, setTags] = useState<string[]>([])
  const [comment, setComment] = useState('')

  const [disputeOpen, setDisputeOpen] = useState(false)
  const [fault, setFault] = useState<'runner' | 'sender' | 'both' | 'none'>('runner')
  const [creditDelta, setCreditDelta] = useState(12)
  const [compensation, setCompensation] = useState('10')
  const [resolution, setResolution] = useState('')

  const [reportOpen, setReportOpen] = useState(false)
  const [reportClaim, setReportClaim] = useState('')
  const [reportKind, setReportKind] = useState<'damaged' | 'lost' | 'timeout' | 'no_show' | 'disputed'>(
    'disputed'
  )

  if (!order) {
    return (
      <View className="page">
        <NavBar title="订单详情" />
        <View className="empty">订单不存在，可能已被重置</View>
      </View>
    )
  }

  const meta = ORDER_TYPE_MAP[order.type]
  const statusMeta = STATUS_META[order.status]
  const abnormal = order.abnormalKind ? ABNORMAL_META[order.abnormalKind] : null
  const dispute = order.disputeId ? state.disputes.find((d) => d.id === order.disputeId) : null
  const overdue = now > order.deadlineAt && order.status !== 'COMPLETED' && order.status !== 'ABNORMAL'
  const isSender = order.senderName === state.senderName
  const isRunner = order.runnerId === state.currentRunnerId
  const hasDeliveryPhoto = order.evidence.some((e) => e.label === '送达照片')

  const toggleTag = (tag: string) => {
    setTags((prev) => (prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]))
  }

  const submitRating = () => {
    actions.rateOrder(order.id, { stars, tags, comment: comment.trim() })
    setComment('')
  }

  const submitArbitration = () => {
    if (!dispute) return
    if (resolution.trim().length < 4) {
      actions.showToast('请写一句判责说明', 'danger')
      return
    }
    actions.resolveDispute(dispute.id, {
      fault,
      creditDelta: fault === 'runner' || fault === 'both' ? creditDelta : 0,
      compensation: Number(compensation) || 0,
      resolution: resolution.trim()
    })
    setDisputeOpen(false)
    setResolution('')
  }

  const submitReport = () => {
    if (reportClaim.trim().length < 4) {
      actions.showToast('请描述具体问题', 'danger')
      return
    }
    actions.openDispute({ orderId: order.id, kind: reportKind, claim: reportClaim.trim(), claimedBy: 'sender' })
    setReportOpen(false)
    setReportClaim('')
  }

  const callRunner = () => {
    actions.showToast('已向跑腿员发送催单提醒（演示）', 'normal')
  }

  return (
    <View className="page order-page">
      <NavBar
        title="订单详情"
        subtitle={order.no}
        right={
          <Text
            className="order-copy"
            onClick={() => {
              Taro.setClipboardData({ data: order.no })
            }}
          >
            复制单号
          </Text>
        }
      />

      <View className="order-body">
        <View className="status-hero">
          <View className="between">
            <View className="grow">
              <View className="row gap-8">
                <Text className="status-hero__label">{statusMeta.label}</Text>
                {abnormal ? <Text className="status-hero__abn">· {abnormal.label}</Text> : null}
              </View>
              <Text className="status-hero__hint">
                {order.cancellation
                  ? `已被${order.cancellation.by === 'sender' ? '发单方' : '跑腿员'}取消：${order.cancellation.reason}`
                  : abnormal
                  ? abnormal.hint
                  : statusMeta.hint}
              </Text>
            </View>
            <View className="status-hero__time">
              <Text className={`status-hero__countdown ${overdue ? 'status-hero__countdown--danger' : ''}`}>
                {order.status === 'COMPLETED' ? '已结清' : deadlineText(order.deadlineAt, now)}
              </Text>
              <Text className="status-hero__deadline">{fmtClock(order.deadlineAt)} 截止</Text>
            </View>
          </View>

          <View className="status-hero__progress">
            <StatusProgress order={order} />
          </View>

          {overdue && !abnormal ? (
            <View className="inline-alert">
              订单已超出约定时限，发单方可发起超时争议，平台将按延迟时长判责。
            </View>
          ) : null}
          {order.lateMinutes ? (
            <View className="inline-alert">实际送达比约定时间晚了 {order.lateMinutes} 分钟。</View>
          ) : null}
        </View>

        <View className="detail-card">
          <View className="row gap-10">
            <TypeBadge order={order} />
            <View className="grow">
              <View className="row gap-6">
                <Text className="detail-card__type">{meta.label}</Text>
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
              <Text className="kv__value">{order.fromWhere}</Text>
            </View>
            <View className="kv">
              <Text className="kv__key">送达地址</Text>
              <Text className="kv__value">{order.address}</Text>
            </View>
            <View className="kv">
              <Text className="kv__key">悬赏金额</Text>
              <Text className="kv__value kv__value--gold">{money(order.bounty)}（平台托管）</Text>
            </View>
            <View className="kv">
              <Text className="kv__key">发单方</Text>
              <Text className="kv__value">{order.senderName}</Text>
            </View>
            <View className="kv">
              <Text className="kv__key">跑腿员</Text>
              <Text className="kv__value">{order.runnerName || '待接单'}</Text>
            </View>
            <View className="kv">
              <Text className="kv__key">创建时间</Text>
              <Text className="kv__value">{fmtDateTime(order.createdAt)}</Text>
            </View>
          </View>

          {order.redlineFlags.length ? (
            <View className="flag-inline">
              {order.redlineFlags.map((f) => (
                <Text className="flag-inline__item" key={f}>
                  {f}
                </Text>
              ))}
            </View>
          ) : null}
        </View>

        <View className="detail-card">
          <View className="between">
            <View className="section-title">证据链</View>
            <Text className="tiny muted">
              {order.evidence.length} 张 · 送达需拍照留证
            </Text>
          </View>

          {order.evidence.length ? (
            <View className="photo-grid">
              {order.evidence.map((ev) => (
                <View className="photo" key={ev.id}>
                  <View className={`photo__img photo__img--${ev.tint}`}>
                    <Text className="photo__badge">模拟图</Text>
                  </View>
                  <Text className="photo__label">{ev.label}</Text>
                  <Text className="photo__note">{ev.note}</Text>
                  <Text className="photo__time">{fmtClock(ev.at)}</Text>
                </View>
              ))}
            </View>
          ) : (
            <View className="photo-empty">暂无照片证据，出现争议时平台无法判断交接状态</View>
          )}

          {isRunner && order.status === 'DELIVERING' && !hasDeliveryPhoto ? (
            <View
              className="btn btn--ghost"
              style={{ marginTop: '12px' }}
              onClick={() => {
                actions.addEvidence(order.id, '送达照片', '送达交接点照片（占位图模拟）')
                actions.showToast('已拍摄送达照片', 'success')
              }}
            >
              拍摄送达照片
            </View>
          ) : null}
        </View>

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

        {dispute ? (
          <View className={`detail-card dispute-block ${dispute.status === 'open' ? 'dispute-block--open' : ''}`}>
            <View className="between">
              <View className="section-title">争议记录</View>
              <View className={`pill ${dispute.status === 'open' ? 'dispute-state--open' : 'dispute-state--done'}`}>
                {dispute.status === 'open' ? '待判责' : '已判责'}
              </View>
            </View>
            <Text className="dispute-claim">{dispute.claim}</Text>
            <Text className="tiny muted">
              由{dispute.claimedBy === 'sender' ? '发单方' : '跑腿员'}发起 · {fmtDateTime(dispute.createdAt)}
            </Text>
            {dispute.status === 'resolved' ? (
              <View className="dispute-outcome">
                <Text className="dispute-outcome__text">{dispute.resolution}</Text>
                <View className="row gap-6" style={{ marginTop: '6px' }}>
                  <View className="mini-tag mini-tag--warn">信用 {dispute.creditDelta}</View>
                  <View className="mini-tag">赔付 {money(dispute.compensation)}</View>
                  <View className="mini-tag">
                    {dispute.fault === 'runner'
                      ? '跑腿员全责'
                      : dispute.fault === 'sender'
                      ? '发单方全责'
                      : dispute.fault === 'both'
                      ? '双方责任'
                      : '平台兜底'}
                  </View>
                </View>
              </View>
            ) : null}
            {state.role === 'admin' && dispute.status === 'open' ? (
              <View
                className="btn btn--primary"
                style={{ marginTop: '12px' }}
                onClick={() => {
                  setDisputeOpen(true)
                  setResolution('')
                  setCompensation(String(dispute.kind === 'damaged' ? 45 : 10))
                }}
              >
                处理这条争议
              </View>
            ) : null}
          </View>
        ) : null}

        {order.status === 'COMPLETED' ? (
          <View className="detail-card">
            <View className="section-title">服务评价</View>
            {order.rating ? (
              <View className="rating-view">
                <View className="row gap-6">
                  <View className="stars">
                    {[1, 2, 3, 4, 5].map((n) => (
                      <Text className={`star ${n <= order.rating!.stars ? 'star--on' : ''}`} key={n}>
                        ★
                      </Text>
                    ))}
                  </View>
                  <Text className="tiny muted">{fmtDateTime(order.rating.at)}</Text>
                  {order.rating.flagged ? (
                    <View className="mini-tag mini-tag--danger">疑似异常评价</View>
                  ) : null}
                </View>
                {order.rating.tags.length ? (
                  <View className="wrap-row" style={{ marginTop: '8px' }}>
                    {order.rating.tags.map((t) => (
                      <View className="mini-tag" key={t}>
                        {t}
                      </View>
                    ))}
                  </View>
                ) : null}
                {order.rating.comment ? (
                  <Text className="rating-comment">{order.rating.comment}</Text>
                ) : (
                  <Text className="rating-comment muted">未填写文字评价</Text>
                )}
              </View>
            ) : isSender ? (
              <View className="rating-form">
                <View className="stars stars--input">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <Text
                      className={`star ${n <= stars ? 'star--on' : ''}`}
                      key={n}
                      onClick={() => setStars(n)}
                    >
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
                  placeholder="说说这次代办体验（低于 3 星请写明原因，避免被判定为恶意差评）"
                  value={comment}
                  onInput={(e) => setComment(e.detail.value)}
                />
                <View className="btn btn--primary" onClick={submitRating}>
                  提交评价
                </View>
              </View>
            ) : (
              <View className="photo-empty">跑腿员与平台暂未收到评价</View>
            )}
          </View>
        ) : null}

        <View className="detail-card">
          <View className="section-title">平台红线</View>
          {RED_LINES.map((r) => (
            <View className="redline" key={r.title}>
              <Text className="redline__title">{r.title}</Text>
              <Text className="redline__detail">{r.detail}</Text>
            </View>
          ))}
        </View>

        <View className="order-bottom-space" />
      </View>

      <View className="order-actions">
        {state.role === 'runner' ? (
          order.status === 'ACCEPTED' ? (
            <View className="btn btn--primary grow" onClick={() => actions.pickOrder(order.id)}>
              拍照取件
            </View>
          ) : order.status === 'PICKED' ? (
            <View className="btn btn--primary grow" onClick={() => actions.startDelivery(order.id)}>
              开始配送
            </View>
          ) : order.status === 'DELIVERING' ? (
            <View className="row gap-10" style={{ width: '100%' }}>
              <View
                className="btn grow"
                onClick={() => {
                  actions.addEvidence(order.id, '送达照片', '送达交接点照片（占位图模拟）')
                  actions.showToast('已拍摄送达照片', 'success')
                }}
              >
                拍照
              </View>
              <View className="btn btn--primary grow" onClick={() => actions.deliverOrder(order.id)}>
                确认送达
              </View>
            </View>
          ) : order.status === 'CONFIRMING' ? (
            <View className="btn grow" onClick={callRunner}>
              等待发单方确认，催一下
            </View>
          ) : (
            <View className="btn btn--disabled grow">
              {order.status === 'COMPLETED' ? '订单已完成' : '当前状态无需操作'}
            </View>
          )
        ) : null}

        {state.role === 'sender' ? (
          order.status === 'PENDING' ? (
            <View className="btn btn--danger grow" onClick={() => setCancelOpen(true)}>
              取消订单
            </View>
          ) : order.status === 'CONFIRMING' || order.status === 'DELIVERED' ? (
            <View className="row gap-10" style={{ width: '100%' }}>
              <View className="btn grow" onClick={() => setReportOpen(true)}>
                申请仲裁
              </View>
              <View className="btn btn--primary grow" onClick={() => actions.confirmOrder(order.id)}>
                确认送达
              </View>
            </View>
          ) : order.status === 'COMPLETED' ? (
            <View className="btn grow" onClick={() => Taro.navigateBack()}>
              订单已完成，返回列表
            </View>
          ) : order.status === 'ABNORMAL' && !dispute ? (
            <View className="btn btn--danger grow" onClick={() => setReportOpen(true)}>
              申请平台仲裁
            </View>
          ) : (
            <View className="btn grow" onClick={callRunner}>
              催一下跑腿员
            </View>
          )
        ) : null}

        {state.role === 'admin' ? (
          <View className="row gap-10" style={{ width: '100%' }}>
            {dispute && dispute.status === 'open' ? (
              <View className="btn btn--primary grow" onClick={() => setDisputeOpen(true)}>
                处理纠纷
              </View>
            ) : null}
            {order.runnerId ? (
              <View
                className="btn btn--danger grow"
                onClick={() => actions.toggleFreeze(order.runnerId as string)}
              >
                冻结 / 解冻跑腿员
              </View>
            ) : (
              <View className="btn grow" onClick={() => Taro.navigateBack()}>
                返回订单总览
              </View>
            )}
          </View>
        ) : null}
      </View>

      <Sheet
        visible={cancelOpen}
        title="取消订单"
        subtitle="接单后取消会向跑腿员补偿 3 元，并计入爽约记录"
        onClose={() => setCancelOpen(false)}
        footer={
          <View className="sheet-actions">
            <View className="btn grow" onClick={() => setCancelOpen(false)}>
              不取消
            </View>
            <View
              className="btn btn--danger grow"
              onClick={() => {
                actions.cancelOrder(
                  order.id,
                  'sender',
                  cancelNote.trim() ? `${cancelReason}（${cancelNote.trim()}）` : cancelReason
                )
                setCancelOpen(false)
              }}
            >
              确认取消
            </View>
          </View>
        }
      >
        <View className="wrap-row" style={{ marginBottom: '14px' }}>
          {CANCEL_REASONS.map((r) => (
            <View
              key={r}
              className={`chip ${cancelReason === r ? 'chip--active' : ''}`}
              onClick={() => setCancelReason(r)}
            >
              {r}
            </View>
          ))}
        </View>
        <View className="field">
          <Text className="field__label">补充说明（选填）</Text>
          <Input
            className="input"
            placeholder="例如：临时有课，改天再办"
            value={cancelNote}
            onInput={(e) => setCancelNote(e.detail.value)}
          />
        </View>
      </Sheet>

      <Sheet
        visible={reportOpen}
        title="申请平台仲裁"
        subtitle="争议会让订单转为异常，由平台判责与赔付"
        onClose={() => setReportOpen(false)}
        footer={
          <View className="sheet-actions">
            <View className="btn grow" onClick={() => setReportOpen(false)}>
              取消
            </View>
            <View className="btn btn--primary grow" onClick={submitReport}>
              提交争议
            </View>
          </View>
        }
      >
        <View className="field" style={{ marginBottom: '14px' }}>
          <Text className="field__label">问题类型</Text>
          <View className="wrap-row">
            {(['damaged', 'lost', 'timeout', 'no_show', 'disputed'] as const).map((k) => (
              <View
                key={k}
                className={`chip ${reportKind === k ? 'chip--active' : ''}`}
                onClick={() => setReportKind(k)}
              >
                {ABNORMAL_META[k].label}
              </View>
            ))}
          </View>
        </View>
        <View className="field">
          <Text className="field__label">争议描述</Text>
          <Textarea
            className="textarea"
            placeholder="写清发生了什么、你的诉求"
            value={reportClaim}
            onInput={(e) => setReportClaim(e.detail.value)}
          />
        </View>
      </Sheet>

      <Sheet
        visible={disputeOpen}
        title="处理纠纷"
        subtitle={dispute ? dispute.claim : ''}
        onClose={() => setDisputeOpen(false)}
        footer={
          <View className="sheet-actions">
            <View className="btn grow" onClick={() => setDisputeOpen(false)}>
              取消
            </View>
            <View className="btn btn--primary grow" onClick={submitArbitration}>
              提交判责
            </View>
          </View>
        }
      >
        <View className="field" style={{ marginBottom: '14px' }}>
          <Text className="field__label">判责结果</Text>
          <View className="wrap-row">
            {DISPUTE_FAULTS.map((f) => (
              <View
                key={f.key}
                className={`chip ${fault === f.key ? 'chip--active' : ''}`}
                onClick={() => setFault(f.key)}
              >
                {f.label}
              </View>
            ))}
          </View>
        </View>
        <View className="field" style={{ marginBottom: '14px' }}>
          <Text className="field__label">信用扣分</Text>
          <View className="wrap-row">
            {[0, 4, 8, 12, 20].map((v) => (
              <View
                key={v}
                className={`chip ${creditDelta === v ? 'chip--active' : ''}`}
                onClick={() => setCreditDelta(v)}
              >
                {v === 0 ? '不扣分' : `-${v} 分`}
              </View>
            ))}
          </View>
        </View>
        <View className="field" style={{ marginBottom: '14px' }}>
          <Text className="field__label">赔付金额（元）</Text>
          <View className="wrap-row">
            {['0', '5', '10', '20', '45'].map((v) => (
              <View
                key={v}
                className={`chip ${compensation === v ? 'chip--active' : ''}`}
                onClick={() => setCompensation(v)}
              >
                {v === '0' ? '不赔付' : `¥${v}`}
              </View>
            ))}
          </View>
        </View>
        <View className="field">
          <Text className="field__label">判责说明</Text>
          <Textarea
            className="textarea"
            placeholder="写清依据，例如：送达照片无法证明交接位置"
            value={resolution}
            onInput={(e) => setResolution(e.detail.value)}
          />
        </View>
      </Sheet>

      <Toast />
    </View>
  )
}
