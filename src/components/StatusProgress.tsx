import { Text, View } from '@tarojs/components'
import type { ErrandOrder, OrderStage } from '../services/types'
import './StatusProgress.scss'

const NODES: { key: OrderStage; label: string }[] = [
  { key: 'OPEN', label: '待接单' },
  { key: 'ACCEPTED', label: '已接单' },
  { key: 'PICKED', label: '已取件' },
  { key: 'DELIVERING', label: '配送中' },
  { key: 'DELIVERED', label: '已送达' },
  { key: 'CONFIRMING', label: '待确认' },
  { key: 'DONE', label: '已完成' }
]

const indexOfStage = (stage: OrderStage) => NODES.findIndex((n) => n.key === stage)

export default function StatusProgress({ order }: { order: ErrandOrder }) {
  const cancelled = order.stage === 'CANCELLED'
  // 争议阶段没有独立节点，按「待确认」位置展示进度，状态卡文案另行提示争议中
  const rawIndex = indexOfStage(order.stage === 'DISPUTED' ? 'CONFIRMING' : order.stage)
  const lastIndex = cancelled ? 0 : Math.max(0, rawIndex)
  const pct = (lastIndex / (NODES.length - 1)) * 100

  return (
    <View className={`steps ${cancelled ? 'steps--cancelled' : ''}`}>
      <View className="steps__track">
        <View className="steps__base" />
        <View className="steps__fill" style={{ width: `${pct}%` }} />
      </View>
      <View className="steps__cols">
        {NODES.map((node, i) => {
          const done = !cancelled && i <= lastIndex
          const current = !cancelled && i === lastIndex && order.stage !== 'DONE'
          return (
            <View className="step" key={node.key}>
              <View
                className={`step__dot ${done ? 'step__dot--done' : ''} ${
                  current ? 'step__dot--current' : ''
                }`}
              />
              <Text className={`step__label ${done ? 'step__label--done' : ''}`}>{node.label}</Text>
            </View>
          )
        })}
      </View>
      {cancelled ? <Text className="steps__cancelled">订单已取消，流程终止</Text> : null}
    </View>
  )
}
