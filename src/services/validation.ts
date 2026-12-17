/**
 * 发布与接单两侧校验（R-01 类型、R-05 时限、R-09 信用门槛、22:00 截单、金额上下限）
 */
import type { ErrandOrder, ErrandType, PublishOrderInput } from './types'
import {
  BOUNTY_MAX,
  BOUNTY_MIN,
  CREDIT_REQUIREMENT_TIERS,
  DAY_START_HOUR,
  DEADLINE_MAX_MINUTES,
  DEADLINE_MIN_MINUTES,
  DEFAULT_CREDIT_REQUIREMENT,
  ERRAND_TYPES,
  ERRAND_TYPE_META,
  NIGHT_CUTOFF_HOUR,
  SUSPICIOUS_REVIEW
} from './constants'
import { fail, ok, type RuleErrorCode, type RuleResult } from './codes'
import { EXPRESS_DORM_WORDS, FEMALE_DORM_WORDS } from '../constants'

const MINUTE = 60000

export const isNightTime = (ts: number) => {
  const h = new Date(ts).getHours()
  return h >= NIGHT_CUTOFF_HOUR || h < DAY_START_HOUR
}

/** 当天 22:00 的时间戳 */
export const cutoffToday = (ts: number) => {
  const d = new Date(ts)
  d.setHours(NIGHT_CUTOFF_HOUR, 0, 0, 0)
  return d.getTime()
}

/** 当天 18:00 的时间戳（R-05「今天 18:00 前」档位） */
export const today18 = (ts: number) => {
  const d = new Date(ts)
  d.setHours(18, 0, 0, 0)
  return d.getTime()
}

export const DEADLINE_PRESET_MINUTES: Record<'30m' | '45m' | '1h', number> = {
  '30m': 30,
  '45m': 45,
  '1h': 60
}

/** 计算承诺送达时间点；time 档位与自定义分钟数二选一 */
export const computePromisedDeliverAt = (
  input: Pick<PublishOrderInput, 'deadlineMinutes' | 'deadlinePreset'>,
  now: number
): RuleResult<number> => {
  if (input.deadlinePreset === 'today18') {
    const target = today18(now)
    if (target <= now) {
      return fail('DEADLINE_OUT_OF_RANGE', {
        min: DEADLINE_MIN_MINUTES,
        max: DEADLINE_MAX_MINUTES,
        maxText: '24 小时'
      })
    }
    return ok(target, '承诺送达时间：今天 18:00')
  }
  const minutes =
    input.deadlinePreset && DEADLINE_PRESET_MINUTES[input.deadlinePreset] !== undefined
      ? DEADLINE_PRESET_MINUTES[input.deadlinePreset]
      : input.deadlineMinutes
  if (!Number.isFinite(minutes as number)) {
    return fail('DEADLINE_OUT_OF_RANGE', { min: DEADLINE_MIN_MINUTES, max: DEADLINE_MAX_MINUTES, maxText: '24 小时' })
  }
  return ok(now + (minutes as number) * MINUTE, '承诺送达时间已计算')
}

/** R-09：档位必须枚举内，默认 80 */
export const validateCreditRequirement = (value?: number): RuleResult<number> => {
  if (value === undefined || value === null) return ok(DEFAULT_CREDIT_REQUIREMENT, '默认 80')
  if (!CREDIT_REQUIREMENT_TIERS.includes(value)) {
    return fail('CREDIT_REQUIREMENT_INVALID', {}, { allowed: CREDIT_REQUIREMENT_TIERS })
  }
  return ok(value, value === 0 ? '不限' : `跑腿员信用 ≥ ${value}`)
}

export interface FieldError {
  field: string
  code: RuleErrorCode
  message: string
}

export interface DraftValidation {
  ok: boolean
  errors: FieldError[]
  flags: string[]
  normalized: {
    type?: ErrandType
    promisedDeliverAt?: number
    creditRequirement: number
  }
}

const concreteWords = ['楼', '栋', '号', '馆', '点', '门', '窗', '站', '室', '层', '舍', '座']
const vagueWords = ['东区', '西区', '南区', '北区', '校内', '学校', '附近', '那边']

export const isVagueAddress = (address: string) => {
  const a = (address || '').trim()
  if (a.length < 6) return true
  if (concreteWords.some((w) => a.includes(w))) return false
  return vagueWords.some((w) => a.includes(w))
}

const dormLike = (addr: string) => /宿舍|寝室|公寓|\d{1,2}\s*[号楼栋]/.test(addr)
const downstairs = (addr: string) => /楼下|自提点|门口|门卫|门厅|前台/.test(addr)

/**
 * 是否写了具体房号（女生宿舍 / 外卖上楼红线的关键开关）：
 * 「竹园 3 号楼 412」「梅园 7 号楼 · 女生宿舍 412」「实验楼 A 区 402」都算房号；
 * 「竹园 3 号楼 · 楼下交接点」不算（3 号楼属于楼栋号，不是房号）。
 */
export const hasRoomNumber = (address: string) => {
  const addr = address || ''
  // 先剔除「N 号楼 / N 栋」这类楼栋号（只认 1—2 位且不是更长数字的一部分），
  // 再看是否还有 3—4 位房号
  const rest = addr.replace(/(?<!\d)\d{1,2}\s*[号楼栋]/g, '')
  if (/\d{3,4}/.test(rest)) return true
  // 4 层 402 / 4 楼 402 这类楼层 + 房号写法
  if (/\d{1,2}\s*[层楼]\s*[A-Za-z]?\d{1,4}/.test(addr)) return true
  // A402 这类房间号
  return /[A-Za-z]\s*\d{3,4}/.test(addr)
}

/** 疑似恶意评价：≤2 星 + 无标签 + 文字不足 8 字（与旧 utils/rules 口径一致） */
export const isSuspiciousRating = (stars: number, tags: string[], comment: string) =>
  stars <= SUSPICIOUS_REVIEW.maxStars &&
  (!SUSPICIOUS_REVIEW.requireEmptyTags || (tags || []).length === 0) &&
  (comment || '').trim().length < SUSPICIOUS_REVIEW.minCommentLength

/** 发布校验：返回全部字段错误 + 不阻断的风险提示 */
export const validateOrderDraft = (input: PublishOrderInput, now: number): DraftValidation => {
  const errors: FieldError[] = []
  const flags: string[] = []
  const push = (field: string, code: RuleErrorCode, message: string) =>
    errors.push({ field, code, message })

  const type = input.type as ErrandType
  if (!ERRAND_TYPES.includes(type)) {
    push('type', 'TYPE_INVALID', '需求类型仅支持「代取外卖 / 代买商品 / 代送物品」')
  }

  if (!(input.title || '').trim()) {
    push('title', 'FIELD_REQUIRED', '请填写需求标题')
  } else if ((input.title || '').trim().length < 4) {
    push('title', 'FIELD_REQUIRED', '标题至少 4 个字，便于跑腿员判断')
  }

  if (!(input.pickup?.address || '').trim()) {
    push('pickup', 'FIELD_REQUIRED', '请填写取件 / 办事地点')
  }
  if (!(input.dropoff?.address || '').trim()) {
    push('dropoff', 'FIELD_REQUIRED', '请填写送达地址')
  } else if (isVagueAddress(input.dropoff.address)) {
    flags.push('地址较模糊，建议补充楼栋与具体交接点，否则容易送错')
  }

  if (!Number.isFinite(input.bounty) || input.bounty < BOUNTY_MIN || input.bounty > BOUNTY_MAX) {
    push(
      'bounty',
      'BOUNTY_OUT_OF_RANGE',
      `悬赏金额需在 ${BOUNTY_MIN}—${BOUNTY_MAX} 元之间`
    )
  }

  const promised = computePromisedDeliverAt(input, now)
  const minutes =
    input.deadlinePreset && input.deadlinePreset !== 'today18'
      ? DEADLINE_PRESET_MINUTES[input.deadlinePreset]
      : input.deadlineMinutes
  if (input.deadlinePreset !== 'today18') {
    if (!Number.isFinite(minutes as number) || (minutes as number) < DEADLINE_MIN_MINUTES) {
      push('deadline', 'DEADLINE_OUT_OF_RANGE', `时限不得少于 ${DEADLINE_MIN_MINUTES} 分钟`)
    } else if ((minutes as number) > DEADLINE_MAX_MINUTES) {
      push('deadline', 'DEADLINE_OUT_OF_RANGE', '时限最长 24 小时')
    }
  }

  if (isNightTime(now)) {
    push('deadline', 'NIGHT_CUTOFF', '22:00 后停止接单，当前时段无法发布订单')
  } else if (promised.ok) {
    const limit = cutoffToday(now)
    if (promised.data > limit) {
      const left = Math.max(0, Math.round((limit - now) / MINUTE))
      push(
        'deadline',
        'NIGHT_CUTOFF',
        `22:00 后停止接单，今天最晚可约 ${left} 分钟后（22:00 截止）`
      )
    }
  } else if (input.deadlinePreset === 'today18') {
    push('deadline', promised.code as RuleErrorCode, '今天 18:00 已过，请改选其他时限')
  }

  const creditReq = validateCreditRequirement(input.creditRequirement)
  if (!creditReq.ok) {
    push('creditRequirement', creditReq.code, creditReq.message)
  }

  if (type === 'purchase') {
    if (!input.goods || !input.goods.length) {
      push('goods', 'FIELD_REQUIRED', '代买商品请填写商品清单（名称 + 数量）')
    }
    if (
      input.estimatedGoodsPrice === undefined ||
      !Number.isFinite(input.estimatedGoodsPrice) ||
      input.estimatedGoodsPrice <= 0
    ) {
      push('estimatedGoodsPrice', 'FIELD_REQUIRED', '代买商品请填写预估价（元）')
    } else if (input.estimatedGoodsPrice > 999) {
      push('estimatedGoodsPrice', 'FIELD_REQUIRED', '代买商品预估价不得超过 999 元')
    }
  }

  if (type === 'deliver') {
    const itemDesc = `${input.pickup?.note || ''} ${input.desc || ''}`.trim()
    if (!itemDesc) {
      push('itemDesc', 'FIELD_REQUIRED', '代送物品请填写物品描述')
    }
    flags.push('请勿代送违禁品，贵重物品需自行保价（平台不承担）')
  }

  if (type === 'takeout' && !(input.pickup?.note || '').trim()) {
    flags.push('建议填写取餐点 / 取餐单号，便于跑腿员核对')
  }

  const addr = `${input.dropoff?.address || ''}`
  const roomNumber = hasRoomNumber(addr)
  const text = `${input.title || ''} ${input.desc || ''}`
  const takeoutLike = type === 'takeout' || EXPRESS_DORM_WORDS.some((w) => text.includes(w))

  if (FEMALE_DORM_WORDS.some((w) => addr.includes(w)) && (roomNumber || !downstairs(addr))) {
    push(
      'dropoff',
      'FIELD_REQUIRED',
      '红线：跑腿员不得进入女生宿舍，请只写到「楼下交接点」，不要填写楼栋房号'
    )
  }
  if (takeoutLike && dormLike(addr) && (roomNumber || !downstairs(addr))) {
    push(
      'dropoff',
      'FIELD_REQUIRED',
      roomNumber
        ? '红线：外卖不进宿舍楼，请删除房号，只写到楼栋楼下或自提点'
        : '红线：外卖不进宿舍楼，只能送到楼下或自提点'
    )
  }

  if (input.bounty <= 4) {
    flags.push('悬赏低于 4 元，同类订单 87% 长时间无人接单')
  }
  if (type && ERRAND_TYPE_META[type] && (input.desc || '').trim().length === 0) {
    flags.push('未填写物品说明，出现损坏 / 丢失时难以判责')
  }

  return {
    ok: errors.length === 0,
    errors,
    flags,
    normalized: {
      type: ERRAND_TYPES.includes(type) ? type : undefined,
      promisedDeliverAt: promised.ok ? promised.data : undefined,
      creditRequirement: creditReq.ok ? creditReq.data : DEFAULT_CREDIT_REQUIREMENT
    }
  }
}

export interface AcceptCreditCheck {
  ok: boolean
  code?: RuleErrorCode
  message: string
  requirement: number
  current: number
  shortfall: number
  hint?: string
}

/** 接单侧信用校验：只读 credit_runner（R-08 门槛隔离、R-09） */
export const checkRunnerCredit = (order: ErrandOrder, runnerScore: number): AcceptCreditCheck => {
  const requirement = order.creditRequirement || 0
  if (requirement === 0 || runnerScore >= requirement) {
    return {
      ok: true,
      message: '信用分满足接单要求',
      requirement,
      current: runnerScore,
      shortfall: 0
    }
  }
  const shortfall = requirement - runnerScore
  return {
    ok: false,
    code: 'CREDIT_TOO_LOW',
    message: fail('CREDIT_TOO_LOW', { requirement, current: runnerScore, shortfall }).message,
    requirement,
    current: runnerScore,
    shortfall,
    hint: '如何提升：按时送达、确认收货后获得好评'
  }
}

/** 抢单大厅置灰卡片文案（R-09 三处提示统一） */
export const creditRequirementCardText = (order: ErrandOrder, runnerScore: number) =>
  `该订单要求信用分 ≥ ${order.creditRequirement}，当前 ${runnerScore}，暂不可接`

/** 订单详情展示文案 */
export const creditRequirementLabel = (requirement: number) =>
  requirement === 0 ? '不限' : `跑腿员信用 ≥ ${requirement}`
