import { Text, View } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { useEffect } from 'react'
import { actions, useStore } from '../../store'
import { SCENARIOS } from '../../store/scenarios'
import NavBar from '../../components/NavBar'
import Toast from '../../components/Toast'
import './lab.scss'

export default function Lab() {
  const state = useStore()
  const active = state.scenario
  const activeDef = active ? SCENARIOS.find((s) => s.key === active.key) : null

  useEffect(() => {
    if (!active || !activeDef) return
    if (!active.running) return
    if (active.cursor >= activeDef.steps.length) return
    const timer = setTimeout(() => {
      actions.stepScenario()
    }, 1200)
    return () => clearTimeout(timer)
  }, [active?.key, active?.cursor, active?.running])

  const reset = () => {
    Taro.showModal({
      title: '重置演示数据',
      content: '会清空订单、争议与问题记录，恢复初始演示数据。确定继续？',
      confirmText: '重置',
      success: (res) => {
        if (res.confirm) actions.resetDemo()
      }
    })
  }

  return (
    <View className="page lab-page">
      <NavBar
        title="场景实验室"
        subtitle="8 个专门用来找问题的场景"
        right={<Text className="lab-count">{state.problems.length} 条记录</Text>}
      />

      <View className="lab-body">
        <View className="lab-intro">
          <Text className="lab-intro__title">怎么用</Text>
          <Text className="lab-intro__text">
            每个场景都会真实写入订单、证据、争议和信用数据，并按步骤推进状态机。点「载入并播放」看流程，
            或点「单步执行」逐步观察。产生的可疑点会自动写进底部的问题记录。
          </Text>
        </View>

        {SCENARIOS.map((s, index) => {
          const isActive = active?.key === s.key
          const cursor = isActive ? active!.cursor : 0
          const done = cursor >= s.steps.length
          return (
            <View className={`lab-card ${isActive ? 'lab-card--active' : ''}`} key={s.key}>
              <View className="lab-card__head">
                <View className="lab-card__index">{String(index + 1).padStart(2, '0')}</View>
                <View className="grow">
                  <View className="row gap-6">
                    <Text className="lab-card__title">{s.title}</Text>
                    <View className="lab-tag">{s.tag}</View>
                  </View>
                  <Text className="lab-card__desc">{s.desc}</Text>
                </View>
              </View>

              <View className="lab-finding">
                <Text className="lab-finding__label">会暴露</Text>
                <Text className="lab-finding__text">{s.finding}</Text>
              </View>

              {isActive ? (
                <View className="lab-steps">
                  {s.steps.map((step, i) => (
                    <View className={`lab-step ${i < cursor ? 'lab-step--done' : ''} ${i === cursor ? 'lab-step--current' : ''}`} key={step.label}>
                      <View className="lab-step__dot">{i < cursor ? '✓' : i + 1}</View>
                      <View className="grow">
                        <Text className="lab-step__label">{step.label}</Text>
                        <Text className="lab-step__expect">{step.expect}</Text>
                      </View>
                    </View>
                  ))}
                </View>
              ) : null}

              <View className="lab-card__foot">
                <View className="lab-progress">
                  {s.steps.map((step, i) => (
                    <View
                      className={`lab-progress__bar ${i < cursor ? 'lab-progress__bar--done' : ''}`}
                      key={step.label}
                    />
                  ))}
                  <Text className="lab-progress__text">
                    {Math.min(cursor, s.steps.length)}/{s.steps.length}
                  </Text>
                </View>

                <View className="lab-actions">
                  <View
                    className="btn btn--sm btn--ghost"
                    onClick={() => {
                      actions.loadScenario(s.key)
                    }}
                  >
                    {isActive ? '重新载入' : '载入'}
                  </View>
                  {isActive && !done ? (
                    <View
                      className="btn btn--sm btn--primary"
                      onClick={() => {
                        if (active?.running) actions.setScenarioRunning(false)
                        else actions.setScenarioRunning(true)
                      }}
                    >
                      {active?.running ? '暂停播放' : '自动播放'}
                    </View>
                  ) : null}
                  {isActive && !done ? (
                    <View className="btn btn--sm" onClick={() => actions.stepScenario()}>
                      单步执行
                    </View>
                  ) : null}
                  {isActive && done ? (
                    <View className="btn btn--sm btn--primary" onClick={() => Taro.navigateBack()}>
                      已完成，回去看数据
                    </View>
                  ) : null}
                </View>
              </View>
            </View>
          )
        })}

        <View className="lab-reset" onClick={reset}>
          重置全部演示数据
        </View>
        <View className="lab-tip">
          提示：状态保存在本地 localStorage，换浏览器或清理缓存会恢复初始演示数据。
        </View>
      </View>

      <Toast />
    </View>
  )
}
