import { Text, View } from '@tarojs/components'
import type { ReactNode } from 'react'
import type { ErrandOrder, ErrandType, OrderStage } from '../services/types'
import { ERRAND_TYPE_META, STAGE_LABEL } from '../services/constants'
import './Common.scss'

const TYPE_META: Record<ErrandType, { glyph: string; tint: string }> = {
  takeout: { glyph: '取', tint: '#2B5CE6' },
  purchase: { glyph: '买', tint: '#0E8F6B' },
  deliver: { glyph: '送', tint: '#B06A0C' }
}

const STAGE_TONE: Record<OrderStage, { color: string; bg: string }> = {
  OPEN: { color: '#1B54C8', bg: '#E9F1FF' },
  ACCEPTED: { color: '#2B5CE6', bg: 'rgba(43,92,230,0.12)' },
  PICKED: { color: '#0E7C86', bg: '#E4F6F8' },
  DELIVERING: { color: '#A8680A', bg: '#FFF4E0' },
  DELIVERED: { color: '#B26A00', bg: '#FFF1DC' },
  CONFIRMING: { color: '#C05621', bg: '#FFEFE2' },
  DISPUTED: { color: '#A11F36', bg: '#FCE9EC' },
  DONE: { color: '#0E8F6B', bg: 'rgba(14,143,107,0.12)' },
  CANCELLED: { color: '#6B7789', bg: '#EFF1F5' }
}

export function TypeBadge({ order, size = 'md' }: { order: ErrandOrder; size?: 'md' | 'sm' }) {
  const meta = TYPE_META[order.type]
  return (
    <View
      className={`type-badge type-badge--${size}`}
      style={{ backgroundImage: `linear-gradient(140deg, ${meta.tint}, ${meta.tint}c9)` }}
    >
      <Text>{meta.glyph}</Text>
    </View>
  )
}

export function StatusPill({ order }: { order: ErrandOrder }) {
  const tone = STAGE_TONE[order.stage]
  const label =
    order.anomaly && order.anomaly.pending && order.stage !== 'CANCELLED' && order.stage !== 'DISPUTED'
      ? `${STAGE_LABEL[order.stage]} · 争议中`
      : STAGE_LABEL[order.stage]
  return (
    <View className="pill" style={{ color: tone.color, backgroundColor: tone.bg }}>
      {label}
    </View>
  )
}

export function Empty({ text, hint }: { text: string; hint?: string }) {
  return (
    <View className="empty">
      <View className="empty__mark" />
      <Text className="empty__text">{text}</Text>
      {hint ? <Text className="empty__hint">{hint}</Text> : null}
    </View>
  )
}

export function SectionHeader({
  title,
  count,
  extra
}: {
  title: string
  count?: number
  extra?: ReactNode
}) {
  return (
    <View className="section-head">
      <View className="row gap-6 grow">
        <Text className="section-head__title">{title}</Text>
        {count !== undefined ? <View className="section-head__count">{count}</View> : null}
      </View>
      {extra}
    </View>
  )
}

export function Stat({
  value,
  label,
  tone = 'default'
}: {
  value: string | number
  label: string
  tone?: 'default' | 'warn' | 'danger' | 'ok'
}) {
  return (
    <View className="stat-box">
      <Text className={`stat-box__value stat-box__value--${tone}`}>{value}</Text>
      <Text className="stat-box__label">{label}</Text>
    </View>
  )
}

export function TypeLabel({ type }: { type: ErrandType }) {
  return <Text className="type-label">{ERRAND_TYPE_META[type].label}</Text>
}
