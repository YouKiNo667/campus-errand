import { Text, View } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { useState } from 'react'
import { STAGE_LABEL, STAGE_META } from '../../services/constants'
import { openOrders } from '../../services/selectors'
import { useErrandState, errandActions, defaultRunner } from '../../store/errand'
import NavBar from '../../components/NavBar'
import PageGate from '../../components/PageGate'
import Toast from '../../components/Toast'
import { StatusPill, TypeBadge } from '../../components/Common'
import {
  getDemoState,
  setDemoState,
  showToast,
  usePageGate,
  type DemoState
} from '../../components/ui'
import { fmtDateTime } from '../../utils/format'
import './lab.scss'

const DEMO_OPTIONS: { key: DemoState; label: string; hint: string }[] = [
  { key: 'normal', label: '正常', hint: '真实演示数据' },
  { key: 'empty', label: '空', hint: '分区/列表 0 条' },
  { key: 'loading', label: '加载', hint: '骨架屏，可手动结束' },
  { key: 'error', label: '错误', hint: '读取失败占位' },
  { key: 'timeout', label: '超时', hint: '8 秒超时占位' }
]

export default function Lab() {
  const state = useErrandState()
  const gate = usePageGate()
  const [busy, setBusy] = useState('')
  const [demo, setDemo] = useState<DemoState>(getDemoState)
  const [concurrency, setConcurrency] = useState<string[]>([])
  const [autoText, setAutoText] = useState('')

  const pending = openOrders(state.orders)
  const confirming = state.orders.filter((o) => o.stage === 'CONFIRMING')
  const done = state.orders.filter((o) => o.stage === 'DONE')
  const cancelled = state.orders.filter((o) => o.stage === 'CANCELLED')

  const withBusy = (label: string, fn: () => void) => {
    setBusy(label)
    setTimeout(() => {
      fn()
      setBusy('')
    }, 320)
  }

  const reset = () => {
    Taro.showModal({
      title: '重置演示数据',
      content: '会恢复 12 单演示订单与信用流水，清空当前操作。确定继续？',
      confirmText: '重置',
      success: (res) => {
        if (res.confirm) {
          errandActions.resetDemo()
          setDemoState('normal')
          setDemo('normal')
          setConcurrency([])
          setAutoText('')
          showToast('已恢复演示数据', 'success')
        }
      }
    })
  }

  const runConcurrency = () => {
    if (!pending.length) {
      setConcurrency(['暂无可接订单，请先重置演示数据'])
      return
    }
    const order = pending[0]
    const revision = order.revision
    const first = errandActions.acceptOrder({
      orderId: order.id,
      runnerId: 'u2',
      expectedRevision: revision,
      idempotencyKey: `lab:${order.id}:u2`
    })
    const second = errandActions.acceptOrder({
      orderId: order.id,
      runnerId: 'u3',
      idempotencyKey: `lab:${order.id}:u3`
    })
    setConcurrency([
      `① 高同学 抢单：${first.ok ? '成功' : `失败（${first.code}）`} · ${first.message}`,
      `② 陈可 抢同一单：${second.ok ? '成功' : `失败（${second.code}）`} · ${second.message}`
    ])
  }

  const runRepeat = () => {
    const created = errandActions.publishOrder({
      type: 'deliver',
      title: '重复接单演示单',
      desc: '场景实验室生成，用于演示幂等接单',
      pickup: { address: '图书馆 1F 服务台', note: '演示件' },
      dropoff: { address: '竹园 3 号楼 · 楼下交接点' },
      bounty: 5,
      deadlineMinutes: 60,
      creditRequirement: 0,
      posterId: 'u4',
      posterName: '赵子昂'
    })
    const order = created.ok ? created.data.order : pending[0]
    if (!order) {
      setConcurrency(['暂无可接订单，请先重置演示数据'])
      return
    }
    const key = `lab_repeat:${order.id}:${defaultRunner.id}`
    const first = errandActions.acceptOrder({
      orderId: order.id,
      runnerId: defaultRunner.id,
      expectedRevision: order.revision,
      idempotencyKey: key
    })
    const second = errandActions.acceptOrder({
      orderId: order.id,
      runnerId: defaultRunner.id,
      idempotencyKey: key
    })
    setConcurrency([
      `① 首次接单：${first.ok ? '成功' : `失败（${first.code}）`} · ${first.message}`,
      `② 重复提交（同幂等键）：${second.ok ? '幂等返回' : `失败（${second.code}）`} · ${second.message}`
    ])
  }

  const runHeldRating = () => {
    const now = Date.now()
    const created = errandActions.publishOrder(
      {
        type: 'deliver',
        title: '疑似差评申诉演示单',
        desc: '用于演示评价挂起与申诉',
        pickup: { address: '图书馆 1F 服务台', note: '演示文件' },
        dropoff: { address: '竹园 3 号楼 · 楼下交接点' },
        bounty: 5,
        deadlineMinutes: 90,
        creditRequirement: 0,
        posterId: 'u2',
        posterName: '高同学'
      },
      now
    )
    if (!created.ok) {
      showToast(created.message, 'danger')
      return
    }
    const orderId = created.data.order.id
    errandActions.acceptOrder({ orderId, runnerId: defaultRunner.id, now: now + 1000 })
    errandActions.pickOrder(orderId, defaultRunner.id, now + 2000)
    errandActions.startDelivery(orderId, defaultRunner.id, now + 3000)
    errandActions.markDelivered(orderId, { note: '送达照片（演示占位）' }, defaultRunner.id, now + 4000)
    errandActions.confirmOrder(orderId, 'u2', now + 5000)
    const rated = errandActions.rateOrder({
      orderId,
      by: 'poster',
      stars: 1,
      tags: [],
      comment: '差',
      now: now + 6000
    })
    setAutoText(
      rated.ok && rated.data.ratingHeld
        ? `已生成待申诉疑似差评：${created.data.order.no}（跑腿员视角在我-信用记录可申诉）`
        : rated.ok
        ? '评价未触发挂起，请重试'
        : rated.message
    )
    showToast(rated.ok && rated.data.ratingHeld ? '疑似差评已挂起，等待被评方申诉' : '生成失败', rated.ok ? 'success' : 'danger')
  }

  const runAutoConfirm = () => {
    const future = Date.now() + 24 * 3600000 + 60000
    const res = errandActions.autoConfirm(future)
    if (res.ok) {
      setAutoText(
        res.data.confirmed.length
          ? `已按送达满 24 小时自动确认 ${res.data.confirmed.length} 单：${res.data.confirmed.join('、')}`
          : res.message
      )
      showToast(res.data.confirmed.length ? `自动确认 ${res.data.confirmed.length} 单` : res.message, 'success')
    } else {
      setAutoText(res.message)
      showToast(res.message, 'danger')
    }
  }

  const runAutoCancel = () => {
    const res = errandActions.autoCancelExpiredOrders(Date.now())
    if (res.ok) {
      const count = res.data.cancelled.length
      setAutoText(
        count
          ? `R-12 已自动取消 ${count} 单：${res.data.cancelled.join('、')}；悬赏已原路退回，双方 0 扣分`
          : res.message
      )
      showToast(count ? `自动取消 ${count} 单` : res.message, count ? 'success' : 'normal')
    } else {
      setAutoText(res.message)
      showToast(res.message, 'danger')
    }
  }

  const pickDemo = (key: DemoState) => {
    setDemoState(key)
    setDemo(key)
    showToast(`五态已设为「${DEMO_OPTIONS.find((d) => d.key === key)?.label}」，进入其他页面生效`, 'success')
  }

  return (
    <View className="page lab-page">
      <NavBar
        title="场景实验室"
        subtitle="演示工具 · 五态自检"
        right={<Text className="lab-count">{state.orders.length} 单</Text>}
      />

      <PageGate
        phase={gate.phase}
        forced={gate.forced}
        title="场景实验室"
        onRetry={gate.retry}
        onFinish={gate.finish}
        onClear={gate.clear}
      >
        <View className="lab-body">
          <View className="lab-intro">
            <Text className="lab-intro__title">怎么用</Text>
            <Text className="lab-intro__text">
              所有按钮都直接调用 src/services 的领域函数并写入独立演示数据层。可以先重置数据，再演示自动确认、
              并发抢单、重复接单与五态自检；每个操作都会把结果原文打印在下方。
            </Text>
          </View>

          <View className="lab-stats">
            <View className="lab-stat">
              <Text className="lab-stat__num">{state.orders.length}</Text>
              <Text className="lab-stat__label">全部订单</Text>
            </View>
            <View className="lab-stat">
              <Text className="lab-stat__num">{pending.length}</Text>
              <Text className="lab-stat__label">待接单</Text>
            </View>
            <View className="lab-stat">
              <Text className="lab-stat__num">{confirming.length}</Text>
              <Text className="lab-stat__label">待确认</Text>
            </View>
            <View className="lab-stat">
              <Text className="lab-stat__num lab-stat__num--ok">{done.length}</Text>
              <Text className="lab-stat__label">已完成</Text>
            </View>
            <View className="lab-stat">
              <Text className="lab-stat__num">{cancelled.length}</Text>
              <Text className="lab-stat__label">已取消</Text>
            </View>
            <View className="lab-stat">
              <Text className="lab-stat__num">{state.credit.ledger.length}</Text>
              <Text className="lab-stat__label">信用流水</Text>
            </View>
          </View>

          <View className="lab-card">
            <Text className="lab-card__title">演示数据</Text>
            <Text className="lab-card__desc">
              重置会恢复订单与信用流水；清空订单会保留账号信用，便于从零演示发单到完成。
            </Text>
            <View className="lab-actions">
              <View className="btn btn--sm btn--ghost" onClick={reset}>
                重置演示数据
              </View>
              <View
                className={`btn btn--sm ${busy === 'clear' ? 'btn--disabled' : ''}`}
                onClick={() =>
                  withBusy('clear', () => {
                    errandActions.clearOrders()
                    showToast('已清空订单，保留信用分', 'success')
                  })
                }
              >
                {busy === 'clear' ? '清空中…' : '清空订单'}
              </View>
            </View>
          </View>

          <View className="lab-card">
            <Text className="lab-card__title">24 小时自动确认</Text>
            <Text className="lab-card__desc">
              把系统时间模拟到「送达 + 24 小时 + 1 分钟」，批量处理待确认订单：只有自动确认后才算完成、结算悬赏。
            </Text>
            <View className="lab-actions">
              <View className="btn btn--sm btn--primary" onClick={runAutoConfirm}>
                模拟 24 小时后自动确认
              </View>
            </View>
            {autoText ? <View className="lab-output">{autoText}</View> : null}
          </View>

          <View className="lab-card">
            <Text className="lab-card__title">无人接单自动取消（R-12）</Text>
            <Text className="lab-card__desc">
              对已过承诺送达时间仍停留在 OPEN 的订单调用 autoCancelExpiredOrders：置为已取消、托管悬赏原路退回、
              双方 0 扣分仅留审计；过期单同时从大厅移除。工作台与订单页进页会自动执行同一逻辑。
            </Text>
            <View className="lab-actions">
              <View className="btn btn--sm btn--primary" onClick={runAutoCancel}>
                触发无人接单自动取消
              </View>
            </View>
            {autoText && (autoText.includes('R-12') || autoText.includes('没有超时')) ? (
              <View className="lab-output">{autoText}</View>
            ) : null}
          </View>

          <View className="lab-card">
            <Text className="lab-card__title">疑似恶意评价演示</Text>
            <Text className="lab-card__desc">
              自动走完一单并提交 1 星无标签短评，触发「评价挂起」；被评方（跑腿员）可在订单详情或
              我的-信用记录对这笔流水申诉。
            </Text>
            <View className="lab-actions">
              <View className="btn btn--sm btn--ghost" onClick={runHeldRating}>
                生成待申诉疑似差评
              </View>
            </View>
            {autoText && autoText.includes('疑似差评') ? <View className="lab-output">{autoText}</View> : null}
          </View>

          <View className="lab-card">
            <Text className="lab-card__title">并发接单 / 重复接单</Text>
            <Text className="lab-card__desc">
              并发：同一版本号下两人抢同一单，只有第一人成功，第二人返回 ORDER_TAKEN；重复：同一幂等键重复提交返回首次结果。
            </Text>
            <View className="lab-actions">
              <View className="btn btn--sm btn--ghost" onClick={runConcurrency}>
                并发抢单演示
              </View>
              <View className="btn btn--sm" onClick={runRepeat}>
                重复接单演示
              </View>
            </View>
            {concurrency.length ? (
              <View className="lab-output">
                {concurrency.map((line, i) => (
                  <Text className="lab-output__line" key={i}>
                    {line}
                  </Text>
                ))}
              </View>
            ) : null}
          </View>

          <View className="lab-card">
            <Text className="lab-card__title">五态自检</Text>
            <Text className="lab-card__desc">
              设置后进入工作台 / 发布页 / 订单详情，即可看到对应状态；加载态可点「结束加载」手动放行。
            </Text>
            <View className="demo-grid">
              {DEMO_OPTIONS.map((opt) => (
                <View
                  key={opt.key}
                  className={`demo-option ${demo === opt.key ? 'demo-option--active' : ''}`}
                  onClick={() => pickDemo(opt.key)}
                >
                  <Text className="demo-option__label">{opt.label}</Text>
                  <Text className="demo-option__hint">{opt.hint}</Text>
                </View>
              ))}
            </View>
            <View className="lab-actions">
              <View
                className="btn btn--sm btn--primary"
                onClick={() => Taro.reLaunch({ url: '/pages/index/index' })}
              >
                去工作台查看
              </View>
              <View
                className="btn btn--sm"
                onClick={() => {
                  setDemoState('normal')
                  setDemo('normal')
                  showToast('已恢复正常态', 'success')
                }}
              >
                恢复正常
              </View>
            </View>
          </View>

          <View className="lab-card">
            <Text className="lab-card__title">订单快捷入口</Text>
            <Text className="lab-card__desc">直接进入任意阶段订单，演示取消判责、确认收货与评价。</Text>
            {state.orders.length ? (
              <View className="lab-orders">
                {state.orders.slice(0, 14).map((order) => (
                  <View
                    className="lab-order"
                    key={order.id}
                    onClick={() => Taro.navigateTo({ url: `/pages/order/index?id=${order.id}` })}
                  >
                    <TypeBadge order={order} size="sm" />
                    <View className="grow">
                      <View className="row gap-6">
                        <Text className="lab-order__no">{order.no}</Text>
                        <Text className="lab-order__stage">{STAGE_LABEL[order.stage]}</Text>
                      </View>
                      <Text className="lab-order__title">{order.title}</Text>
                      <Text className="lab-order__meta">
                        {order.posterName}
                        {order.runnerName ? ` → ${order.runnerName}` : ''} · 承诺{' '}
                        {fmtDateTime(order.promisedDeliverAt)}
                      </Text>
                    </View>
                    <StatusPill order={order} />
                  </View>
                ))}
              </View>
            ) : (
              <View className="lab-empty">
                <Text className="lab-empty__text">暂无订单（空态）</Text>
                <Text className="lab-empty__hint">点「重置演示数据」恢复 12 单演示数据。</Text>
              </View>
            )}
          </View>

          <View className="lab-tip">
            数据保存在本地 storage（key: campus_errand_rules_v3），换浏览器或清缓存会恢复演示数据；
            旧 store 与根目录静态原型不受影响。
          </View>
          <View className="lab-tip">
            状态口径：{STAGE_META.CONFIRMING.label} 不等于完成，只有发单方确认或满 24 小时自动确认才进入
            {STAGE_META.DONE.label}。
          </View>
        </View>
      </PageGate>

      <Toast />
    </View>
  )
}
