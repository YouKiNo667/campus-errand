import { Text, Textarea, View } from '@tarojs/components'
import { useEffect, useState } from 'react'
import type { CancelReasonCode, ErrandOrder, PartyId } from '../services/types'
import { CANCEL_REASON_CODES, CANCEL_REASON_LABEL } from '../services/constants'
import { checkAppealEligibility } from '../services/arbitration'
import type { OpenAppealData } from '../services/arbitration'
import type { RuleResult } from '../services/codes'
import { errandActions, useErrandState, defaultAccount } from '../store/errand'
import { fmtDateTime } from '../utils/format'
import Sheet from './Sheet'
import './AppealSheet.scss'

interface Props {
  visible: boolean
  order: ErrandOrder | null
  role: PartyId
  onClose: () => void
  onSubmitted: (result: RuleResult<OpenAppealData>) => void
}

export default function AppealSheet({ visible, order, role, onClose, onSubmitted }: Props) {
  const state = useErrandState()
  const [reasonCode, setReasonCode] = useState<CancelReasonCode>('plan_changed')
  const [reasonText, setReasonText] = useState('')
  const [photo, setPhoto] = useState(false)

  useEffect(() => {
    if (!visible || !order) return
    setReasonCode(order.ratingHold && order.ratingHold.status === 'HELD' ? 'other' : 'plan_changed')
    setReasonText('')
    setPhoto(false)
  }, [visible, order])

  if (!order) return null

  const eligibility = checkAppealEligibility(state, order.id, role, Date.now(), defaultAccount.id)
  const textOk = reasonText.trim().length >= 15
  const canSubmit = eligibility.ok && textOk && photo
  const ratingAppeal = !!order.ratingHold && order.ratingHold.status === 'HELD' && order.ratingHold.targetRole === role

  const submit = () => {
    if (!canSubmit) return
    const result = errandActions.submitAppeal({
      orderId: order.id,
      role,
      reasonCode,
      reasonText: reasonText.trim(),
      evidence: photo ? [{ kind: 'other', note: '申诉证据照片（演示占位）' }] : [],
      now: Date.now()
    })
    onSubmitted(result)
  }

  return (
    <Sheet
      visible={visible}
      title={ratingAppeal ? '申诉疑似恶意评价' : '发起申诉'}
      subtitle={`${order.no} · ${role === 'poster' ? '发单方' : '跑腿员'}身份`}
      onClose={onClose}
      footer={
        <View className="sheet-actions">
          <View className="btn grow" onClick={onClose}>
            取消
          </View>
          <View
            className={`btn grow ${canSubmit ? 'btn--primary' : 'btn--disabled'}`}
            onClick={submit}
          >
            提交申诉
          </View>
        </View>
      }
    >
      <View className="appeal-sheet">
        <View className="appeal-sheet__window">
          <Text className="appeal-sheet__window-title">
            {eligibility.ok ? '申诉窗口开启中' : '当前不可申诉'}
          </Text>
          <Text className="appeal-sheet__window-text">{eligibility.message}</Text>
          {eligibility.deadlineAt ? (
            <Text className="appeal-sheet__window-sub">
              截止 {fmtDateTime(eligibility.deadlineAt)}
              {eligibility.remainingMinutes !== undefined ? ` · 剩余 ${eligibility.remainingMinutes} 分钟` : ''}
            </Text>
          ) : null}
        </View>

        <Text className="appeal-sheet__label">申诉理由</Text>
        <View className="wrap-row">
          {CANCEL_REASON_CODES.map((code) => (
            <View
              key={code}
              className={`chip chip--mini ${reasonCode === code ? 'chip--active' : ''}`}
              onClick={() => setReasonCode(code)}
            >
              {CANCEL_REASON_LABEL[code]}
            </View>
          ))}
        </View>

        <Text className="appeal-sheet__label">事实说明（至少 15 字）</Text>
        <Textarea
          className="textarea"
          placeholder={
            ratingAppeal
              ? '说明评价与事实不符之处，例如交接时间、地点、物品状态'
              : '写清判责与事实不符之处、你掌握的证据与诉求'
          }
          value={reasonText}
          onInput={(e) => setReasonText(e.detail.value)}
        />
        <View className="between">
          <Text className={`appeal-sheet__check ${textOk ? 'appeal-sheet__check--ok' : ''}`}>
            {textOk ? '文字说明已满足 15 字' : `还需 ${15 - reasonText.trim().length} 字`}
          </Text>
          <Text className="tiny muted">{reasonText.trim().length} 字</Text>
        </View>

        <Text className="appeal-sheet__label">证据照片（1 张即可，演示占位）</Text>
        <View
          className={`appeal-photo ${photo ? 'appeal-photo--on' : ''}`}
          onClick={() => setPhoto((v) => !v)}
        >
          <View className="appeal-photo__box">{photo ? '✓' : '+'}</View>
          <View className="grow">
            <Text className="appeal-photo__title">
              {photo ? '已上传 1 张证据（演示占位）' : '上传证据照片'}
            </Text>
            <Text className="appeal-photo__sub">
              申诉需 1—3 张图片；提交后扣分流水进入「申诉中」，成立后自动冲正
            </Text>
          </View>
        </View>
        {!eligibility.ok ? (
          <Text className="appeal-sheet__warn">入口已不可用：{eligibility.message}</Text>
        ) : null}
      </View>
    </Sheet>
  )
}
