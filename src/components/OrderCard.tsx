import { Text, View } from '@tarojs/components'
import type { ReactNode } from 'react'
import type { Order } from '../types'
import { ORDER_TYPE_MAP } from '../constants'
import { deadlineText, money } from '../utils/format'
import { StatusPill, TypeBadge } from './Common'
import './OrderCard.scss'

interface Props {
  order: Order
  now: number
  action?: ReactNode
  extra?: ReactNode
  onClick?: () => void
}

const ACTIVE_STATUS = ['PENDING', 'ACCEPTED', 'PICKED', 'DELIVERING', 'DELIVERED', 'CONFIRMING']

export default function OrderCard({ order, now, action, extra, onClick }: Props) {
  const meta = ORDER_TYPE_MAP[order.type]
  const overdue = now > order.deadlineAt && ACTIVE_STATUS.includes(order.status)

  return (
    <View className="order-card" onClick={onClick}>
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
        <Text className="order-card__addr-text">{order.address}</Text>
      </View>

      <View className="order-card__tags">
        {overdue ? (
          <View className="mini-tag mini-tag--danger">{deadlineText(order.deadlineAt, now)}</View>
        ) : null}
        {order.lateMinutes ? (
          <View className="mini-tag mini-tag--warn">迟到 {order.lateMinutes} 分钟</View>
        ) : null}
        {order.status === 'ABNORMAL' ? (
          <View className="mini-tag mini-tag--danger">
            {order.disputeId ? '已进入仲裁' : '需人工处理'}
          </View>
        ) : null}
        {order.redlineFlags.length ? <View className="mini-tag mini-tag--warn">信息不完整</View> : null}
        {order.cancellation ? (
          <View className="mini-tag mini-tag--warn">
            {order.cancellation.by === 'sender' ? '发单方取消' : '跑腿员取消'}
          </View>
        ) : null}
        {order.runnerName ? <View className="mini-tag">跑腿员 {order.runnerName}</View> : null}
        {extra}
      </View>

      <View className="order-card__foot">
        <View className="row gap-8">
          <Text className="order-card__bounty">{money(order.bounty)}</Text>
          {overdue ? (
            <Text className="tiny muted">截止已过</Text>
          ) : (
            <Text className="tiny muted">{deadlineText(order.deadlineAt, now)}</Text>
          )}
        </View>
        {action}
      </View>
    </View>
  )
}
