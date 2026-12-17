import { Text, Textarea, View } from '@tarojs/components'
import { useEffect, useState } from 'react'
import type { CancelReasonCode, ErrandOrder, OrderEvidence, PartyId } from '../services/types'
import {
  CANCEL_REASON_CODES,
  CANCEL_REASON_LABEL,
  CANCELLATION_EVIDENCE,
  STAGE_META
} from '../services/constants'
import {
  cancelPermission,
  checkCancelEvidence,
  isReasonAllowed
} from '../services/cancellation'
import { errandActions } from '../store/errand'
import type { CancelOrderData } from '../services/orders'
import type { RuleResult } from '../services/codes'
import Sheet from './Sheet'
import './CancelSheet.scss'

interface Props {
  visible: boolean
  order: ErrandOrder
  role: PartyId
  onClose: () => void
  onSubmitted: (result: RuleResult<CancelOrderData>) => void
}

export default function CancelSheet({ visible, order, role, onClose, onSubmitted }: Props) {
  const [reasonCode, setReasonCode] = useState<CancelReasonCode>('plan_changed')
  const [reasonText, setReasonText] = useState('')
  const [photo, setPhoto] = useState(false)

  useEffect(() => {
    if (!visible) return
    setReasonCode(order.stage === 'OPEN' && role === 'poster' ? 'no_runner' : 'plan_changed')
    setReasonText('')
    setPhoto(false)
  }, [visible, order.id, order.stage, role])

  const perm = cancelPermission(order.stage, role)
  const requirement = CANCELLATION_EVIDENCE[order.stage]
  const reasons = CANCEL_REASON_CODES.filter((code) => isReasonAllowed(order.stage, role, code).ok)
  const evidence: OrderEvidence[] = photo
    ? [
        {
          id: 'ev_cancel_ui',
          kind: 'handover',
          note: '现场照片（演示占位）',
          placeholder: true,
          at: Date.now(),
          by: role
        }
      ]
    : []
  const evidenceCheck = checkCancelEvidence(order.stage, evidence, reasonText)
  const otherInvalid = reasonCode === 'other' && reasonText.trim().length < 4
  const canSubmit = perm.allowed && evidenceCheck.ok && !otherInvalid

  const submit = () => {
    if (!canSubmit) return
    const result = errandActions.cancelOrder({
      orderId: order.id,
      initiator: role,
      reasonCode,
      reasonText: reasonText.trim(),
      evidence: photo ? [{ kind: 'handover', note: '现场照片（演示占位）' }] : [],
      now: Date.now(),
      mode: 'cancel'
    })
    onSubmitted(result)
  }

  return (
    <Sheet
      visible={visible}
      title="取消订单"
      subtitle={`${order.no} · ${STAGE_META[order.stage].label}`}
      onClose={onClose}
      footer={
        <View className="sheet-actions">
          <View className="btn grow" onClick={onClose}>
            再想想
          </View>
          <View
            className={`btn grow ${canSubmit ? 'btn--danger' : 'btn--disabled'}`}
            onClick={submit}
          >
            确认取消
          </View>
        </View>
      }
    >
      <View className="cancel-sheet">
        <View className="cancel-block">
          <Text className="cancel-block__index">1</Text>
          <View className="grow">
            <Text className="cancel-block__title">当前阶段</Text>
            <Text className="cancel-block__text">
              {STAGE_META[order.stage].label} · {STAGE_META[order.stage].hint}
            </Text>
            <Text className="cancel-block__sub">
              发起方：{role === 'poster' ? '发单方' : '跑腿员'} · {perm.message}
            </Text>
          </View>
        </View>

        <View className="cancel-block">
          <Text className="cancel-block__index">2</Text>
          <View className="grow">
            <Text className="cancel-block__title">本次取消的信用影响</Text>
            <Text className="cancel-block__strong">{perm.consequence || '当前阶段不可取消'}</Text>
            <Text className="cancel-block__sub">
              只扣责任方分值，非责任方记 0 分流水可审计；责任判定以平台规则 A.2 为准。
            </Text>
          </View>
        </View>

        <View className="cancel-block">
          <Text className="cancel-block__index">3</Text>
          <View className="grow">
            <Text className="cancel-block__title">取消原因（必选）</Text>
            <View className="wrap-row">
              {reasons.map((code) => (
                <View
                  key={code}
                  className={`chip chip--mini ${reasonCode === code ? 'chip--active' : ''}`}
                  onClick={() => setReasonCode(code)}
                >
                  {CANCEL_REASON_LABEL[code]}
                </View>
              ))}
            </View>
            {!reasons.length ? (
              <Text className="cancel-block__sub">当前阶段无适用原因，请改用申诉或报异常。</Text>
            ) : null}
          </View>
        </View>

        <View className="cancel-block">
          <Text className="cancel-block__index">4</Text>
          <View className="grow">
            <Text className="cancel-block__title">证据</Text>
            <Text className="cancel-block__text">{requirement.hint}</Text>
            {requirement.images > 0 ? (
              <View
                className={`photo-upload ${photo ? 'photo-upload--on' : ''}`}
                onClick={() => setPhoto((v) => !v)}
              >
                <View className="photo-upload__box">{photo ? '✓' : '+'}</View>
                <View className="grow">
                  <Text className="photo-upload__title">
                    {photo ? '已上传 1 张现场照片（演示占位）' : '上传现场照片'}
                  </Text>
                  <Text className="photo-upload__sub">演示环境无真实上传，点击即视为已留证</Text>
                </View>
              </View>
            ) : (
              <Text className="cancel-block__sub">该阶段无需上传照片</Text>
            )}
            <Textarea
              className="textarea"
              placeholder={
                requirement.textMin > 0
                  ? `请补充说明，至少 ${requirement.textMin} 字`
                  : '补充说明（选填）'
              }
              value={reasonText}
              onInput={(e) => setReasonText(e.detail.value)}
            />
            <View className="between">
              <Text className={`cancel-check ${evidenceCheck.ok ? 'cancel-check--ok' : ''}`}>
                {evidenceCheck.ok ? '证据要求已满足' : evidenceCheck.message}
              </Text>
              <Text className="tiny muted">
                {reasonText.trim().length}
                {requirement.textMin > 0 ? `/${requirement.textMin}` : ''} 字
              </Text>
            </View>
            {otherInvalid ? (
              <Text className="cancel-check">选择「其他」需填写至少 4 字说明</Text>
            ) : null}
          </View>
        </View>
      </View>
    </Sheet>
  )
}
