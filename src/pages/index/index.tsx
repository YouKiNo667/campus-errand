import { Text, Textarea, View } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { useMemo, useState } from 'react'
import type { Dispute, Order, OrderType, Role } from '../../types'
import {
  ABNORMAL_META,
  CREDIT_RULES,
  ORDER_TYPES,
  RED_LINES,
  ROLE_META
} from '../../constants'
import { actions, helpers, useStore } from '../../store'
import { SCENARIO_MAP } from '../../store/scenarios'
import { creditProfile, nowOf } from '../../utils/rules'
import { fmtClock, fmtDateTime, money } from '../../utils/format'
import OrderCard from '../../components/OrderCard'
import Toast from '../../components/Toast'
import ProblemPanel from '../../components/ProblemPanel'
import Sheet from '../../components/Sheet'
import { Empty, SeverityTag } from '../../components/Common'
import './index.scss'

type SenderFilter = 'active' | 'confirm' | 'abnormal' | 'done' | 'all'
type RunnerTab = 'hall' | 'tasks' | 'credit'
type AdminTab = 'orders' | 'disputes' | 'accounts'
type AdminFilter = 'all' | 'active' | 'abnormal' | 'done'

const NAV: Record<Role, { key: string; label: string; glyph: string; page?: string }[]> = {
  sender: [
    { key: 'orders', label: '我的订单', glyph: '单' },
    { key: 'create', label: '发布需求', glyph: '发', page: '/pages/create/index' },
    { key: 'lab', label: '场景实验', glyph: '场', page: '/pages/lab/index' }
  ],
  runner: [
    { key: 'hall', label: '接单大厅', glyph: '厅' },
    { key: 'tasks', label: '我的任务', glyph: '务' },
    { key: 'credit', label: '信用分', glyph: '信' }
  ],
  admin: [
    { key: 'orders', label: '订单总览', glyph: '单' },
    { key: 'disputes', label: '纠纷处理', glyph: '纠' },
    { key: 'accounts', label: '账号与信用', glyph: '号' }
  ]
}

const ACTIVE = ['ACCEPTED', 'PICKED', 'DELIVERING', 'DELIVERED', 'CONFIRMING']

const DISPUTE_FAULTS: { key: 'runner' | 'sender' | 'both' | 'none'; label: string }[] = [
  { key: 'runner', label: '跑腿员全责' },
  { key: 'sender', label: '发单方全责' },
  { key: 'both', label: '双方责任' },
  { key: 'none', label: '平台兜底' }
]
export default function Index() {
  const state = useStore()
  const now = nowOf(state.clockMode)
  const runner = helpers.currentRunner(state)
  const [senderFilter, setSenderFilter] = useState<SenderFilter>('active')
  const [runnerTab, setRunnerTab] = useState<RunnerTab>('hall')
  const [adminTab, setAdminTab] = useState<AdminTab>('orders')
  const [adminFilter, setAdminFilter] = useState<AdminFilter>('all')
  const [hallType, setHallType] = useState<'all' | OrderType>('all')
  const [sortByBounty, setSortByBounty] = useState(true)

  const [disputeSheet, setDisputeSheet] = useState<Dispute | null>(null)
  const [fault, setFault] = useState<'runner' | 'sender' | 'both' | 'none'>('runner')
  const [creditDelta, setCreditDelta] = useState(12)
  const [compensation, setCompensation] = useState('45')
  const [resolution, setResolution] = useState('')

  const myOrders = useMemo(
    () => state.orders.filter((o) => o.senderName === state.senderName),
    [state.orders, state.senderName]
  )

  const senderList = useMemo(() => {
    const list = [...myOrders]
    if (senderFilter === 'active') return list.filter((o) => ACTIVE.includes(o.status) || o.status === 'PENDING')
    if (senderFilter === 'confirm') return list.filter((o) => o.status === 'CONFIRMING' || o.status === 'DELIVERED')
    if (senderFilter === 'abnormal') return list.filter((o) => o.status === 'ABNORMAL')
    if (senderFilter === 'done') return list.filter((o) => o.status === 'COMPLETED')
    return list
  }, [myOrders, senderFilter])

  const hallList = useMemo(() => {
    let list = state.orders.filter((o) => o.status === 'PENDING')
    if (hallType !== 'all') list = list.filter((o) => o.type === hallType)
    list = [...list].sort((a, b) =>
      sortByBounty ? b.bounty - a.bounty : a.deadlineAt - b.deadlineAt
    )
    return list
  }, [state.orders, hallType, sortByBounty])

  const myTasks = useMemo(
    () => state.orders.filter((o) => o.runnerId === state.currentRunnerId),
    [state.orders, state.currentRunnerId]
  )
  const activeTasks = myTasks.filter((o) => ACTIVE.includes(o.status))
  const historyTasks = myTasks.filter((o) => !ACTIVE.includes(o.status) && o.status !== 'PENDING')

  const adminOrders = useMemo(() => {
    if (adminFilter === 'active') return state.orders.filter((o) => ACTIVE.includes(o.status) || o.status === 'PENDING')
    if (adminFilter === 'abnormal') return state.orders.filter((o) => o.status === 'ABNORMAL')
    if (adminFilter === 'done') return state.orders.filter((o) => o.status === 'COMPLETED')
    return state.orders
  }, [state.orders, adminFilter])

  const openDisputes = state.disputes.filter((d) => d.status === 'open')
  const resolvedDisputes = state.disputes.filter((d) => d.status === 'resolved')
  const profile = creditProfile(runner.credit)
  const night = state.clockMode === 'night'

  const go = (url: string) => Taro.navigateTo({ url })
  const openOrder = (order: Order) => go(`/pages/order/index?id=${order.id}`)

  const scenario = state.scenario ? SCENARIO_MAP[state.scenario.key] : null

  const submitDispute = () => {
    if (!disputeSheet) return
    const text = resolution.trim()
    if (text.length < 4) {
      actions.showToast('请写一句判责说明', 'danger')
      return
    }
    actions.resolveDispute(disputeSheet.id, {
      fault,
      creditDelta: fault === 'runner' || fault === 'both' ? creditDelta : 0,
      compensation: Number(compensation) || 0,
      resolution: text
    })
    setDisputeSheet(null)
    setResolution('')
  }

  const switchRole = (role: Role) => {
    actions.setRole(role)
    if (role === 'runner') setRunnerTab('hall')
    if (role === 'admin') setAdminTab('orders')
  }

  const navItems = NAV[state.role]
  const activeNavKey =
    state.role === 'sender' ? 'orders' : state.role === 'runner' ? runnerTab : adminTab

  const onNav = (item: { key: string; page?: string }) => {
    if (item.page) {
      go(item.page)
      return
    }
    if (state.role === 'runner') setRunnerTab(item.key as RunnerTab)
    if (state.role === 'admin') setAdminTab(item.key as AdminTab)
  }

  const creditTone = {
    good: { color: '#0e8f6b', bg: 'rgba(14,143,107,0.12)' },
    ok: { color: '#1b54c8', bg: 'rgba(27,84,200,0.1)' },
    warn: { color: '#a8680a', bg: 'rgba(201,130,30,0.14)' },
    bad: { color: '#d22c42', bg: 'rgba(210,44,66,0.1)' }
  }[profile.tone]

  return (
    <View className="page index-page">
      <View className="hero">
        {process.env.TARO_ENV === 'h5' ? (
          <View className="statusbar">
            <Text className="statusbar__time">{fmtClock(now)}</Text>
            <View className="statusbar__right">
              <View className="statusbar__signal">
                <View className="statusbar__bar" style={{ height: '4px' }} />
                <View className="statusbar__bar" style={{ height: '6px' }} />
                <View className="statusbar__bar" style={{ height: '8px' }} />
                <View className="statusbar__bar" style={{ height: '10px' }} />
              </View>
              <View className="statusbar__battery">
                <View className="statusbar__battery-fill" />
              </View>
            </View>
          </View>
        ) : null}

        <View className="hero__brand">
          <View className="hero__logo">信</View>
          <View className="grow">
            <Text className="hero__name">校园可信代办</Text>
            <Text className="hero__slogan">卖点不是快，是信用与责任</Text>
          </View>
          <View className="hero__chip" onClick={() => go('/pages/lab/index')}>
            场景实验室
          </View>
          <View
            className={`hero__clock ${night ? 'hero__clock--night' : ''}`}
            onClick={() => actions.setClockMode(night ? 'day' : 'night')}
          >
            {night ? '22:41 夜间' : `${fmtClock(now)} 实时`}
          </View>
        </View>

        <View className="roles">
          {(['sender', 'runner', 'admin'] as Role[]).map((r) => (
            <View
              key={r}
              className={`roles__item ${state.role === r ? 'roles__item--active' : ''}`}
              onClick={() => switchRole(r)}
            >
              {ROLE_META[r].label}
            </View>
          ))}
        </View>
      </View>

      <View className="index-body">
        {scenario && state.scenario ? (
          <View className="scenario-strip">
            <View className="scenario-strip__dot" />
            <View className="grow">
              <Text className="scenario-strip__title">场景播放中 · {scenario.title}</Text>
              <Text className="scenario-strip__step">
                第 {Math.min(state.scenario.cursor, scenario.steps.length)} / {scenario.steps.length} 步
                {state.scenario.cursor < scenario.steps.length
                  ? ` · 下一步：${scenario.steps[state.scenario.cursor].label}`
                  : ' · 已走完'}
              </Text>
            </View>
            <View className="scenario-strip__btn" onClick={() => go('/pages/lab/index')}>
              查看
            </View>
          </View>
        ) : null}

        {state.role === 'sender' ? (
          <View>
            <View className="stat-row">
              <View className="stat">
                <Text className="stat__num">
                  {myOrders.filter((o) => ACTIVE.includes(o.status) || o.status === 'PENDING').length}
                </Text>
                <Text className="stat__label">进行中</Text>
              </View>
              <View className="stat">
                <Text className="stat__num">
                  {myOrders.filter((o) => o.status === 'CONFIRMING').length}
                </Text>
                <Text className="stat__label">待确认</Text>
              </View>
              <View className="stat">
                <Text className="stat__num">{myOrders.filter((o) => o.status === 'COMPLETED').length}</Text>
                <Text className="stat__label">已完成</Text>
              </View>
              <View className="stat">
                <Text className="stat__num stat__num--danger">
                  {myOrders.filter((o) => o.status === 'ABNORMAL').length}
                </Text>
                <Text className="stat__label">异常</Text>
              </View>
            </View>

            <View className="publish-card" onClick={() => go('/pages/create/index')}>
              <View className="publish-card__icon">发</View>
              <View className="grow">
                <Text className="publish-card__title">发布一个代办需求</Text>
                <Text className="publish-card__sub">地址、时限、悬赏三步填完，系统自动校验红线</Text>
              </View>
              <View className="publish-card__arrow" />
            </View>

            <View className="filter-row">
              {(
                [
                  ['active', '进行中'],
                  ['confirm', '待确认'],
                  ['abnormal', '异常'],
                  ['done', '已完成'],
                  ['all', '全部']
                ] as [SenderFilter, string][]
              ).map(([key, label]) => (
                <View
                  key={key}
                  className={`chip ${senderFilter === key ? 'chip--active' : ''}`}
                  onClick={() => setSenderFilter(key)}
                >
                  {label}
                </View>
              ))}
            </View>

            {senderList.length ? (
              senderList.map((order) => (
                <OrderCard key={order.id} order={order} now={now} onClick={() => openOrder(order)} />
              ))
            ) : (
              <Empty text="这个分类下还没有订单" />
            )}
          </View>
        ) : null}

        {state.role === 'runner' ? (
          <View>
            <View className="runner-card">
              <View className="runner-card__head">
                <View className={`avatar avatar--${runner.avatarTint}`}>{runner.name.slice(0, 1)}</View>
                <View className="grow">
                  <View className="row gap-6">
                    <Text className="runner-card__name">{runner.name}</Text>
                    <View className="pill" style={{ color: creditTone.color, backgroundColor: creditTone.bg }}>
                      信用 {profile.label}
                    </View>
                    {runner.frozen ? <View className="pill runner-card__frozen">已冻结</View> : null}
                  </View>
                  <Text className="runner-card__college">{runner.college}</Text>
                </View>
                <View className="runner-card__score">
                  <Text className="runner-card__score-num">{runner.credit}</Text>
                  <Text className="runner-card__score-label">信用分</Text>
                </View>
              </View>
              <View className="credit-bar">
                <View
                  className="credit-bar__fill"
                  style={{ width: `${Math.min(100, runner.credit)}%`, backgroundColor: creditTone.color }}
                />
                <View className="credit-bar__mark" style={{ left: '70%' }} />
                <View className="credit-bar__mark" style={{ left: '80%' }} />
                <View className="credit-bar__mark" style={{ left: '90%' }} />
              </View>
              <View className="between runner-card__meta">
                <Text className="tiny muted">完成 {runner.done} 单 · 准时率 {Math.round(runner.onTimeRate * 100)}%</Text>
                <Text className="tiny" style={{ color: creditTone.color }}>
                  {profile.note}
                </Text>
              </View>
              {night ? (
                <View className="warn-banner">
                  22:00 后停止接单：现在只能查看任务与上报异常，接单按钮已关闭。
                </View>
              ) : null}
              {runner.frozen ? (
                <View className="warn-banner warn-banner--danger">
                  账号已被平台冻结，接单入口关闭，进行中的订单不会自动改派。
                </View>
              ) : null}
            </View>

            {runnerTab === 'hall' ? (
              <View>
                <View className="filter-row">
                  <View
                    className={`chip ${hallType === 'all' ? 'chip--active' : ''}`}
                    onClick={() => setHallType('all')}
                  >
                    全部类型
                  </View>
                  {ORDER_TYPES.map((t) => (
                    <View
                      key={t.key}
                      className={`chip ${hallType === t.key ? 'chip--active' : ''}`}
                      onClick={() => setHallType(t.key)}
                    >
                      {t.short}
                    </View>
                  ))}
                </View>
                <View className="between hall-head">
                  <Text className="tiny muted">{hallList.length} 条待接单</Text>
                  <View className="row gap-6">
                    <View
                      className={`hall-sort ${sortByBounty ? 'hall-sort--active' : ''}`}
                      onClick={() => setSortByBounty(true)}
                    >
                      悬赏优先
                    </View>
                    <View
                      className={`hall-sort ${!sortByBounty ? 'hall-sort--active' : ''}`}
                      onClick={() => setSortByBounty(false)}
                    >
                      时限优先
                    </View>
                  </View>
                </View>
                {hallList.length ? (
                  hallList.map((order) => {
                    const overdue = now > order.deadlineAt
                    return (
                      <OrderCard
                        key={order.id}
                        order={order}
                        now={now}
                        onClick={() => openOrder(order)}
                        action={
                          <View
                            className={`btn btn--sm ${overdue || night || runner.frozen ? 'btn--disabled' : 'btn--primary'}`}
                            onClick={(e) => {
                              e.stopPropagation()
                              actions.acceptOrder(order.id)
                            }}
                          >
                            {overdue ? '已超时' : night ? '夜间停止接单' : runner.frozen ? '账号冻结' : '接单'}
                          </View>
                        }
                      />
                    )
                  })
                ) : (
                  <Empty text="大厅暂时没有符合条件的订单" />
                )}
              </View>
            ) : null}

            {runnerTab === 'tasks' ? (
              <View>
                <View className="section-title tasks-title">进行中 · {activeTasks.length}</View>
                {activeTasks.length ? (
                  activeTasks.map((order) => (
                    <OrderCard
                      key={order.id}
                      order={order}
                      now={now}
                      onClick={() => openOrder(order)}
                      action={
                        <View className="task-hint">
                          {order.status === 'ACCEPTED'
                            ? '待取件拍照'
                            : order.status === 'PICKED'
                            ? '待开始配送'
                            : order.status === 'DELIVERING'
                            ? '待送达'
                            : '等待发单方确认'}
                        </View>
                      }
                    />
                  ))
                ) : (
                  <Empty text="还没有进行中的任务，去大厅接一单" />
                )}

                <View className="section-title tasks-title">历史 · {historyTasks.length}</View>
                {historyTasks.length ? (
                  historyTasks.map((order) => (
                    <OrderCard
                      key={order.id}
                      order={order}
                      now={now}
                      onClick={() => openOrder(order)}
                      extra={
                        order.rating ? (
                          <View className="mini-tag">
                            {order.rating.stars} 星
                          </View>
                        ) : null
                      }
                    />
                  ))
                ) : (
                  <Empty text="暂无历史任务" />
                )}
              </View>
            ) : null}

            {runnerTab === 'credit' ? (
              <View>
                <View className="card credit-card">
                  <View className="between">
                    <View>
                      <Text className="tiny muted">当前信用分</Text>
                      <View className="row gap-8" style={{ alignItems: 'baseline', marginTop: '4px' }}>
                        <Text className="credit-card__num" style={{ color: creditTone.color }}>
                          {runner.credit}
                        </Text>
                        <Text className="tiny muted">/ 100</Text>
                      </View>
                    </View>
                    <View className="pill" style={{ color: creditTone.color, backgroundColor: creditTone.bg }}>
                      {profile.label}
                    </View>
                  </View>
                  <View className="credit-rules">
                    {[
                      { range: '≥ 90', text: '可接全部订单，优先派单' },
                      { range: '80—89', text: '不可接 50 元以上订单' },
                      { range: '70—79', text: '仅可接 30 元以下，人工抽检' },
                      { range: '< 70', text: '暂停接单，需申诉恢复' }
                    ].map((r) => (
                      <View className="credit-rules__row" key={r.range}>
                        <Text className="credit-rules__range">{r.range}</Text>
                        <Text className="credit-rules__text">{r.text}</Text>
                      </View>
                    ))}
                  </View>
                  <View className="credit-restriction">
                    <Text className="tiny muted">当前接单上限</Text>
                    <Text className="credit-restriction__value">
                      {runner.frozen ? '0 元（已冻结）' : `单笔 ${profile.maxBounty} 元`}
                    </Text>
                  </View>
                </View>

                <View className="card">
                  <View className="section-title">信用加减分规则</View>
                  <View className="rule-list">
                    {CREDIT_RULES.map((r) => (
                      <View className="rule-list__row" key={r.label}>
                        <Text className="rule-list__label">{r.label}</Text>
                        <Text
                          className="rule-list__delta"
                          style={{ color: r.delta > 0 ? '#0e8f6b' : '#d22c42' }}
                        >
                          {r.delta > 0 ? `+${r.delta}` : r.delta}
                        </Text>
                      </View>
                    ))}
                  </View>
                </View>

                <View className="card">
                  <View className="section-title">红线（接单前必读）</View>
                  {RED_LINES.map((r) => (
                    <View className="redline" key={r.title}>
                      <Text className="redline__title">{r.title}</Text>
                      <Text className="redline__detail">{r.detail}</Text>
                    </View>
                  ))}
                </View>
              </View>
            ) : null}
          </View>
        ) : null}

        {state.role === 'admin' ? (
          <View>
            <View className="admin-stats">
              <View className="admin-stat">
                <Text className="admin-stat__num">{state.orders.length}</Text>
                <Text className="admin-stat__label">全部订单</Text>
              </View>
              <View className="admin-stat">
                <Text className="admin-stat__num">{state.orders.filter((o) => o.status === 'PENDING').length}</Text>
                <Text className="admin-stat__label">待接单</Text>
              </View>
              <View className="admin-stat">
                <Text className="admin-stat__num admin-stat__num--danger">{openDisputes.length}</Text>
                <Text className="admin-stat__label">待判责</Text>
              </View>
              <View className="admin-stat">
                <Text className="admin-stat__num admin-stat__num--danger">
                  {state.orders.filter((o) => o.status === 'ABNORMAL').length}
                </Text>
                <Text className="admin-stat__label">异常单</Text>
              </View>
            </View>

            {adminTab === 'orders' ? (
              <View>
                <View className="filter-row">
                  {(
                    [
                      ['all', '全部'],
                      ['active', '进行中'],
                      ['abnormal', '异常'],
                      ['done', '已完成']
                    ] as [AdminFilter, string][]
                  ).map(([key, label]) => (
                    <View
                      key={key}
                      className={`chip ${adminFilter === key ? 'chip--active' : ''}`}
                      onClick={() => setAdminFilter(key)}
                    >
                      {label}
                    </View>
                  ))}
                </View>
                {adminOrders.map((order) => (
                  <OrderCard
                    key={order.id}
                    order={order}
                    now={now}
                    onClick={() => openOrder(order)}
                    extra={
                      <View className="mini-tag">
                        {order.senderName}
                        {order.runnerName ? ` → ${order.runnerName}` : ''}
                      </View>
                    }
                  />
                ))}
                {!adminOrders.length ? <Empty text="没有符合条件的订单" /> : null}
              </View>
            ) : null}

            {adminTab === 'disputes' ? (
              <View>
                <View className="section-title">待判责 · {openDisputes.length}</View>
                {openDisputes.length ? (
                  openDisputes.map((d) => (
                    <View className="dispute-card" key={d.id}>
                      <View className="between">
                        <View className="row gap-6">
                          <Text className="dispute-card__no">{d.orderNo}</Text>
                          <SeverityTag severity="blocker" />
                        </View>
                        <Text className="tiny muted">{fmtDateTime(d.createdAt)}</Text>
                      </View>
                      <Text className="dispute-card__claim">{d.claim}</Text>
                      <View className="between dispute-card__foot">
                        <Text className="tiny muted">
                          {ABNORMAL_META[d.kind].label} · 由{d.claimedBy === 'sender' ? '发单方' : '跑腿员'}发起
                        </Text>
                        <View
                          className="btn btn--sm btn--primary"
                          onClick={() => {
                            setDisputeSheet(d)
                            setFault('runner')
                            setCreditDelta(12)
                            setCompensation(String(d.kind === 'damaged' ? 45 : 10))
                            setResolution('')
                          }}
                        >
                          处理
                        </View>
                      </View>
                    </View>
                  ))
                ) : (
                  <Empty text="没有待判责的争议" />
                )}

                <View className="section-title disputes-title">已归档 · {resolvedDisputes.length}</View>
                {resolvedDisputes.map((d) => (
                  <View className="dispute-card dispute-card--done" key={d.id}>
                    <View className="between">
                      <Text className="dispute-card__no">{d.orderNo}</Text>
                      <Text className="tiny muted">{fmtDateTime(d.resolvedAt || d.createdAt)}</Text>
                    </View>
                    <Text className="dispute-card__claim">{d.claim}</Text>
                    <View className="dispute-result">
                      <Text className="dispute-result__text">{d.resolution}</Text>
                      <View className="row gap-6" style={{ marginTop: '6px' }}>
                        <View className="mini-tag mini-tag--warn">
                          信用 {d.creditDelta > 0 ? `+${d.creditDelta}` : d.creditDelta}
                        </View>
                        <View className="mini-tag">赔付 {money(d.compensation)}</View>
                      </View>
                    </View>
                  </View>
                ))}
                {!resolvedDisputes.length ? <Empty text="暂无归档记录" /> : null}
              </View>
            ) : null}

            {adminTab === 'accounts' ? (
              <View>
                <View className="section-title">跑腿员信用与账号状态</View>
                {state.runners.map((r) => {
                  const p = creditProfile(r.credit)
                  const tone = {
                    good: '#0e8f6b',
                    ok: '#1b54c8',
                    warn: '#a8680a',
                    bad: '#d22c42'
                  }[p.tone]
                  return (
                    <View className="account-row" key={r.id}>
                      <View className={`avatar avatar--${r.avatarTint}`}>{r.name.slice(0, 1)}</View>
                      <View className="grow">
                        <View className="row gap-6">
                          <Text className="account-row__name">{r.name}</Text>
                          {r.id === state.currentRunnerId ? (
                            <View className="mini-tag">当前账号</View>
                          ) : null}
                          {r.frozen ? (
                            <View className="mini-tag mini-tag--danger">已冻结</View>
                          ) : null}
                        </View>
                        <Text className="tiny muted">
                          {r.college} · {r.done} 单 · 准时率 {Math.round(r.onTimeRate * 100)}%
                        </Text>
                        <View className="account-row__bar">
                          <View
                            className="account-row__fill"
                            style={{ width: `${Math.min(100, r.credit)}%`, backgroundColor: tone }}
                          />
                        </View>
                      </View>
                      <View className="account-row__right">
                        <Text className="account-row__credit" style={{ color: tone }}>
                          {r.credit}
                        </Text>
                        <View
                          className={`btn btn--sm ${r.frozen ? 'btn--ghost' : 'btn--danger'}`}
                          onClick={() => actions.toggleFreeze(r.id)}
                        >
                          {r.frozen ? '解冻' : '冻结'}
                        </View>
                      </View>
                    </View>
                  )
                })}
                <View className="card" style={{ marginTop: '12px' }}>
                  <View className="section-title">平台处置说明</View>
                  <Text className="tiny muted account-note">
                    冻结后该跑腿员无法接单，已接订单不会自动改派，需要平台人工介入；解冻后立即恢复接单能力。
                  </Text>
                </View>
              </View>
            ) : null}
          </View>
        ) : null}

        <View className="bottom-space" />
      </View>

      <ProblemPanel bottom={72} />

      <View className="tabbar">
        {navItems.map((item) => (
          <View
            key={item.key}
            className={`tabbar__item ${activeNavKey === item.key ? 'tabbar__item--active' : ''}`}
            onClick={() => onNav(item)}
          >
            <View className="tabbar__glyph">{item.glyph}</View>
            <Text className="tabbar__label">{item.label}</Text>
          </View>
        ))}
      </View>

      <Sheet
        visible={!!disputeSheet}
        title="处理纠纷"
        subtitle={disputeSheet ? `${disputeSheet.orderNo} · ${disputeSheet.claim}` : ''}
        onClose={() => setDisputeSheet(null)}
        footer={
          <View className="sheet-actions">
            <View className="btn grow" onClick={() => setDisputeSheet(null)}>
              取消
            </View>
            <View className="btn btn--primary grow" onClick={submitDispute}>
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
