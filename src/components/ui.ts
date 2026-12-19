/**
 * 界面层轻量状态（只服务 src/pages 与 src/components，不承载任何业务规则）
 * - 当前演示身份（发单方 / 跑腿员）
 * - 全局 Toast
 * - 五态自检（正常 / 空 / 加载 / 错误 / 超时）
 */
import Taro from '@tarojs/taro'
import { useCallback, useEffect, useState } from 'react'
import { AUTO_CANCEL_CHECK_INTERVAL_MS } from '../services/constants'
import { errandActions, useErrandState } from '../store/errand'

export type UiRole = 'poster' | 'runner'
export type GatePhase = 'loading' | 'error' | 'timeout' | 'ready'
export type DemoState = 'normal' | 'empty' | 'loading' | 'error' | 'timeout'

const ROLE_KEY = 'campus_errand_ui_role_v1'
const DEMO_KEY = 'campus_errand_ui_demo_v1'

export const loadUiRole = (): UiRole => {
  try {
    const raw = Taro.getStorageSync(ROLE_KEY)
    return raw === 'runner' ? 'runner' : 'poster'
  } catch (e) {
    return 'poster'
  }
}

export const saveUiRole = (role: UiRole) => {
  try {
    Taro.setStorageSync(ROLE_KEY, role)
  } catch (e) {
    // 本地存储不可用时只影响演示身份记忆
  }
}

export const getDemoState = (): DemoState => {
  try {
    const raw = Taro.getStorageSync(DEMO_KEY)
    if (raw === 'empty' || raw === 'loading' || raw === 'error' || raw === 'timeout') {
      return raw
    }
  } catch (e) {
    // 读不到按正常态处理
  }
  return 'normal'
}

export const setDemoState = (value: DemoState) => {
  try {
    Taro.setStorageSync(DEMO_KEY, value)
  } catch (e) {
    // 忽略
  }
}

type ToastTone = 'normal' | 'success' | 'danger'

export interface ToastItem {
  id: string
  text: string
  tone: ToastTone
}

let currentToast: ToastItem | null = null
let toastTimer: ReturnType<typeof setTimeout> | null = null
const toastListeners = new Set<() => void>()

export const showToast = (text: string, tone: ToastTone = 'normal') => {
  currentToast = {
    id: `toast_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    text,
    tone
  }
  toastListeners.forEach((fn) => fn())
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    currentToast = null
    toastListeners.forEach((fn) => fn())
  }, 2600)
}

export const useUiToast = () => {
  const [item, setItem] = useState<ToastItem | null>(currentToast)
  useEffect(() => {
    const fn = () => setItem(currentToast)
    toastListeners.add(fn)
    return () => {
      toastListeners.delete(fn)
    }
  }, [])
  return item
}

/** 每 30 秒刷新一次当前时间，用于倒计时与超时高亮 */
export const useNow = (interval = 30000) => {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), interval)
    return () => clearInterval(timer)
  }, [interval])
  return now
}

/**
 * 页面五态门禁：进入页面先走加载态，演示态开关可强制错误 / 超时。
 * 空态由各页面按数据自行渲染（分区 0 条 / 空列表），业务判断仍全部走 services。
 */
export const usePageGate = (delay = 460) => {
  const [phase, setPhase] = useState<GatePhase>('loading')
  const [forced, setForced] = useState<DemoState>(getDemoState)

  const run = (demo?: DemoState) => {
    const target = demo || getDemoState()
    setForced(target)
    setPhase('loading')
    if (target === 'loading') return
    setTimeout(() => {
      setPhase(target === 'error' || target === 'timeout' ? target : 'ready')
    }, delay)
  }

  useEffect(() => {
    run()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return {
    phase,
    forced,
    retry: () => run(),
    finish: () => {
      setDemoState('normal')
      setForced('normal')
      setPhase('ready')
    },
    clear: () => {
      setDemoState('normal')
      setForced('normal')
      setPhase('ready')
    }
  }
}

export const roleLabel = (role: UiRole) => (role === 'poster' ? '发单方' : '跑腿员')

/**
 * R-12：进入页面即结算一次「超时无人接单」；只要还存在 OPEN 单，每 30 秒再结算一次。
 * 业务判定全部在 src/services，这里只负责触发与提示。
 */
export const useAutoCancelExpired = () => {
  const state = useErrandState()
  const hasOpen = state.orders.some((order) => order.stage === 'OPEN')

  const run = useCallback(() => {
    const res = errandActions.autoCancelExpiredOrders(Date.now())
    if (res.ok && res.data.cancelled.length) {
      showToast(
        `R-12 已自动取消 ${res.data.cancelled.length} 单超时无人接单，悬赏已原路退回`,
        'success'
      )
    }
    return res
  }, [])

  useEffect(() => {
    run()
  }, [run])

  useEffect(() => {
    if (!hasOpen) return
    const timer = setInterval(run, AUTO_CANCEL_CHECK_INTERVAL_MS)
    return () => clearInterval(timer)
  }, [hasOpen, run])

  return run
}
