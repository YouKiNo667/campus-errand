import { Text, View } from '@tarojs/components'
import Taro from '@tarojs/taro'
import type { ReactNode } from 'react'
import './NavBar.scss'

interface Props {
  title: string
  subtitle?: string
  right?: ReactNode
  dark?: boolean
}

export default function NavBar({ title, subtitle, right, dark = true }: Props) {
  const back = () => {
    const pages = Taro.getCurrentPages ? Taro.getCurrentPages() : []
    if (pages.length > 1) {
      Taro.navigateBack()
    } else {
      Taro.reLaunch({ url: '/pages/index/index' })
    }
  }

  return (
    <View className={`navbar ${dark ? 'navbar--dark' : ''}`}>
      <View className="navbar__back" onClick={back}>
        <View className="navbar__arrow" />
      </View>
      <View className="navbar__center">
        <Text className="navbar__title">{title}</Text>
        {subtitle ? <Text className="navbar__subtitle">{subtitle}</Text> : null}
      </View>
      <View className="navbar__right">{right}</View>
    </View>
  )
}
