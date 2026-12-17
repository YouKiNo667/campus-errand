import type { ClockMode, Order, Rating, RunnerProfile } from '../types'
import {
  BOUNTY_MAX,
  BOUNTY_MIN,
  DEADLINE_MAX_MINUTES,
  DEADLINE_MIN_MINUTES,
  EXPRESS_DORM_WORDS,
  FEMALE_DORM_WORDS,
  NIGHT_CUTOFF_HOUR
} from '../constants'

export interface OrderDraft {
  type: Order['type']
  title: string
  desc: string
  fromWhere: string
  address: string
  bounty: number
  minutes: number
}

export const isNightTime = (ts: number) => {
  const h = new Date(ts).getHours()
  return h >= NIGHT_CUTOFF_HOUR || h < 7
}

export const nowOf = (mode: ClockMode) => {
  if (mode === 'night') {
    const d = new Date()
    d.setHours(22, 41, 0, 0)
    return d.getTime()
  }
  return Date.now()
}

/** 当天 22:00 的时间戳 */
export const cutoffToday = (ts: number) => {
  const d = new Date(ts)
  d.setHours(NIGHT_CUTOFF_HOUR, 0, 0, 0)
  return d.getTime()
}

export const isValidBounty = (v: number) => Number.isFinite(v) && v >= BOUNTY_MIN && v <= BOUNTY_MAX

const vagueWords = ['东区', '西区', '南区', '北区', '校内', '学校', '附近', '那边']
const concreteWords = ['楼', '栋', '号', '馆', '点', '门', '窗', '站', '室', '层', '舍']

export const isVagueAddress = (address: string) => {
  const a = address.trim()
  if (a.length < 6) return true
  if (concreteWords.some((w) => a.includes(w))) return false
  return vagueWords.some((w) => a.includes(w))
}

const hasFoodWord = (text: string) => {
  if (text.includes('外卖柜')) return false
  return EXPRESS_DORM_WORDS.some((w) => text.includes(w))
}

const dormLike = (addr: string) => /宿舍|寝室|公寓|\d+\s*号楼/.test(addr)
const downstairs = (addr: string) => /楼下|自提点|门口|门卫|门厅/.test(addr)

export interface ValidationResult {
  errors: { field: string; message: string }[]
  flags: string[]
}

export const validateDraft = (draft: OrderDraft, mode: ClockMode): ValidationResult => {
  const errors: { field: string; message: string }[] = []
  const flags: string[] = []
  const now = nowOf(mode)

  if (!draft.title.trim()) {
    errors.push({ field: 'title', message: '请填写需求标题' })
  } else if (draft.title.trim().length < 4) {
    errors.push({ field: 'title', message: '标题至少 4 个字，便于跑腿员判断' })
  }

  if (!draft.fromWhere.trim()) {
    errors.push({ field: 'fromWhere', message: '请填写取件 / 办事地点' })
  }

  if (!draft.address.trim()) {
    errors.push({ field: 'address', message: '请填写送达地址' })
  }

  if (!isValidBounty(draft.bounty)) {
    errors.push({
      field: 'bounty',
      message: `悬赏金额需在 ${BOUNTY_MIN}—${BOUNTY_MAX} 元之间`
    })
  }

  if (draft.minutes < DEADLINE_MIN_MINUTES) {
    errors.push({ field: 'minutes', message: `时限不得少于 ${DEADLINE_MIN_MINUTES} 分钟` })
  }
  if (draft.minutes > DEADLINE_MAX_MINUTES) {
    errors.push({ field: 'minutes', message: '时限最长 24 小时' })
  }

  if (isNightTime(now)) {
    errors.push({ field: 'clock', message: '22:00 后停止接单，当前时段无法发布订单' })
  } else {
    const limit = cutoffToday(now)
    if (now + draft.minutes * 60000 > limit) {
      const left = Math.max(0, Math.round((limit - now) / 60000))
      errors.push({
        field: 'minutes',
        message: `22:00 后停止接单，今天最晚可约 ${left} 分钟后（22:00 截止）`
      })
    }
  }

  const addr = draft.address
  const femaleDorm = FEMALE_DORM_WORDS.some((w) => addr.includes(w))
  if (femaleDorm && !downstairs(addr)) {
    errors.push({
      field: 'address',
      message: '红线：跑腿员不得进入女生宿舍，请改为「楼下交接点」'
    })
  }

  const text = `${draft.title} ${draft.desc}`
  if (hasFoodWord(text) && dormLike(addr) && !downstairs(addr)) {
    errors.push({
      field: 'address',
      message: '红线：外卖不进宿舍楼，只能送到楼下或自提点'
    })
  }

  if (addr && isVagueAddress(addr)) {
    flags.push('地址较模糊，建议补充楼栋与具体交接点，否则容易送错')
  }

  if (['express', 'medicine', 'print'].includes(draft.type) && !draft.desc.trim()) {
    flags.push('未填写物品说明，出现损坏 / 丢失时难以判责')
  }

  if (draft.bounty <= 4) {
    flags.push('悬赏低于 4 元，同类订单 87% 长时间无人接单')
  }

  return { errors, flags }
}

export interface CreditProfile {
  label: string
  tone: 'good' | 'ok' | 'warn' | 'bad'
  note: string
  maxBounty: number
}

export const creditProfile = (credit: number): CreditProfile => {
  if (credit >= 90) {
    return { label: '优秀', tone: 'good', note: '可接全部订单，优先派单', maxBounty: BOUNTY_MAX }
  }
  if (credit >= 80) {
    return { label: '良好', tone: 'ok', note: `不可接 50 元以上订单`, maxBounty: 50 }
  }
  if (credit >= 70) {
    return { label: '预警', tone: 'warn', note: '仅可接 30 元以下订单，需人工抽检', maxBounty: 30 }
  }
  return { label: '受限', tone: 'bad', note: '暂停接单，需申诉恢复信用', maxBounty: 0 }
}

export interface AcceptResult {
  ok: boolean
  reason?: string
  code?: 'frozen' | 'night' | 'taken' | 'timeout' | 'credit' | 'redline'
}

export const evaluateAccept = (
  order: Order,
  runner: RunnerProfile,
  now: number
): AcceptResult => {
  if (runner.frozen) {
    return { ok: false, code: 'frozen', reason: '账号已被平台冻结，无法接单' }
  }
  if (isNightTime(now)) {
    return { ok: false, code: 'night', reason: '22:00 后停止接单，次日 07:00 恢复' }
  }
  if (order.status !== 'PENDING') {
    return { ok: false, code: 'taken', reason: '手慢了，该订单已被其他跑腿员接走' }
  }
  if (now > order.deadlineAt) {
    return { ok: false, code: 'timeout', reason: '订单已超过约定时限，无法接单' }
  }
  const profile = creditProfile(runner.credit)
  if (runner.credit < 70) {
    return { ok: false, code: 'credit', reason: `信用分 ${runner.credit}，已暂停接单` }
  }
  if (order.bounty > profile.maxBounty) {
    return {
      ok: false,
      code: 'credit',
      reason: `信用分 ${runner.credit}（${profile.label}），不可接 ${profile.maxBounty} 元以上订单`
    }
  }
  if (FEMALE_DORM_WORDS.some((w) => order.address.includes(w)) && !downstairs(order.address)) {
    return { ok: false, code: 'redline', reason: '地址命中红线：不得进入女生宿舍' }
  }
  return { ok: true }
}

export const isSuspiciousRating = (rating: Rating) =>
  rating.stars <= 2 && rating.tags.length === 0 && rating.comment.trim().length < 8

export const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v))
