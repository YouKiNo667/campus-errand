import { Input, Text, Textarea, View } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { useMemo, useState } from 'react'
import type { ErrandType, PublishOrderInput } from '../../services/types'
import {
  CREDIT_REQUIREMENT_OPTIONS,
  ERRAND_TYPE_META,
  ERRAND_TYPES,
  BOUNTY_MAX,
  BOUNTY_MIN,
  DEFAULT_CREDIT_REQUIREMENT
} from '../../services/constants'
import { RED_LINES } from '../../constants'
import { computePromisedDeliverAt, isNightTime, validateOrderDraft } from '../../services/validation'
import { getScore } from '../../services/credit'
import { useErrandState, errandActions, defaultPoster } from '../../store/errand'
import { fmtDateTime, money } from '../../utils/format'
import NavBar from '../../components/NavBar'
import PageGate from '../../components/PageGate'
import Toast from '../../components/Toast'
import { showToast, useNow, usePageGate } from '../../components/ui'
import './create.scss'

type DeadlinePreset = '30m' | '45m' | '1h' | 'today18'

const DEADLINES: { key: DeadlinePreset; label: string; hint: string }[] = [
  { key: '30m', label: '30 分钟内', hint: '急单' },
  { key: '45m', label: '45 分钟内', hint: '常用' },
  { key: '1h', label: '1 小时内', hint: '从容' },
  { key: 'today18', label: '今天 18:00 前', hint: '定时' }
]

const PICKUP_QUICK: Record<ErrandType, string[]> = {
  takeout: ['第一食堂外卖柜（B 区）', '第二食堂二层 8 号窗口', '茶百道（南门）'],
  purchase: ['教育超市（北门）', '全家便利店（东门）', '校医院药房'],
  deliver: ['图书馆 1F 服务台', '竹园 3 号楼 · 楼下', '教务处 3 号窗口']
}

const NOTE_QUICK: Record<ErrandType, string[]> = {
  takeout: ['取餐号 26', '少冰三分糖', '两份微辣，不要香菜'],
  purchase: ['中性笔 0.5mm × 2', '退烧贴（成人款）', '创可贴 + 碘伏'],
  deliver: ['文件袋一份，已封口', '宿舍钥匙一把，装信封', '两本教材']
}

const DROPOFF_QUICK = [
  '竹园 3 号楼 · 楼下交接点',
  '梅园 1 号楼 · 楼下自提点',
  '图书馆南门',
  '实验楼 A 区 402'
]

const TYPE_GLYPH: Record<ErrandType, string> = {
  takeout: '取',
  purchase: '买',
  deliver: '送'
}

const MOCK_GEO = {
  pickup: { lat: 31.2304, lng: 121.4737 },
  dropoff: { lat: 31.2348, lng: 121.4802 }
}

export default function Create() {
  const state = useErrandState()
  const now = useNow(60000)
  const gate = usePageGate()
  const [type, setType] = useState<ErrandType>('takeout')
  const [title, setTitle] = useState('')
  const [desc, setDesc] = useState('')
  const [pickupAddress, setPickupAddress] = useState('')
  const [pickupNote, setPickupNote] = useState('')
  const [dropoffAddress, setDropoffAddress] = useState('')
  const [bounty, setBounty] = useState(8)
  const [preset, setPreset] = useState<DeadlinePreset>('45m')
  const [creditRequirement, setCreditRequirement] = useState(DEFAULT_CREDIT_REQUIREMENT)
  const [goods, setGoods] = useState<{ name: string; qty: string }[]>([{ name: '', qty: '1' }])
  const [goodsPrice, setGoodsPrice] = useState('')
  const [mapPicked, setMapPicked] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  const meta = ERRAND_TYPE_META[type]
  const posterScore = getScore(state.credit, defaultPoster.id, 'poster')
  const night = isNightTime(now)

  const draft: PublishOrderInput = {
    type,
    title,
    desc,
    pickup: {
      address: pickupAddress,
      note: pickupNote,
      lat: mapPicked ? MOCK_GEO.pickup.lat : undefined,
      lng: mapPicked ? MOCK_GEO.pickup.lng : undefined
    },
    dropoff: {
      address: dropoffAddress,
      lat: mapPicked ? MOCK_GEO.dropoff.lat : undefined,
      lng: mapPicked ? MOCK_GEO.dropoff.lng : undefined
    },
    bounty,
    deadlinePreset: preset,
    creditRequirement,
    posterId: defaultPoster.id,
    posterName: defaultPoster.name,
    goods:
      type === 'purchase'
        ? goods
            .filter((g) => g.name.trim())
            .map((g) => ({ name: g.name.trim(), qty: Math.max(1, Number(g.qty) || 1) }))
        : undefined,
    estimatedGoodsPrice: type === 'purchase' ? Number(goodsPrice) : undefined
  }

  const validation = useMemo(() => validateOrderDraft(draft, now), [
    type,
    title,
    desc,
    pickupAddress,
    pickupNote,
    dropoffAddress,
    bounty,
    preset,
    creditRequirement,
    goods,
    goodsPrice,
    now
  ])

  const promised = useMemo(() => computePromisedDeliverAt({ deadlinePreset: preset }, now), [preset, now])

  const errorOf = (field: string) => validation.errors.find((e) => e.field === field)?.message || ''
  const visibleError = (field: string) => {
    const message = errorOf(field)
    if (!message) return ''
    if (submitted || message.startsWith('红线') || message.startsWith('22:00')) return message
    return ''
  }
  const inputClass = (field: string) => `input ${submitted && errorOf(field) ? 'input--error' : ''}`

  const changeType = (next: ErrandType) => {
    setType(next)
    setPickupNote('')
    setTitle('')
    setSubmitted(false)
  }

  const pickMap = () => {
    setMapPicked(true)
    if (!dropoffAddress.trim()) setDropoffAddress('图书馆南门 · 楼门口')
    showToast('已保存文字地址 + mock 坐标（P1 占位，不接地图 SDK）', 'success')
  }

  const submit = () => {
    if (submitting) return
    setSubmitted(true)
    const check = validateOrderDraft(draft, Date.now())
    if (!check.ok) {
      showToast(check.errors[0].message, 'danger')
      return
    }
    setSubmitting(true)
    const res = errandActions.publishOrder({ ...draft, flags: check.flags })
    setSubmitting(false)
    if (!res.ok) {
      showToast(res.message, 'danger')
      return
    }
    showToast('需求已发布，等待跑腿员接单', 'success')
    setTimeout(() => {
      Taro.navigateBack()
    }, 500)
  }

  return (
    <View className="page create-page">
      <NavBar
        title="发布需求"
        subtitle="三类需求 · 规则实时校验"
        right={<Text className="create-credit">发单信用 {posterScore}</Text>}
      />

      <PageGate
        phase={gate.phase}
        forced={gate.forced}
        title="发布页"
        onRetry={gate.retry}
        onFinish={gate.finish}
        onClear={gate.clear}
      >
        <View className="create-body">
          <View className="notice-card">
            <Text className="notice-card__title">发布前请确认红线</Text>
            <View className="notice-card__list">
              {RED_LINES.map((item) => (
                <View className="notice-card__item" key={item.title}>
                  <View className="notice-card__dot" />
                  <Text className="notice-card__text">{item.title}</Text>
                </View>
              ))}
            </View>
          </View>

          {night ? (
            <View className="blocked-card">
              当前处于 22:00—07:00 停止接单时段。规则层会拒绝发布，请在白天再试。
            </View>
          ) : null}

          <View className="form-section">
            <View className="section-title">需求类型</View>
            <View className="type-grid">
              {ERRAND_TYPES.map((key) => {
                const item = ERRAND_TYPE_META[key]
                return (
                  <View
                    key={key}
                    className={`type-cell ${type === key ? 'type-cell--active' : ''}`}
                    onClick={() => changeType(key)}
                  >
                    <View className="type-cell__glyph">{TYPE_GLYPH[key]}</View>
                    <Text className="type-cell__label">{item.label}</Text>
                  </View>
                )
              })}
            </View>
            <Text className="type-hint">{meta.hint}</Text>
          </View>

          <View className="form-section">
            <View className="field">
              <Text className="field__label">需求标题</Text>
              <Input
                className={inputClass('title')}
                placeholder={`例如：${meta.label}，写清关键信息`}
                value={title}
                maxlength={24}
                onInput={(e) => setTitle(e.detail.value)}
              />
              <View className="between">
                <Text className="field__error">{visibleError('title')}</Text>
                <Text className="tiny muted">{title.length}/24</Text>
              </View>
            </View>

            <View className="field" style={{ marginTop: '14px' }}>
              <Text className="field__label">取件 / 办事地点</Text>
              <Input
                className={inputClass('pickup')}
                placeholder="例如：第一食堂外卖柜（B 区）"
                value={pickupAddress}
                onInput={(e) => setPickupAddress(e.detail.value)}
              />
              <View className="wrap-row">
                {PICKUP_QUICK[type].map((p) => (
                  <View
                    key={p}
                    className={`chip chip--mini ${pickupAddress === p ? 'chip--active' : ''}`}
                    onClick={() => setPickupAddress(p)}
                  >
                    {p}
                  </View>
                ))}
              </View>
              <Text className="field__error">{visibleError('pickup')}</Text>
            </View>

            <View className="field" style={{ marginTop: '14px' }}>
              <Text className="field__label">{meta.pickupNoteLabel}</Text>
              <Input
                className={inputClass(type === 'deliver' ? 'itemDesc' : 'note')}
                placeholder={
                  type === 'takeout'
                    ? '取餐号 / 口味备注，便于跑腿员核对'
                    : type === 'purchase'
                    ? '店铺名 / 商品规格'
                    : '物品名称、数量、是否封口'
                }
                value={pickupNote}
                onInput={(e) => setPickupNote(e.detail.value)}
              />
              <View className="wrap-row">
                {NOTE_QUICK[type].map((n) => (
                  <View
                    key={n}
                    className={`chip chip--mini ${pickupNote === n ? 'chip--active' : ''}`}
                    onClick={() => setPickupNote(n)}
                  >
                    {n}
                  </View>
                ))}
              </View>
              {type === 'deliver' ? (
                <Text className="inline-tip">请勿代送违禁品，贵重物品需自行保价（平台不承担）。</Text>
              ) : null}
              <Text className="field__error">{visibleError(type === 'deliver' ? 'itemDesc' : 'note')}</Text>
            </View>

            <View className="field" style={{ marginTop: '14px' }}>
              <View className="between">
                <Text className="field__label">送达地址</Text>
                <Text className="map-link" onClick={pickMap}>
                  {mapPicked ? '已选点（演示）' : '地图选点（P1 占位）'}
                </Text>
              </View>
              <Input
                className={inputClass('dropoff')}
                placeholder="楼栋 + 交接点，例如：竹园 3 号楼 · 楼下交接点"
                value={dropoffAddress}
                onInput={(e) => setDropoffAddress(e.detail.value)}
              />
              <View className="wrap-row">
                {DROPOFF_QUICK.map((a) => (
                  <View
                    key={a}
                    className={`chip chip--mini ${dropoffAddress === a ? 'chip--active' : ''}`}
                    onClick={() => setDropoffAddress(a)}
                  >
                    {a}
                  </View>
                ))}
              </View>
              {mapPicked ? (
                <View className="geo-note">
                  <Text className="geo-note__text">
                    已保存坐标 {MOCK_GEO.dropoff.lat}, {MOCK_GEO.dropoff.lng} · 全程约 0.8 km
                  </Text>
                  <Text className="geo-note__sub">P1 演示字段，不接地图 SDK，无实时轨迹</Text>
                </View>
              ) : null}
              <Text className="field__error">{visibleError('dropoff')}</Text>
              <View
                className="try-redline"
                onClick={() => {
                  setType('takeout')
                  setTitle('外卖送到宿舍楼上')
                  setDesc('两份麻辣烫，帮忙送到楼上')
                  setPickupAddress('第一食堂外卖柜（B 区）')
                  setPickupNote('取餐号 26')
                  setDropoffAddress('梅园 7 号楼 · 女生宿舍 412')
                }}
              >
                试试红线：外卖送进女生宿舍会发生什么
              </View>
            </View>

            <View className="field" style={{ marginTop: '14px' }}>
              <Text className="field__label">
                {type === 'purchase' ? '代买商品清单（必填）' : '补充说明'}
              </Text>
              {type === 'purchase' ? (
                <View className="goods-editor">
                  {goods.map((item, index) => (
                    <View className="goods-row" key={index}>
                      <Input
                        className="input goods-row__name"
                        placeholder="商品名称，如：中性笔 0.5mm"
                        value={item.name}
                        onInput={(e) => {
                          const next = [...goods]
                          next[index] = { ...next[index], name: e.detail.value }
                          setGoods(next)
                        }}
                      />
                      <Input
                        className="input goods-row__qty"
                        type="number"
                        placeholder="数量"
                        value={item.qty}
                        onInput={(e) => {
                          const next = [...goods]
                          next[index] = { ...next[index], qty: e.detail.value }
                          setGoods(next)
                        }}
                      />
                      <Text
                        className="goods-row__remove"
                        onClick={() => setGoods(goods.filter((_, i) => i !== index))}
                      >
                        删除
                      </Text>
                    </View>
                  ))}
                  <View
                    className="goods-add"
                    onClick={() => setGoods([...goods, { name: '', qty: '1' }])}
                  >
                    + 添加商品
                  </View>
                  <View className="field">
                    <Text className="field__label">商品预估价（元）</Text>
                    <Input
                      className={inputClass('estimatedGoodsPrice')}
                      type="digit"
                      placeholder="例如：15"
                      value={goodsPrice}
                      onInput={(e) => setGoodsPrice(e.detail.value)}
                    />
                    <Text className="field__error">{visibleError('estimatedGoodsPrice')}</Text>
                  </View>
                  <Text className="field__error">{visibleError('goods')}</Text>
                </View>
              ) : (
                <Textarea
                  className="textarea"
                  placeholder="物品特征、注意事项、验证方式（出现损坏或丢失时用于判责）"
                  value={desc}
                  maxlength={120}
                  onInput={(e) => setDesc(e.detail.value)}
                />
              )}
            </View>
          </View>

          <View className="form-section">
            <View className="section-title">时限</View>
            <View className="wrap-row" style={{ marginTop: '10px' }}>
              {DEADLINES.map((item) => (
                <View
                  key={item.key}
                  className={`chip ${preset === item.key ? 'chip--active' : ''}`}
                  onClick={() => setPreset(item.key)}
                >
                  {item.label}
                </View>
              ))}
            </View>
            <View className="deadline-preview">
              <Text className="tiny muted">承诺送达时间点</Text>
              <Text className="deadline-preview__value">
                {promised.ok ? fmtDateTime(promised.data) : '今天 18:00 已过，请改选其他时限'}
              </Text>
            </View>
            <Text className="field__error">{visibleError('deadline')}</Text>
          </View>

          <View className="form-section">
            <View className="between">
              <View className="section-title">悬赏金额</View>
              <Text className="tiny muted">
                平台区间 {BOUNTY_MIN}—{BOUNTY_MAX} 元
              </Text>
            </View>
            <View className="bounty-box">
              <View className="stepper__ctrl">
                <View
                  className={`stepper__btn ${bounty <= BOUNTY_MIN ? 'stepper__btn--off' : ''}`}
                  onClick={() => setBounty(Math.max(BOUNTY_MIN, bounty - 1))}
                >
                  -
                </View>
                <Text className="bounty-box__value">{money(bounty)}</Text>
                <View
                  className={`stepper__btn ${bounty >= BOUNTY_MAX ? 'stepper__btn--off' : ''}`}
                  onClick={() => setBounty(Math.min(BOUNTY_MAX, bounty + 1))}
                >
                  +
                </View>
              </View>
              <View className="wrap-row" style={{ justifyContent: 'center' }}>
                {[5, 8, 12, 20].map((v) => (
                  <View
                    key={v}
                    className={`chip ${bounty === v ? 'chip--active' : ''}`}
                    onClick={() => setBounty(v)}
                  >
                    ¥{v}
                  </View>
                ))}
              </View>
            </View>
            <Text className="field__error">{visibleError('bounty')}</Text>
          </View>

          <View className="form-section">
            <View className="between">
              <View className="section-title">接单信用要求</View>
              <Text className="tiny muted">默认 {DEFAULT_CREDIT_REQUIREMENT}</Text>
            </View>
            <View className="wrap-row" style={{ marginTop: '10px' }}>
              {CREDIT_REQUIREMENT_OPTIONS.map((item) => (
                <View
                  key={item.value}
                  className={`chip ${creditRequirement === item.value ? 'chip--active' : ''}`}
                  onClick={() => setCreditRequirement(item.value)}
                >
                  {item.label === '不限' ? '不限' : `≥ ${item.label}`}
                </View>
              ))}
            </View>
            <Text className="credit-note">
              跑腿员信用分低于该值将无法接单；发布后仅「待接单」阶段可改，接单后锁定。
            </Text>
            <Text className="credit-note credit-note--sub">
              我的发单方信用 {posterScore}，该门槛只校验跑腿员信用分，与发单方分数无关。
            </Text>
            <Text className="field__error">{visibleError('creditRequirement')}</Text>
          </View>

          {submitted && validation.errors.length ? (
            <View className="error-card">
              <Text className="error-card__title">还有 {validation.errors.length} 项需要修正</Text>
              {validation.errors.map((e, i) => (
                <Text className="error-card__item" key={i}>
                  · {e.message}
                </Text>
              ))}
            </View>
          ) : null}

          {validation.flags.length ? (
            <View className="flag-card">
              <Text className="flag-card__title">风险提示（不阻断发布）</Text>
              {validation.flags.map((f, i) => (
                <Text className="flag-card__item" key={i}>
                  · {f}
                </Text>
              ))}
            </View>
          ) : null}

          <View className="create-tip">
            发单即代表同意《校园代办服务协议》：送达争议由平台按规则 A.2 仲裁，虚假索赔与恶意差评会扣减对应身份信用。
          </View>

          <View className="create-bottom-space" />
        </View>

        <View className="create-bar">
          <View className="grow">
            <Text className="tiny muted">需支付</Text>
            <View className="row gap-6" style={{ alignItems: 'baseline' }}>
              <Text className="create-bar__price">{money(bounty)}</Text>
              <Text className="tiny muted">悬赏托管在平台</Text>
            </View>
          </View>
          <View
            className={`btn btn--primary create-bar__btn ${submitting ? 'btn--disabled' : ''}`}
            onClick={submit}
          >
            {submitting ? '发布中…' : '发布需求'}
          </View>
        </View>
      </PageGate>

      <Toast />
    </View>
  )
}
