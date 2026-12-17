import { Text, View } from '@tarojs/components'
import type { ReactNode } from 'react'
import type { DemoState, GatePhase } from './ui'
import './PageGate.scss'

interface Props {
  phase: GatePhase
  forced?: DemoState
  title: string
  onRetry: () => void
  onFinish: () => void
  onClear: () => void
  children: ReactNode
}

const SKELETON_ROWS = [1, 2, 3]

export default function PageGate({
  phase,
  forced,
  title,
  onRetry,
  onFinish,
  onClear,
  children
}: Props) {
  if (phase === 'ready') return <>{children}</>

  if (phase === 'loading') {
    return (
      <View className="page-gate">
        <View className="gate-skeleton">
          {SKELETON_ROWS.map((row) => (
            <View className="gate-skeleton__card" key={row}>
              <View className="gate-skeleton__line gate-skeleton__line--lg" />
              <View className="gate-skeleton__line" />
              <View className="gate-skeleton__line gate-skeleton__line--sm" />
            </View>
          ))}
        </View>
        <View className="gate-state">
          <Text className="gate-state__title">正在加载{title}…</Text>
          <Text className="gate-state__text">读取本地演示数据与规则引擎</Text>
          {forced === 'loading' ? (
            <View className="gate-state__actions">
              <View className="btn btn--sm btn--primary" onClick={onFinish}>
                结束加载（演示）
              </View>
            </View>
          ) : null}
        </View>
      </View>
    )
  }

  const timeout = phase === 'timeout'
  return (
    <View className="page-gate">
      <View className={`gate-state gate-state--${timeout ? 'timeout' : 'error'}`}>
        <View className="gate-state__mark">{timeout ? '⏱' : '!'}</View>
        <Text className="gate-state__title">
          {timeout ? `${title}加载超时` : `${title}加载失败`}
        </Text>
        <Text className="gate-state__text">
          {timeout
            ? '超过 8 秒未收到数据响应。演示版无后端，此处为五态自检的「超时」占位。'
            : '本地演示数据读取异常。演示版无后端，此处为五态自检的「错误」占位。'}
        </Text>
        <View className="gate-state__actions">
          <View className="btn btn--sm btn--primary" onClick={onRetry}>
            {timeout ? '重新加载' : '重试'}
          </View>
          <View className="btn btn--sm" onClick={onClear}>
            恢复正常态
          </View>
        </View>
        <Text className="gate-state__hint">
          五态自检开关在「场景实验室 · 五态自检」，当前演示态：{forced}
        </Text>
      </View>
    </View>
  )
}
