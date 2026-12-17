import { ScrollView, Text, View } from '@tarojs/components'
import type { ReactNode } from 'react'
import './Sheet.scss'

interface Props {
  visible: boolean
  title: string
  subtitle?: string
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
}

export default function Sheet({ visible, title, subtitle, onClose, children, footer }: Props) {
  if (!visible) return null
  return (
    <View className="sheet-root">
      <View className="sheet-mask" onClick={onClose} />
      <View className="sheet sheet--frame">
        <View className="sheet__handle" />
        <View className="sheet__head">
          <View className="grow">
            <Text className="sheet__title">{title}</Text>
            {subtitle ? <Text className="sheet__subtitle">{subtitle}</Text> : null}
          </View>
          <Text className="sheet__close" onClick={onClose}>
            关闭
          </Text>
        </View>
        <ScrollView scrollY className="sheet__body">
          {children}
        </ScrollView>
        {footer ? <View className="sheet__footer">{footer}</View> : null}
      </View>
    </View>
  )
}
