import { Text, View } from '@tarojs/components'
import { useStore } from '../store'
import './Toast.scss'

export default function Toast() {
  const state = useStore()
  if (!state.toast) return null
  return (
    <View className={`toast toast--${state.toast.tone}`}>
      <Text>{state.toast.text}</Text>
    </View>
  )
}
