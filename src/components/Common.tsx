import { Text, View } from '@tarojs/components'
import type { Order, ProblemEntry, Severity } from '../types'
import { ABNORMAL_META, ORDER_TYPE_MAP, SEVERITY_META, STATUS_META } from '../constants'
import './Common.scss'

export function TypeBadge({ order, size = 'md' }: { order: Order; size?: 'md' | 'sm' }) {
  const meta = ORDER_TYPE_MAP[order.type]
  return (
    <View
      className={`type-badge type-badge--${size}`}
      style={{ backgroundImage: `linear-gradient(140deg, ${meta.tint}, ${meta.tint}c9)` }}
    >
      <Text>{meta.glyph}</Text>
    </View>
  )
}

export function StatusPill({ order }: { order: Order }) {
  const meta = STATUS_META[order.status]
  const abnormal = order.abnormalKind ? ABNORMAL_META[order.abnormalKind] : null
  const label = order.status === 'ABNORMAL' && abnormal ? `异常 · ${abnormal.label}` : meta.label
  return (
    <View className="pill" style={{ color: meta.color, backgroundColor: meta.bg }}>
      {label}
    </View>
  )
}

export function SeverityTag({ severity }: { severity: Severity }) {
  const meta = SEVERITY_META[severity]
  return (
    <View className="pill" style={{ color: meta.color, backgroundColor: meta.bg }}>
      {meta.label}
    </View>
  )
}

export function ProblemRow({
  problem,
  onRemove
}: {
  problem: ProblemEntry
  onRemove?: () => void
}) {
  const meta = SEVERITY_META[problem.severity]
  return (
    <View className="problem-row">
      <View className="problem-row__head">
        <View className="row gap-6 grow">
          <View className="problem-row__dot" style={{ backgroundColor: meta.color }} />
          <Text className="problem-row__scene">{problem.scene}</Text>
          <View className="pill" style={{ color: meta.color, backgroundColor: meta.bg }}>
            {meta.label}
          </View>
        </View>
        <Text className="tiny muted">{problem.role}</Text>
      </View>
      <Text className="problem-row__text">{problem.text}</Text>
      <View className="between problem-row__foot">
        <Text className="tiny muted">
          {problem.orderNo ? `订单 ${problem.orderNo}` : '无关联订单'}
        </Text>
        {onRemove ? (
          <Text className="tiny problem-row__remove" onClick={onRemove}>
            删除
          </Text>
        ) : null}
      </View>
    </View>
  )
}

export function Empty({ text }: { text: string }) {
  return (
    <View className="empty">
      <View className="empty__mark" />
      <Text>{text}</Text>
    </View>
  )
}
