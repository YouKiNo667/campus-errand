import type { AbnormalKind, OrderStatus, OrderType, Role, Severity } from '../types'

export const STORAGE_KEY = 'campus_errand_state_v2'

export const BOUNTY_MIN = 3
export const BOUNTY_MAX = 100
export const DEADLINE_MIN_MINUTES = 15
export const DEADLINE_MAX_MINUTES = 24 * 60

export const NIGHT_CUTOFF_HOUR = 22
export const DAY_START_HOUR = 7

export interface OrderTypeMeta {
  key: OrderType
  label: string
  short: string
  glyph: string
  tint: string
  pickupHint: string
  needPhoto: boolean
}

export const ORDER_TYPES: OrderTypeMeta[] = [
  {
    key: 'express',
    label: '快递代取',
    short: '快递',
    glyph: '取',
    tint: '#2B5CE6',
    pickupHint: '菜鸟驿站 / 快递自提点',
    needPhoto: true
  },
  {
    key: 'print',
    label: '代打印',
    short: '打印',
    glyph: '印',
    tint: '#0E8F6B',
    pickupHint: '图书馆自助打印机',
    needPhoto: true
  },
  {
    key: 'medicine',
    label: '代买药',
    short: '买药',
    glyph: '药',
    tint: '#D9722B',
    pickupHint: '校医院药房 / 校门口药店',
    needPhoto: true
  },
  {
    key: 'procedure',
    label: '代办手续',
    short: '手续',
    glyph: '办',
    tint: '#6B4DE0',
    pickupHint: '教务处 / 学生事务中心',
    needPhoto: false
  },
  {
    key: 'queue',
    label: '代排队',
    short: '排队',
    glyph: '队',
    tint: '#0D7C9E',
    pickupHint: '食堂窗口 / 校医院挂号',
    needPhoto: false
  }
]

export const ORDER_TYPE_MAP: Record<OrderType, OrderTypeMeta> = ORDER_TYPES.reduce(
  (acc, item) => ({ ...acc, [item.key]: item }),
  {} as Record<OrderType, OrderTypeMeta>
)

export interface StatusMeta {
  label: string
  color: string
  bg: string
  hint: string
}

export const STATUS_META: Record<OrderStatus, StatusMeta> = {
  PENDING: { label: '待接单', color: '#B26A00', bg: '#FFF4E0', hint: '正在等待跑腿员接单' },
  ACCEPTED: { label: '已接单', color: '#1B54C8', bg: '#E9F1FF', hint: '跑腿员已接单，准备取件' },
  PICKED: { label: '已取件', color: '#0B7A5C', bg: '#E6F7F1', hint: '物品已取到，需拍照留证' },
  DELIVERING: { label: '配送中', color: '#0B7A5C', bg: '#E6F7F1', hint: '正在送往约定地点' },
  DELIVERED: { label: '已送达', color: '#5B3DD6', bg: '#F0ECFF', hint: '已送达，等待发单方确认' },
  CONFIRMING: { label: '待确认', color: '#5B3DD6', bg: '#F0ECFF', hint: '等待发单方确认收货' },
  COMPLETED: { label: '已完成', color: '#4A5568', bg: '#EEF1F5', hint: '订单已结清，悬赏已结算' },
  ABNORMAL: { label: '异常', color: '#D22C42', bg: '#FDECEE', hint: '订单进入异常流程，等待处理' }
}

export const ABNORMAL_META: Record<AbnormalKind, { label: string; hint: string }> = {
  timeout: { label: '超时', hint: '超出约定时限' },
  no_show: { label: '爽约', hint: '一方未按约定履约' },
  damaged: { label: '损坏', hint: '物品在代办过程中损坏' },
  lost: { label: '丢失', hint: '物品遗失' },
  disputed: { label: '争议中', hint: '双方存在争议，等待平台判责' }
}

export const SEVERITY_META: Record<Severity, { label: string; color: string; bg: string }> = {
  blocker: { label: '阻断', color: '#D22C42', bg: '#FDECEE' },
  major: { label: '重要', color: '#B26A00', bg: '#FFF4E0' },
  minor: { label: '一般', color: '#1B54C8', bg: '#E9F1FF' },
  info: { label: '记录', color: '#5A6472', bg: '#EEF1F5' }
}

export const ROLE_META: Record<Role, { label: string; short: string }> = {
  sender: { label: '发单方', short: '发单' },
  runner: { label: '跑腿员', short: '跑腿' },
  admin: { label: '平台仲裁', short: '仲裁' }
}

export const RED_LINES = [
  {
    title: '外卖不进宿舍楼',
    detail: '外卖、餐食类订单一律在校门或楼下自提点交接，不进楼、不上楼。'
  },
  {
    title: '跑腿员不得进入女生宿舍',
    detail: '女生宿舍楼订单只允许在楼下交接点完成，系统校验地址后放行。'
  },
  {
    title: '22:00 后停止接单',
    detail: '22:00—次日 07:00 关闭接单与发单，进行中的订单只允许完成与上报异常。'
  },
  {
    title: '金额与时限有上下限',
    detail: '悬赏 3—100 元，时限 15 分钟—24 小时；低于 3 元的订单不予发布。'
  }
]

export const CREDIT_RULES = [
  { label: '超时送达', delta: -8 },
  { label: '爽约 / 临时取消', delta: -15 },
  { label: '物品损坏', delta: -12 },
  { label: '物品丢失', delta: -20 },
  { label: '送达证据不足', delta: -4 },
  { label: '发单方确认好评', delta: +2 }
]

export const QUICK_PICKUPS = [
  '菜鸟驿站（南门）',
  '图书馆 1F 自助打印机',
  '校医院药房',
  '学生事务中心 3 号窗口',
  '第一食堂二层窗口'
]

export const QUICK_ADDRESSES = [
  '竹园 3 号楼 · 楼下交接点',
  '梅园 7 号楼 · 女生宿舍 412',
  '杏园快递自提点',
  '东区 3 栋',
  '图书馆南门'
]

export const EXPRESS_DORM_WORDS = ['外卖', '麻辣烫', '奶茶', '炸鸡', '汉堡', '烧烤', '餐', '饭']
export const FEMALE_DORM_WORDS = ['女生宿舍', '女寝', '女生公寓', '梅园 7 号楼']
