import { Text, View } from '@tarojs/components'
import { useEffect, useMemo, useState } from 'react'
import type { CreditBook, CreditRole, UserCredit } from '../services/types'
import { INITIAL_CREDIT, STAGE_META } from '../services/constants'
import { creditHistory, getScore, reconcileCredit } from '../services/credit'
import { fmtDateTime } from '../utils/format'
import './CreditPanel.scss'

interface Identity {
  id: string
  name: string
}

interface Props {
  credit: CreditBook
  posterUser: Identity
  runnerUser: Identity
  defaultRole: CreditRole
}

const ROLE_META: Record<CreditRole, { label: string; sub: string; color: string; bg: string }> = {
  poster: { label: '发单方信用', sub: 'credit_poster', color: '#2b5ce6', bg: 'rgba(43,92,230,0.1)' },
  runner: { label: '跑腿员信用', sub: 'credit_runner', color: '#0e8f6b', bg: 'rgba(14,143,107,0.1)' }
}

export default function CreditPanel({ credit, posterUser, runnerUser, defaultRole }: Props) {
  const [role, setRole] = useState<CreditRole>(defaultRole)

  useEffect(() => {
    setRole(defaultRole)
  }, [defaultRole])

  const user = role === 'poster' ? posterUser : runnerUser
  const meta = ROLE_META[role]
  const score = getScore(credit, user.id, role)
  const history = useMemo(() => creditHistory(credit, user.id, role), [credit, user.id, role])
  const account = useMemo(() => reconcileCredit(credit, user.id).find((r) => r.role === role), [
    credit,
    user.id,
    role
  ])
  const recentDelta = useMemo(() => {
    const from = Date.now() - 30 * 24 * 3600000
    return history
      .filter((h) => h.createdAt >= from)
      .reduce((sum, h) => sum + h.appliedDelta, 0)
  }, [history])

  return (
    <View className="credit-panel">
      <View className="credit-tabs">
        {(['poster', 'runner'] as CreditRole[]).map((key) => (
          <View
            key={key}
            className={`credit-tab ${role === key ? 'credit-tab--active' : ''}`}
            onClick={() => setRole(key)}
          >
            <Text className="credit-tab__label">{ROLE_META[key].label}</Text>
            <Text className="credit-tab__sub">{getScore(credit, key === 'poster' ? posterUser.id : runnerUser.id, key)} 分</Text>
          </View>
        ))}
      </View>

      <View className="credit-card">
        <View className="between">
          <View className="grow">
            <Text className="credit-card__owner">
              {role === 'poster' ? '发单方身份' : '跑腿员身份'} · {user.name}
            </Text>
            <View className="credit-card__scoreline">
              <Text className="credit-card__score" style={{ color: meta.color }}>
                {score}
              </Text>
              <Text className="credit-card__max">/ 100</Text>
            </View>
            <Text className="credit-card__note">
              独立计分，不与其他身份加权平均；初始 {INITIAL_CREDIT} 分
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
          {`字段 ${meta.sub} · 门槛校验只读 ${role === 'runner' ? 'credit_runner' : 'credit_poster'}`}
        </Text>
      </View>

      <View className="credit-ledger">
        <View className="between credit-ledger__head">
          <Text className="credit-ledger__title">{ROLE_META[role].label}记录</Text>
          <Text className="tiny muted">按时间倒序</Text>
        </View>
        {history.length ? (
          history.map((item) => (
            <View className="ledger-row" key={item.id}>
              <View className="grow">
                <View className="row gap-6">
                  <Text className="ledger-row__event">{item.eventLabel}</Text>
                  {item.status !== 'effective' ? (
                    <View className={`mini-tag ${item.status === 'reversed' ? 'mini-tag--warn' : ''}`}>
                      {item.statusLabel}
                    </View>
                  ) : null}
                </View>
                <Text className="ledger-row__meta">
                  {item.orderNo ? `订单 ${item.orderNo}` : '无关联订单'} · {fmtDateTime(item.createdAt)}
                </Text>
                {item.note ? <Text className="ledger-row__note">{item.note}</Text> : null}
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
          ))
        ) : (
          <View className="credit-empty">
            <Text className="credit-empty__title">暂无记录</Text>
            <Text className="credit-empty__text">
              该身份当前分值 {score}（初始 {INITIAL_CREDIT} 分），不借用另一身份分值兜底。
            </Text>
          </View>
        )}
      </View>

      <View className="credit-tip">
        <Text className="credit-tip__title">两套分互不影响</Text>
        <Text className="credit-tip__text">
          评价行为只改被评方身份分，评价方自身恒为 0；取消只扣责任方；接单门槛只读跑腿员信用。
          状态口径：{STAGE_META.DONE.label} 才结算完成分。
        </Text>
      </View>
    </View>
  )
}

export type { UserCredit }
