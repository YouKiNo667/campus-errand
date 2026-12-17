import { Input, Text, View } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { useMemo, useState } from 'react'
import type { Severity } from '../types'
import { SEVERITY_META } from '../constants'
import { actions, useStore } from '../store'
import { exportProblemsText } from '../utils/format'
import { ProblemRow } from './Common'
import Sheet from './Sheet'
import './ProblemPanel.scss'

const FILTERS: { key: 'all' | Severity; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'blocker', label: '阻断' },
  { key: 'major', label: '重要' },
  { key: 'minor', label: '一般' },
  { key: 'info', label: '记录' }
]

const SEVERITY_OPTIONS: Severity[] = ['blocker', 'major', 'minor', 'info']

export default function ProblemPanel({ bottom = 68 }: { bottom?: number }) {
  const state = useStore()
  const [open, setOpen] = useState(false)
  const [filter, setFilter] = useState<'all' | Severity>('all')
  const [draft, setDraft] = useState('')
  const [severity, setSeverity] = useState<Severity>('major')

  const list = useMemo(
    () => (filter === 'all' ? state.problems : state.problems.filter((p) => p.severity === filter)),
    [state.problems, filter]
  )

  const submit = () => {
    const text = draft.trim()
    if (!text) {
      actions.showToast('先写一句问题描述', 'danger')
      return
    }
    actions.addProblem(text, severity)
    setDraft('')
  }

  const exportNow = () => {
    if (!state.problems.length) {
      actions.showToast('还没有问题记录', 'danger')
      return
    }
    const text = exportProblemsText(state.problems)
    Taro.setClipboardData({ data: text }).catch(() => undefined)
    if (process.env.TARO_ENV === 'h5') {
      try {
        const blob = new Blob([text], { type: 'text/plain;charset=utf-8' })
        const url = URL.createObjectURL(blob)
        const a = document.createElement('a')
        a.href = url
        a.download = `问题记录_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '')}.txt`
        document.body.appendChild(a)
        a.click()
        document.body.removeChild(a)
        URL.revokeObjectURL(url)
        actions.showToast('已导出 txt 并复制到剪贴板', 'success')
      } catch (e) {
        actions.showToast('已复制到剪贴板', 'success')
      }
    } else {
      actions.showToast('已复制到剪贴板', 'success')
    }
  }

  return (
    <View>
      <View className="problem-bar" style={{ bottom: `${bottom}px` }} onClick={() => setOpen(true)}>
        <View className="problem-bar__icon">!</View>
        <View className="grow">
          <Text className="problem-bar__title">问题记录</Text>
          <Text className="problem-bar__sub">
            {state.problems.length
              ? `${state.problems.length} 条 · 最近：${state.problems[0].scene}`
              : '随手记录边界问题，支持一键导出'}
          </Text>
        </View>
        <View className="problem-bar__btn">展开</View>
      </View>

      <Sheet
        visible={open}
        title="问题记录"
        subtitle={`共 ${state.problems.length} 条，可导出为文本交给产品 / 研发复盘`}
        onClose={() => setOpen(false)}
        footer={
          <View className="problem-panel__footer">
            <View className="btn btn--ghost grow" onClick={exportNow}>
              导出文本
            </View>
            <View
              className="btn btn--danger"
              onClick={() => {
                actions.clearProblems()
              }}
            >
              清空
            </View>
          </View>
        }
      >
        <View className="problem-input">
          <Input
            className="input problem-input__field"
            placeholder="记录一个发现的问题，例如「超时订单没有自动改派」"
            value={draft}
            onInput={(e) => setDraft(e.detail.value)}
            onConfirm={submit}
            confirmType="done"
          />
          <View className="problem-input__row">
            {SEVERITY_OPTIONS.map((s) => (
              <View
                key={s}
                className={`chip ${severity === s ? 'chip--active' : ''}`}
                onClick={() => setSeverity(s)}
              >
                {SEVERITY_META[s].label}
              </View>
            ))}
            <View className="problem-input__add" onClick={submit}>
              添加
            </View>
          </View>
        </View>

        <View className="problem-filter">
          {FILTERS.map((f) => (
            <View
              key={f.key}
              className={`problem-filter__item ${filter === f.key ? 'problem-filter__item--active' : ''}`}
              onClick={() => setFilter(f.key)}
            >
              {f.label}
            </View>
          ))}
        </View>

        {list.length ? (
          list.map((p) => (
            <ProblemRow key={p.id} problem={p} onRemove={() => actions.removeProblem(p.id)} />
          ))
        ) : (
          <View className="empty">暂无记录，跑一遍场景后会自动留下可疑点</View>
        )}
      </Sheet>
    </View>
  )
}
