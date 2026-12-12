// A link to join a group chat. Joining is one call, and then the group's chat opens in place of this screen, so
// Back does not come back here.
import { useEffect, useState } from 'react'
import { ActivityIndicator, View } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import { useQueryClient } from '@tanstack/react-query'
import { api, reason } from '@/lib/api'
import { Button, Screen, T } from '@/ui/kit'
import { useTheme } from '@/theme'

export default function Join() {
  const { c } = useTheme()
  const { code } = useLocalSearchParams<{ code: string }>()
  const qc = useQueryClient()
  const [error, setError] = useState<string>()
  useEffect(() => {
    let live = true
    void api<{ id: string }>('/chat/join', { code })
      .then((g) => {
        if (!live) return
        void qc.invalidateQueries({ queryKey: ['chats'] })
        router.replace({ pathname: '/group/[id]', params: { id: g.id } })
      })
      .catch((e) => live && setError(reason(e)))
    return () => {
      live = false
    }
  }, [code, qc])
  return (
    <Screen>
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 16 }}>
        {error ? (
          <>
            <T tone="soft" style={{ textAlign: 'center' }}>{error}</T>
            <Button label="Go to your chat" kind="outline" size="md" onPress={() => router.dismissTo('/')} />
          </>
        ) : (
          <ActivityIndicator color={c.inkFaint} />
        )}
      </View>
    </Screen>
  )
}
