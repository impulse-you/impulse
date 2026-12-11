import { router } from 'expo-router'
import { Button, Screen, T } from '@/ui/kit'
export default function Stub() {
  return (
    <Screen style={{ padding: 24, gap: 16 }}>
      <T v="title">settings</T>
      <Button label="Back" kind="outline" onPress={() => router.back()} />
    </Screen>
  )
}
