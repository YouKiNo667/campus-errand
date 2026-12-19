import { Text, View } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { useEffect, useMemo, useState } from 'react'
import type { ErrandType } from '../../services/types'
import { ERRAND_TYPE_META, ERRAND_TYPES } from '../../services/constants'
import { buildOrderSections, ordersOfPoster, summaryText } from '../../services/selectors'
import { getScore } from '../../services/credit'
import { useErrandState, errandActions, errandHelpers, defaultPoster, defaultRunner } from '../../store/errand'
import type { AcceptCreditCheck } from '../../services/validation'
import { deadlineText, fmtClock, fmtDateTime, money } from '../../utils/format'
import OrderCard from '../../components/OrderCard'
import CreditPanel from '../../components/CreditPanel'
import PageGate from '../../components/PageGate'
import Sheet from '../../components/Sheet'
import Toast from '../../components/Toast'
import { Empty, SectionHeader, Stat } from '../../components/Common'
import {
  loadUiRole,
  roleLabel,
  saveUiRole,
  showToast,
  useAutoCancelExpired,
  useNow,
  usePageGate,
  type UiRole
} from '../../components/ui'
import './index.scss'

type PosterTab = 'orders' | 'mine'
type RunnerTab = 'hall' | 'tasks' | 'mine'

export default function Index() {
  const state = useErrandState()
  const now = useNow()
  const gate = usePageGate()
  // R-12：进页结算 + 有 OPEN 单时每 30 秒复查
  useAutoCancelExpired()
  const [role, setRole] = useState<UiRole>(loadUiRole)
  const [posterTab, setPosterTab] = useState<PosterTab>('orders')
  const [runnerTab, setRunnerTab] = useState<RunnerTab>('hall')
  const [hallType, setHallType] = useState<'all' | ErrandType>('all')
  const [expanded, setExpanded] = useState(false)
  const [shortfall, setShortfall] = useState<AcceptCreditCheck | null>(null)

  useEffect(() => {
    // 旧版 p1/r1 演示缓存自动迁移为双身份账号数据
    if (!state.credit.users[defaultRunner.id]) {
      errandActions.resetDemo()
      showToast('已切换到双身份演示数据（u1 林同学）', 'normal')
      return
    }
    const res = errandActions.autoConfirm(Date.now())
    if (res.ok && res.data.confirmed.length) {
      showToast(`已自动确认 ${res.data.confirmed.length} 单（送达满 24 小时）`, 'success')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const posterScore = getScore(state.credit, defaultPoster.id, 'poster')
  const runnerScore = getScore(state.credit, defaultRunner.id, 'runner')

  const posterSections = useMemo(
    () =>
      buildOrderSections(gate.forced === 'empty' ? [] : ordersOfPoster(state.orders, defaultPoster.id), {
        view: 'poster',
        now,
        expanded
      }),
    [state.orders, now, expanded, gate.forced]
  )

  const runnerSections = useMemo(
    () =>
      buildOrderSections(
        gate.forced === 'empty' ? [] : errandHelpers.runnerTasks(state, defaultRunner.id),
        {
          view: 'runner',
          now,
          expanded
        }
      ),
    [state, now, expanded, gate.forced]
  )

  const hall = useMemo(() => {
    if (gate.forced === 'empty') return []
    const list = errandHelpers.hall(state, defaultRunner.id, now)
    const filtered = hallType === 'all' ? list : list.filter((item) => item.order.type === hallType)
    return [...filtered].sort((a, b) => a.order.promisedDeliverAt - b.order.promisedDeliverAt)
  }, [state, now, hallType, gate.forced])

  // 与 hall() 同源，用于「筛选后 / 全部」计数对照
  const hallTotal = useMemo(
    () => (gate.forced === 'empty' ? 0 : errandHelpers.hallCount(state, defaultRunner.id, now)),
    [state, now, gate.forced]
  )

  const switchRole = (next: UiRole) => {
    setRole(next)
    saveUiRole(next)
  }

  const go = (url: string) => Taro.navigateTo({ url })
  const openOrder = (id: string) => go(`/pages/order/index?id=${id}`)

  const accept = (orderId: string, revision: number) => {
    const res = errandActions.acceptOrder({
      orderId,
      runnerId: defaultRunner.id,
      expectedRevision: revision,
      idempotencyKey: `ui:${orderId}:${defaultRunner.id}`
    })
    if (res.ok) {
      showToast(
        res.code === 'IDEMPOTENT_REPLAY'
          ? '该单已接，重复提交已按首次结果返回'
          : '接单成功，请尽快取件',
        'success'
      )
      setRunnerTab('tasks')
      return
    }
    showToast(res.message, 'danger')
  }

  const navItems =
    role === 'poster'
      ? [
          { key: 'orders', label: '订单', glyph: '单' },
          { key: 'create', label: '发布', glyph: '发' },
          { key: 'mine', label: '我的', glyph: '我' }
        ]
      : [
          { key: 'hall', label: '大厅', glyph: '厅' },
          { key: 'tasks', label: '任务', glyph: '务' },
          { key: 'mine', label: '我的', glyph: '我' }
        ]

  const activeKey = role === 'poster' ? posterTab : runnerTab
  const onNav = (key: string) => {
    if (key === 'create') {
      go('/pages/create/index')
      return
    }
    if (role === 'poster') setPosterTab(key as PosterTab)
    else setRunnerTab(key as RunnerTab)
  }

  const deliverHint = (orderStage: string) =>
    orderStage === 'CONFIRMING'
      ? '待发单方确认收货'
      : orderStage === 'DELIVERING'
      ? '待送达'
      : orderStage === 'PICKED'
      ? '待开始配送'
      : orderStage === 'ACCEPTED'
      ? '待取件'
      : orderStage === 'OPEN'
      ? '待接单'
      : orderStage === 'DISPUTED'
      ? '争议处理中'
      : '已结束'

  return (
    <View className="page index-page">
      <View className="hero">
        <View className="statusbar">
          <Text className="statusbar__time">{fmtClock(now)}</Text>
          <Text className="statusbar__net">校园网 · 演示版</Text>
        </View>

        <View className="hero__brand">
          <View className="hero__logo">信</View>
          <View className="grow">
            <Text className="hero__name">校园可信代办</Text>
            <Text className="hero__slogan">卖点不是快，是信用与责任</Text>
          </View>
          <View className="hero__lab" onClick={() => go('/pages/lab/index')}>
            场景实验室
          </View>
        </View>

        <View className="roles">
          {(['poster', 'runner'] as UiRole[]).map((key) => (
            <View
              key={key}
              className={`roles__item ${role === key ? 'roles__item--active' : ''}`}
              onClick={() => switchRole(key)}
            >
              <Text className="roles__label">{roleLabel(key)}</Text>
              <Text className="roles__score">
                信用 {key === 'poster' ? posterScore : runnerScore}
              </Text>
            </View>
          ))}
        </View>
      </View>

      <View className="index-body">
        {gate.forced !== 'normal' ? (
          <View className="demo-banner">
            <Text className="demo-banner__text">演示态：{gate.forced}</Text>
            <Text className="demo-banner__action" onClick={gate.clear}>
              恢复正常
            </Text>
          </View>
        ) : null}

        <PageGate
          phase={gate.phase}
          forced={gate.forced}
          title="工作台"
          onRetry={gate.retry}
          onFinish={gate.finish}
          onClear={gate.clear}
        >
          {role === 'poster' && posterTab === 'orders' ? (
            <View>
              <View className="summary-bar">
                <Text className="summary-bar__text">{summaryText(posterSections.counts, 'poster')}</Text>
                <Text className="summary-bar__tag">发单方 · {defaultPoster.name}</Text>
              </View>

              <View className="stat-row">
                <Stat value={posterSections.counts.active} label="进行中" />
                <Stat value={posterSections.counts.done} label="已完成" tone="ok" />
                <Stat value={posterSections.counts.cancelled} label="已取消" />
                <Stat
                  value={posterSections.counts.overdue}
                  label="已超时"
                  tone={posterSections.counts.overdue ? 'danger' : 'default'}
                />
              </View>

              <View className="publish-card" onClick={() => go('/pages/create/index')}>
                <View className="publish-card__icon">发</View>
                <View className="grow">
                  <Text className="publish-card__title">发布一个代办需求</Text>
                  <Text className="publish-card__sub">
                    三类需求 · 悬赏 3—100 元 · 可设接单信用门槛
                  </Text>
                </View>
                <View className="publish-card__arrow" />
              </View>

              <SectionHeader title="进行中" count={posterSections.counts.active} />
              {posterSections.active.length ? (
                posterSections.active.map((order) => (
                  <OrderCard
                    key={order.id}
                    order={order}
                    now={now}
                    role="poster"
                    onClick={() => openOrder(order.id)}
                    action={
                      <View className="card-hint">
                        {order.stage === 'CONFIRMING' ? '待你确认收货' : deliverHint(order.stage)}
                      </View>
                    }
                  />
                ))
              ) : (
                <Empty text="暂无进行中的订单" hint="发布需求后，接单进度会实时出现在这里" />
              )}

              <SectionHeader
                title="已完成"
                count={posterSections.counts.completed}
                extra={
                  posterSections.completedCollapsed ? (
                    <Text className="section-link" onClick={() => setExpanded(true)}>
                      展开全部
                    </Text>
                  ) : null
                }
              />
              {posterSections.completed.length ? (
                <View>
                  {posterSections.visibleCompleted.map((order) => (
                    <OrderCard
                      key={order.id}
                      order={order}
                      now={now}
                      role="poster"
                      onClick={() => openOrder(order.id)}
                      extra={
                        order.stage === 'DONE' && !order.ratingByPoster ? (
                          <View className="mini-tag mini-tag--warn">待评价</View>
                        ) : null
                      }
                    />
                  ))}
                  {posterSections.completedCollapsed ? (
                    <View className="expand-bar" onClick={() => setExpanded(true)}>
                      展开剩余 {posterSections.completed.length - posterSections.visibleCompleted.length} 单
                    </View>
                  ) : null}
                  {expanded && posterSections.completed.length > 3 ? (
                    <View className="expand-bar" onClick={() => setExpanded(false)}>
                      收起已完成
                    </View>
                  ) : null}
                </View>
              ) : (
                <Empty text="暂无已完成订单" hint="已取消订单也会归档在这里" />
              )}
            </View>
          ) : null}

          {role === 'poster' && posterTab === 'mine' ? (
            <View>
              <View className="mine-head">
                <View className="avatar">{defaultPoster.name.slice(0, 1)}</View>
                <View className="grow">
                  <Text className="mine-head__name">{defaultPoster.name}</Text>
                  <Text className="mine-head__sub">当前身份：发单方 · 只展示本身份信用分与流水</Text>
                </View>
              </View>
              <CreditPanel
                state={state}
                userId={defaultPoster.id}
                role="poster"
                name={defaultPoster.name}
              />
            </View>
          ) : null}

          {role === 'runner' && runnerTab === 'hall' ? (
            <View>
              <View className="summary-bar">
                <Text className="summary-bar__text">
                  {hall.length} 条待接单
                  {hallType === 'all' ? '' : `（全部 ${hallTotal} 条）`} · 跑腿信用 {runnerScore}
                </Text>
                <Text className="summary-bar__tag">按最晚送达时间排序</Text>
              </View>

              <View className="filter-row">
                <View
                  className={`chip ${hallType === 'all' ? 'chip--active' : ''}`}
                  onClick={() => setHallType('all')}
                >
                  全部类型
                </View>
                {ERRAND_TYPES.map((type) => (
                  <View
                    key={type}
                    className={`chip ${hallType === type ? 'chip--active' : ''}`}
                    onClick={() => setHallType(type)}
                  >
                    {ERRAND_TYPE_META[type].short}
                  </View>
                ))}
              </View>

              {hall.length ? (
                hall.map((item) => (
                  <OrderCard
                    key={item.order.id}
                    order={item.order}
                    now={now}
                    role="runner"
                    highlight={!item.canAccept}
                    onClick={() => openOrder(item.order.id)}
                    action={
                      item.creditBlocked ? (
                        <View
                          className="btn btn--sm btn--danger"
                          onClick={(e) => {
                            e.stopPropagation()
                            setShortfall(item.creditDetail)
                          }}
                        >
                          信用不足
                        </View>
                      ) : item.canAccept ? (
                        <View
                          className="btn btn--sm btn--primary"
                          onClick={(e) => {
                            e.stopPropagation()
                            accept(item.order.id, item.order.revision)
                          }}
                        >
                          立即接单
                        </View>
                      ) : (
                        <View className="btn btn--sm btn--disabled">暂不可接</View>
                      )
                    }
                  />
                ))
              ) : (
                <Empty text="大厅暂时没有可接订单" hint="换个类型筛选，或回到订单页发一单" />
              )}
            </View>
          ) : null}

          {role === 'runner' && runnerTab === 'tasks' ? (
            <View>
              <View className="summary-bar">
                <Text className="summary-bar__text">{summaryText(runnerSections.counts, 'runner')}</Text>
                <Text className="summary-bar__tag">跑腿员 · {defaultRunner.name}</Text>
              </View>

              <View className="stat-row">
                <Stat value={runnerSections.counts.active} label="进行中" />
                <Stat value={runnerSections.counts.done} label="已完成" tone="ok" />
                <Stat value={money(runnerSections.counts.income)} label="已完成收入" />
                <Stat
                  value={runnerSections.counts.overdue}
                  label="超时单"
                  tone={runnerSections.counts.overdue ? 'danger' : 'default'}
                />
              </View>

              {runnerSections.counts.overdue ? (
                <View className="inline-alert inline-alert--danger">
                  有 {runnerSections.counts.overdue} 单已超过承诺送达时间，已置顶并高亮；超时可能被判责扣分。
                </View>
              ) : null}

              <SectionHeader title="进行中" count={runnerSections.counts.active} />
              {runnerSections.active.length ? (
                runnerSections.active.map((order) => (
                  <OrderCard
                    key={order.id}
                    order={order}
                    now={now}
                    role="runner"
                    onClick={() => openOrder(order.id)}
                    action={
                      order.stage === 'CONFIRMING' ? (
                        <View className="card-hint card-hint--warn">待发单方确认收货</View>
                      ) : (
                        <View className="card-hint">{deliverHint(order.stage)}</View>
                      )
                    }
                  />
                ))
              ) : (
                <Empty text="还没有进行中的任务" hint="去接单大厅抢一单试试" />
              )}

              <SectionHeader title="已完成" count={runnerSections.counts.completed} />
              {runnerSections.completed.length ? (
                runnerSections.visibleCompleted.map((order) => (
                  <OrderCard
                    key={order.id}
                    order={order}
                    now={now}
                    role="runner"
                    onClick={() => openOrder(order.id)}
                    extra={
                      order.stage === 'DONE' && !order.ratingByRunner ? (
                        <View className="mini-tag mini-tag--warn">待评价发单方</View>
                      ) : null
                    }
                  />
                ))
              ) : (
                <Empty text="暂无已完成任务" hint="完成或被取消的订单会归档在这里" />
              )}
              {runnerSections.completedCollapsed ? (
                <View className="expand-bar" onClick={() => setExpanded(true)}>
                  展开全部已完成
                </View>
              ) : null}
            </View>
          ) : null}

          {role === 'runner' && runnerTab === 'mine' ? (
            <View>
              <View className="mine-head">
                <View className="avatar avatar--1">{defaultRunner.name.slice(0, 1)}</View>
                <View className="grow">
                  <Text className="mine-head__name">{defaultRunner.name}</Text>
                  <Text className="mine-head__sub">当前身份：跑腿员 · 只展示本身份信用分与流水</Text>
                </View>
              </View>
              <CreditPanel
                state={state}
                userId={defaultRunner.id}
                role="runner"
                name={defaultRunner.name}
              />
            </View>
          ) : null}
        </PageGate>

        <View className="bottom-space" />
      </View>

      <View className="tabbar">
        {navItems.map((item) => (
          <View
            key={item.key}
            className={`tabbar__item ${activeKey === item.key ? 'tabbar__item--active' : ''}`}
            onClick={() => onNav(item.key)}
          >
            <View className="tabbar__glyph">{item.glyph}</View>
            <Text className="tabbar__label">{item.label}</Text>
          </View>
        ))}
      </View>

      <Sheet
        visible={!!shortfall}
        title="信用分不足"
        subtitle={shortfall ? `要求 ≥${shortfall.requirement}，当前 ${shortfall.current}，差 ${shortfall.shortfall} 分` : ''}
        onClose={() => setShortfall(null)}
        footer={
          <View className="sheet-actions">
            <View className="btn grow" onClick={() => setShortfall(null)}>
              知道了
            </View>
            <View
              className="btn btn--primary grow"
              onClick={() => {
                setShortfall(null)
                setRole('runner')
                saveUiRole('runner')
                setRunnerTab('mine')
              }}
            >
              查看信用记录
            </View>
          </View>
        }
      >
        {shortfall ? (
          <View className="shortfall">
            <View className="shortfall__row">
              <Text className="shortfall__key">订单要求</Text>
              <Text className="shortfall__value">跑腿员信用 ≥ {shortfall.requirement}</Text>
            </View>
            <View className="shortfall__row">
              <Text className="shortfall__key">我的跑腿信用</Text>
              <Text className="shortfall__value">{shortfall.current}</Text>
            </View>
            <View className="shortfall__row">
              <Text className="shortfall__key">差额</Text>
              <Text className="shortfall__value shortfall__value--danger">{shortfall.shortfall} 分</Text>
            </View>
            <View className="shortfall__msg">{shortfall.message}</View>
            <View className="shortfall__hint">{shortfall.hint}</View>
            <Text className="shortfall__foot">
              接单门槛只校验跑腿员信用分，与发单方信用分无关；同一单不能自接自单。
            </Text>
          </View>
        ) : null}
      </Sheet>

      <Toast />
    </View>
  )
}
