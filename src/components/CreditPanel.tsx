import { Text, View } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { useMemo, useState } from 'react'
import type { CreditRole, ErrandOrder, ErrandState } from '../services/types'
import { INITIAL_CREDIT, STAGE_META } from '../services/constants'
import { creditHistory, getScore, reconcileCredit } from '../services/credit'
import { APPEAL_STATUS_LABEL, checkAppealEligibility } from '../services/arbitration'
import { fmtDateTime } from '../utils/format'
import AppealSheet from './AppealSheet'
import { showToast } from './ui'
import './CreditPanel.scss'

interface Props {
  state: ErrandState
  userId: string
  role: CreditRole
  name: string
}

const ROLE_META: Record<CreditRole, { label: string; sub: string; color: string; bg: string }> = {
  poster: { label: '发单方信用', sub: 'credit_poster', color: '#2b5ce6', bg: 'rgba(43,92,230,0.1)' },
  runner: { label: '跑腿员信用', sub: 'credit_runner', color: '#0e8f6b', bg: 'rgba(14,143,107,0.1)' }
}

export default function CreditPanel({ state, userId, role, name }: Props) {
  const [appealOrder, setAppealOrder] = useState<ErrandOrder | null>(null)
  const meta = ROLE_META[role]
  const score = getScore(state.credit, userId, role)
  const history = useMemo(() => creditHistory(state.credit, userId, role), [state.credit, userId, role])
  const account = useMemo(() => reconcileCredit(state.credit, userId).find((r) => r.role === role), [
    state.credit,
    userId,
    role
  ])
  const recentDelta = useMemo(() => {
    const from = Date.now() - 30 * 24 * 3600000
    return history.filter((h) => h.createdAt >= from).reduce((sum, h) => sum + h.appliedDelta, 0)
  }, [history])
  const now = Date.now()

  const orderOf = (orderNo: string) => state.orders.find((o) => o.no === orderNo)

  return (
    <View className="credit-panel">
      <View className="credit-card">
        <View className="between">
          <View className="grow">
            <Text className="credit-card__owner">
              当前身份 · {meta.label} · {name}
            </Text>
            <View className="credit-card__scoreline">
              <Text className="credit-card__score" style={{ color: meta.color }}>
                {score}
              </Text>
              <Text className="credit-card__max">/ 100</Text>
            </View>
            <Text className="credit-card__note">
              只展示当前账号（{userId}）当前身份的分与流水；切换身份后跟随切换
            </Text>
          </View>
          <View className="credit-card__badge" style={{ color: meta.color, backgroundColor: meta.bg }}>
            {role === 'poster' ? '发单方' : '跑腿员'}
          </View>
        </View>

        <View className="credit-bar">
          <View
            className="credit-bar__fill"
            style={{ width: `${Math.max(2, Math.min(100, score))}%`, backgroundColor: meta.color }}
          />
        </View>

        <View className="credit-card__stats">
          <View className="credit-stat">
            <Text className="credit-stat__value">{recentDelta > 0 ? `+${recentDelta}` : recentDelta}</Text>
            <Text className="credit-stat__label">近 30 天变动</Text>
          </View>
          <View className="credit-stat">
            <Text className="credit-stat__value">{history.length}</Text>
            <Text className="credit-stat__label">流水条数</Text>
          </View>
          <View className="credit-stat">
            <Text className={`credit-stat__value ${account?.ok ? 'credit-stat__value--ok' : 'credit-stat__value--bad'}`}>
              {account?.ok ? '对账一致' : '对账异常'}
            </Text>
            <Text className="credit-stat__label">90 + Σ流水 = 当前分</Text>
          </View>
        </View>
        <Text className="credit-card__db">
          {`字段 ${meta.sub} · 另一身份分值不参与本页计算`}
        </Text>
      </View>

      <View className="credit-ledger">
        <View className="between credit-ledger__head">
          <Text className="credit-ledger__title">{meta.label}记录</Text>
          <Text className="tiny muted">按时间倒序 · 可申诉流水带入口</Text>
        </View>
        {history.length ? (
          history.map((item) => {
            const order = orderOf(item.orderNo)
            const hold = order?.ratingHold
            const holdRelated =
              item.event === 'review_held' || item.event === 'review_bad' || item.event === 'review_bad_poster'
            const appeal = order
              ? state.appeals.find(
                  (a) =>
                    a.orderId === order.id &&
                    a.role === role &&
                    (a.kind === 'rating'
                      ? item.event === 'review_held'
                      : a.ledgerIds.includes(item.id))
                )
              : undefined
            const appealableRow = item.appliedDelta < 0 || item.event === 'review_held'
            const eligibility =
              order && !appeal && appealableRow
                ? checkAppealEligibility(state, order.id, role, now, userId)
                : null

            return (
              <View className="ledger-row" key={item.id}>
                <View className="grow">
                  <View className="row gap-6">
                    <Text className="ledger-row__event">{item.eventLabel}</Text>
                    {item.status !== 'effective' ? (
                      <View className={`mini-tag ${item.status === 'reversed' ? 'mini-tag--warn' : 'mini-tag--info'}`}>
                        {item.statusLabel}
                      </View>
                    ) : null}
                    {hold && holdRelated && hold.status === 'HELD' ? (
                      <View className="mini-tag mini-tag--warn">评价已挂起</View>
                    ) : null}
                  </View>
                  <Text className="ledger-row__meta">
                    {item.orderNo ? `订单 ${item.orderNo}` : '无关联订单'} · {fmtDateTime(item.createdAt)}
                  </Text>
                  {item.note ? <Text className="ledger-row__note">{item.note}</Text> : null}

                  {appeal ? (
                    <View className="ledger-appeal">
                      <View className={`appeal-pill appeal-pill--${appeal.status.toLowerCase()}`}>
                        {appeal.kind === 'rating' ? '评价申诉 · ' : '判责申诉 · '}
                        {APPEAL_STATUS_LABEL[appeal.status]}
                      </View>
                      {appeal.status === 'PENDING' && order ? (
                        <Text
                          className="ledger-appeal__link"
                          onClick={() => Taro.navigateTo({ url: `/pages/order/index?id=${order.id}` })}
                        >
                          查看进度 / 裁决
                        </Text>
                      ) : null}
                    </View>
                  ) : eligibility && eligibility.ok ? (
                    <View className="ledger-appeal">
                      <Text
                        className="ledger-appeal__action"
                        onClick={() => order && setAppealOrder(order)}
                      >
                        对这笔流水发起申诉
                      </Text>
                      {eligibility.deadlineAt ? (
                        <Text className="ledger-appeal__deadline">
                          截止 {fmtDateTime(eligibility.deadlineAt)} · 剩 {eligibility.remainingMinutes} 分钟
                        </Text>
                      ) : null}
                    </View>
                  ) : null}
                </View>
                <View className="ledger-row__right">
                  <Text
                    className={`ledger-row__delta ${
                      item.appliedDelta > 0
                        ? 'ledger-row__delta--up'
                        : item.appliedDelta < 0
                        ? 'ledger-row__delta--down'
                        : ''
                    }`}
                  >
                    {item.appliedDelta > 0 ? `+${item.appliedDelta}` : item.appliedDelta}
                  </Text>
                  {item.delta !== item.appliedDelta ? (
                    <Text className="ledger-row__raw">记 {item.delta}</Text>
                  ) : null}
                </View>
              </View>
            )
          })
        ) : (
          <View className="credit-empty">
            <Text className="credit-empty__title">暂无记录</Text>
            <Text className="credit-empty__text">
              当前身份分值 {score}（初始 {INITIAL_CREDIT} 分），不借用另一身份分值兜底。
            </Text>
          </View>
        )}
      </View>

      <View className="credit-tip">
        <Text className="credit-tip__title">当前身份独立计分</Text>
        <Text className="credit-tip__text">
          发单方与跑腿员各一套分、各一套流水；评价只改被评方，评价方恒为 0；取消只扣责任方。
          已完成 24 小时内、取消判责或疑似恶意评价被挂起时，可在对应流水旁申诉 1 次。
          状态口径：{STAGE_META.DONE.label} 才结算完成分。
        </Text>
      </View>

      <AppealSheet
        visible={!!appealOrder}
        order={appealOrder}
        role={role}
        onClose={() => setAppealOrder(null)}
        onSubmitted={(res) => {
          if (!res.ok) {
            showToast(res.message, 'danger')
            return
          }
          setAppealOrder(null)
          showToast('申诉已提交，扣分流水进入「申诉中」', 'success')
        }}
      />
    </View>
  )
}
