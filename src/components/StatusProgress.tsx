import { Text, View } from '@tarojs/components'
import type { Order } from '../types'
import './StatusProgress.scss'

const NODES = [
  { key: 'PENDING', label: '待接单' },
  { key: 'ACCEPTED', label: '已接单' },
  { key: 'PICKED', label: '已取件' },
  { key: 'DELIVERING', label: '配送中' },
  { key: 'DELIVERED', label: '已送达' },
  { key: 'CONFIRMING', label: '待确认' },
  { key: 'COMPLETED', label: '已完成' }
]

const reachedNodes = (order: Order) => {
  const set = new Set<string>(['PENDING'])
  if (order.acceptedAt) set.add('ACCEPTED')
  if (order.pickedAt) set.add('PICKED')
  if (order.pickedAt && ['DELIVERING', 'DELIVERED', 'CONFIRMING', 'COMPLETED'].includes(order.status)) {
    set.add('DELIVERING')
  }
  if (order.deliveredAt) set.add('DELIVERED')
  if (['CONFIRMING', 'COMPLETED'].includes(order.status)) set.add('CONFIRMING')
  if (order.status === 'COMPLETED') set.add('COMPLETED')
  return set
}

export default function StatusProgress({ order }: { order: Order }) {
  const reached = reachedNodes(order)
  const lastIndex = NODES.reduce((acc, node, i) => (reached.has(node.key) ? i : acc), 0)
  const pct = (lastIndex / (NODES.length - 1)) * 100
  const abnormal = order.status === 'ABNORMAL'

  return (
    <View className="steps">
      <View className="steps__track">
        <View className="steps__base" />
        <View
          className={`steps__fill ${abnormal ? 'steps__fill--danger' : ''}`}
          style={{ width: `${pct}%` }}
        />
      </View>
      <View className="steps__cols">
        {NODES.map((node, i) => {
          const done = reached.has(node.key)
          const current = !abnormal && order.status === node.key
          return (
            <View className="step" key={node.key}>
              <View
                className={`step__dot ${done ? 'step__dot--done' : ''} ${
                  current ? 'step__dot--current' : ''
                } ${done && abnormal ? 'step__dot--danger' : ''}`}
              />
              <Text
                className={`step__label ${done ? 'step__label--done' : ''} ${
                  i > lastIndex ? 'step__label--todo' : ''
                }`}
              >
                {node.label}
              </Text>
            </View>
          )
        })}
      </View>
    </View>
  )
}
