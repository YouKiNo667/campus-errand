import { Text, View } from '@tarojs/components'
import type { ReactNode } from 'react'
import type { ErrandOrder } from '../services/types'
import { ERRAND_TYPE_META } from '../services/constants'
import { creditRequirementLabel } from '../services/validation'
import { isOverdue, orderFlags } from '../services/selectors'
import { fmtClock, money } from '../utils/format'
import { StatusPill, TypeBadge } from './Common'
import './OrderCard.scss'

interface Props {
  order: ErrandOrder
  now: number
  role: 'poster' | 'runner'
  action?: ReactNode
  extra?: ReactNode
  onClick?: () => void
  highlight?: boolean
}

export default function OrderCard({
  order,
  now,
  role,
  action,
  extra,
  onClick,
  highlight
}: Props) {
  const meta = ERRAND_TYPE_META[order.type]
  const flags = orderFlags(order, now)
  const overdue = isOverdue(order, now)
  const counterpart =
    role === 'poster'
      ? order.runnerName
        ? `跑腿员 ${order.runnerName}`
        : '等待跑腿员接单'
      : `${order.posterName} 发布`

  return (
    <View
      className={`order-card ${overdue ? 'order-card--overdue' : ''} ${
        highlight ? 'order-card--focus' : ''
      }`}
      onClick={onClick}
    >
      <View className="order-card__top">
        <TypeBadge order={order} />
        <View className="grow order-card__head">
          <View className="row gap-6 order-card__kindline">
            <Text className="order-card__kind">{meta.label}</Text>
            <Text className="order-card__no">{order.no}</Text>
          </View>
          <Text className="order-card__title">{order.title}</Text>
        </View>
        <StatusPill order={order} />
      </View>

      <View className="order-card__addr">
        <View className="order-card__pin" />
        <Text className="order-card__addr-text">
          {role === 'runner' ? `${order.pickup.address} → ${order.dropoff.address}` : order.dropoff.address}
        </Text>
      </View>

      <View className="order-card__tags">
        {flags.autoCancelled ? (
          <View className="mini-tag mini-tag--warn">{flags.cancelText}</View>
        ) : flags.timingText ? (
          <View
            className={`mini-tag ${
              flags.timingText === '按时送达'
                ? 'mini-tag--ok'
                : flags.overdue || flags.timingText.includes('已超时')
                ? 'mini-tag--danger'
                : ''
            }`}
          >
            {flags.timingText}
          </View>
        ) : null}
        {flags.autoCancelled && flags.escrowText ? (
          <View className="mini-tag mini-tag--ok">{flags.escrowText}</View>
        ) : null}
        {flags.awaitingConfirm ? (
          <View className="mini-tag mini-tag--warn">待发单方确认收货</View>
        ) : null}
        {flags.disputed ? <View className="mini-tag mini-tag--danger">争议待判定</View> : null}
        {order.stage === 'CANCELLED' && !flags.autoCancelled && order.cancellation ? (
          <View className="mini-tag mini-tag--warn">
            已取消 · 责任方 {order.cancellation.responsible}
          </View>
        ) : null}
        <View className="mini-tag">{creditRequirementLabel(order.creditRequirement)}</View>
        <View className="mini-tag">{counterpart}</View>
        {extra}
      </View>

      {order.distanceKm ? (
        <View className="order-card__distance">
          <Text className="tiny muted">
            取件 {order.distanceKm.pickup} km · 全程 {order.distanceKm.total} km
          </Text>
          <Text className="order-card__p1">P1 演示占位 · 未接地图 SDK</Text>
        </View>
      ) : null}

      <View className="order-card__foot">
        <View className="row gap-8">
          <Text className="order-card__bounty">{money(order.bounty)}</Text>
          <Text className="tiny muted">承诺 {fmtClock(order.promisedDeliverAt)} 送达</Text>
        </View>
        {action}
      </View>
    </View>
  )
}
