import { Text, View } from '@tarojs/components'
import { useUiToast } from './ui'
import './Toast.scss'

export default function Toast() {
  const item = useUiToast()
  if (!item) return null
  return (
    <View className={`toast toast--${item.tone}`}>
      <Text>{item.text}</Text>
    </View>
  )
}
