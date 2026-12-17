import type { ProblemEntry } from '../types'
import { SEVERITY_META } from '../constants'

export const pad2 = (n: number) => (n < 10 ? `0${n}` : String(n))

let seed = 0
export const uid = (prefix = 'id') => {
  seed += 1
  return `${prefix}_${Date.now().toString(36)}_${seed}`
}

export const fmtClock = (ts: number) => {
  const d = new Date(ts)
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

export const fmtDateTime = (ts: number) => {
  const d = new Date(ts)
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

export const fmtRelative = (ts: number, now: number) => {
  const diff = Math.floor((now - ts) / 1000)
  if (diff < 60) return '刚刚'
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`
  return `${Math.floor(diff / 86400)} 天前`
}

export const money = (n: number) => {
  const fixed = Math.round(n * 100) / 100
  return Number.isInteger(fixed) ? `¥${fixed}` : `¥${fixed.toFixed(2)}`
}

export const deadlineText = (deadlineAt: number, now: number) => {
  const diff = deadlineAt - now
  const mins = Math.round(Math.abs(diff) / 60000)
  if (diff >= 0) {
    if (mins < 60) return `剩 ${mins} 分钟`
    const h = Math.floor(mins / 60)
    const m = mins % 60
    return m ? `剩 ${h} 小时 ${m} 分` : `剩 ${h} 小时`
  }
  if (mins < 60) return `已超时 ${mins} 分钟`
  const h = Math.floor(mins / 60)
  return `已超时 ${h} 小时 ${mins % 60} 分`
}

export const durationText = (minutes: number) => {
  if (minutes < 60) return `${minutes} 分钟`
  const h = minutes / 60
  return Number.isInteger(h) ? `${h} 小时` : `${h.toFixed(1)} 小时`
}

export const makeOrderNo = () => {
  const d = new Date()
  const tail = String(Math.floor(Math.random() * 9000) + 1000)
  return `CE${String(d.getFullYear()).slice(2)}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}${tail}`
}

export const exportProblemsText = (problems: ProblemEntry[]) => {
  const lines: string[] = []
  lines.push('校园可信代办 · 问题记录')
  lines.push(`导出时间：${fmtDateTime(Date.now())}`)
  lines.push(`记录条数：${problems.length}`)
  lines.push('----------------------------------------')
  problems.forEach((p, i) => {
    lines.push(`${i + 1}. [${SEVERITY_META[p.severity].label}] ${p.scene}`)
    lines.push(`   时间：${fmtDateTime(p.at)}  角色：${p.role}${p.orderNo ? `  订单：${p.orderNo}` : ''}`)
    lines.push(`   描述：${p.text}`)
    lines.push('')
  })
  return lines.join('\n')
}
