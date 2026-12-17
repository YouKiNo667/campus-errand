import { Input, Text, Textarea, View } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { useMemo, useState } from 'react'
import type { OrderType } from '../../types'
import {
  BOUNTY_MAX,
  BOUNTY_MIN,
  ORDER_TYPES,
  QUICK_ADDRESSES,
  QUICK_PICKUPS,
  RED_LINES
} from '../../constants'
import { actions, useStore } from '../../store'
import { nowOf, validateDraft } from '../../utils/rules'
import { durationText, fmtDateTime, money } from '../../utils/format'
import NavBar from '../../components/NavBar'
import Toast from '../../components/Toast'
import './create.scss'

const DEADLINE_PRESETS = [30, 45, 60, 120, 240]

export default function Create() {
  const state = useStore()
  const now = nowOf(state.clockMode)
  const [type, setType] = useState<OrderType>('express')
  const [title, setTitle] = useState('')
  const [desc, setDesc] = useState('')
  const [fromWhere, setFromWhere] = useState('')
  const [address, setAddress] = useState('')
  const [bounty, setBounty] = useState(8)
  const [minutes, setMinutes] = useState(45)
  const [submitted, setSubmitted] = useState(false)

  const meta = ORDER_TYPES.find((t) => t.key === type)!

  const validation = useMemo(
    () => validateDraft({ type, title, desc, fromWhere, address, bounty, minutes }, state.clockMode),
    [type, title, desc, fromWhere, address, bounty, minutes, state.clockMode]
  )

  const showError = (field: string) => {
    if (!submitted) return ''
    const hit = validation.errors.find((e) => e.field === field)
    return hit ? 'input--error' : ''
  }

  const errorOf = (field: string) => {
    const hit = validation.errors.find((e) => e.field === field)
    if (!hit) return ''
    // 红线错误实时提示，其余错误在提交后提示，避免一进页面就满屏红字
    if (!submitted && !hit.message.startsWith('红线')) return ''
    return hit.message
  }

  const submit = () => {
    setSubmitted(true)
    if (validation.errors.length) {
      actions.showToast(validation.errors[0].message, 'danger')
      return
    }
    actions.createOrder({ type, title, desc, fromWhere, address, bounty, minutes, flags: validation.flags })
    setTimeout(() => {
      Taro.navigateBack()
    }, 260)
  }

  const deadline = now + minutes * 60000

  return (
    <View className="page create-page">
      <NavBar title="发布需求" subtitle="地址、时限、悬赏都会被红线校验" right={<Text className="create-balance">余额 ¥128.00</Text>} />

      <View className="create-body">
        <View className="notice-card">
          <Text className="notice-card__title">发布前请确认 4 条红线</Text>
          <View className="notice-card__list">
            {RED_LINES.map((r) => (
              <View className="notice-card__item" key={r.title}>
                <View className="notice-card__dot" />
                <Text className="notice-card__text">{r.title}</Text>
              </View>
            ))}
          </View>
        </View>

        {state.clockMode === 'night' ? (
          <View className="blocked-card">
            当前处于 22:00—07:00 的停止接单时段，无法发布新需求。可点击右上角时间切回实时。
          </View>
        ) : null}

        <View className="form-section">
          <View className="section-title">需求类型</View>
          <View className="type-grid">
            {ORDER_TYPES.map((t) => (
              <View
                key={t.key}
                className={`type-cell ${type === t.key ? 'type-cell--active' : ''}`}
                onClick={() => {
                  setType(t.key)
                  setFromWhere('')
                }}
              >
                <View
                  className="type-cell__glyph"
                  style={{ backgroundImage: `linear-gradient(140deg, ${t.tint}, ${t.tint}c9)` }}
                >
                  {t.glyph}
                </View>
                <Text className="type-cell__label">{t.label}</Text>
              </View>
            ))}
          </View>
        </View>

        <View className="form-section">
          <View className="field">
            <Text className="field__label">需求标题</Text>
            <Input
              className={`input ${showError('title')}`}
              placeholder={`例如：${meta.label}，写清关键信息`}
              value={title}
              maxlength={24}
              onInput={(e) => setTitle(e.detail.value)}
            />
            <View className="between">
              <Text className="field__error">{errorOf('title')}</Text>
              <Text className="tiny muted">{title.length}/24</Text>
            </View>
          </View>

          <View className="field" style={{ marginTop: '14px' }}>
            <Text className="field__label">取件 / 办事地点</Text>
            <Input
              className={`input ${showError('fromWhere')}`}
              placeholder={meta.pickupHint}
              value={fromWhere}
              onInput={(e) => setFromWhere(e.detail.value)}
            />
            <View className="wrap-row">
              {QUICK_PICKUPS.map((p) => (
                <View
                  key={p}
                  className={`chip chip--mini ${fromWhere === p ? 'chip--active' : ''}`}
                  onClick={() => setFromWhere(p)}
                >
                  {p}
                </View>
              ))}
            </View>
            <Text className="field__error">{errorOf('fromWhere')}</Text>
          </View>

          <View className="field" style={{ marginTop: '14px' }}>
            <Text className="field__label">送达地址</Text>
            <Input
              className={`input ${showError('address')}`}
              placeholder="楼栋 + 交接点，例如：竹园 3 号楼 · 楼下交接点"
              value={address}
              onInput={(e) => setAddress(e.detail.value)}
            />
            <View className="wrap-row">
              {QUICK_ADDRESSES.map((a) => (
                <View
                  key={a}
                  className={`chip chip--mini ${address === a ? 'chip--active' : ''}`}
                  onClick={() => setAddress(a)}
                >
                  {a}
                </View>
              ))}
            </View>
            <Text className="field__error">{errorOf('address')}</Text>
            <View
              className="try-redline"
              onClick={() => {
                setType('express')
                setTitle('代取外卖送到宿舍')
                setDesc('两份麻辣烫，帮忙送到楼上')
                setAddress('梅园 7 号楼 · 女生宿舍 412')
              }}
            >
              试试红线：外卖送进女生宿舍会发生什么
            </View>
          </View>

          <View className="field" style={{ marginTop: '14px' }}>
            <Text className="field__label">物品 / 事项说明</Text>
            <Textarea
              className="textarea"
              placeholder="物品特征、注意事项、验证方式（出现损坏或丢失时用于判责）"
              value={desc}
              maxlength={120}
              onInput={(e) => setDesc(e.detail.value)}
            />
          </View>
        </View>

        <View className="form-section">
          <View className="section-title">时限</View>
          <View className="wrap-row" style={{ marginTop: '10px' }}>
            {DEADLINE_PRESETS.map((m) => (
              <View
                key={m}
                className={`chip ${minutes === m ? 'chip--active' : ''}`}
                onClick={() => setMinutes(m)}
              >
                {durationText(m)}
              </View>
            ))}
          </View>
          <View className="stepper">
            <Text className="stepper__label">自定义时限</Text>
            <View className="stepper__ctrl">
              <View
                className={`stepper__btn ${minutes <= 15 ? 'stepper__btn--off' : ''}`}
                onClick={() => setMinutes(Math.max(15, minutes - 5))}
              >
                -
              </View>
              <Text className="stepper__value">{minutes} 分钟</Text>
              <View
                className="stepper__btn"
                onClick={() => setMinutes(Math.min(1440, minutes + 5))}
              >
                +
              </View>
            </View>
          </View>
          <View className="deadline-preview">
            <Text className="tiny muted">预计截止</Text>
            <Text className="deadline-preview__value">{fmtDateTime(deadline)}</Text>
          </View>
          <Text className="field__error">{errorOf('minutes') || errorOf('clock')}</Text>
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
          <View className="bounty-hint">
            同类订单中位悬赏 9 元；低于 4 元的订单 87% 在时限内无人接单。
          </View>
          <Text className="field__error">{errorOf('bounty')}</Text>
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
          发单即代表同意《校园代办服务协议》：送达争议由平台仲裁，恶意差评与虚假索赔会扣减发单信用。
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
        <View className="btn btn--primary create-bar__btn" onClick={submit}>
          发布需求
        </View>
      </View>

      <Toast />
    </View>
  )
}
