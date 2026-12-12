// One of Impulse's own pages, opened inside the app: a vault form, a private file, a settings page that has no
// screen here yet. The page needs the person signed in on the web, so the first request carries the app's bearer
// token to /api/session/web, which gives this web view a session of an hour and goes on to the page
// (src/web/applink.ts). The web view is the app's own and has no bridge into it: the page can show itself and
// nothing more. An address on any other site leaves for the phone's browser.
import { useRef, useState } from 'react'
import { ActivityIndicator, Linking, View } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import { X } from 'lucide-react-native'
import { currentToken } from '@/lib/api'
import { API } from '@/lib/config'
import { Round, Screen, T } from '@/ui/kit'
import { FRAMES, Web, type WebHandle } from '@/ui/Web'
import { filePlace } from '@/lib/links'
import { filesUrl } from '@/lib/places'
import { F, useTheme } from '@/theme'

export default function WebPage() {
  const { c } = useTheme()
  const { to } = useLocalSearchParams<{ to: string }>()
  const web = useRef<WebHandle>(null)
  const [title, setTitle] = useState('')
  const [loading, setLoading] = useState(true)
  const token = currentToken()
  const origin = new URL(API).origin
  return (
    <Screen edges={['top']}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, height: 60 }}>
        <Round label="Close" onPress={() => router.back()}>
          <X size={20} color={c.ink} />
        </Round>
        <T numberOfLines={1} style={{ flex: 1, fontFamily: F.medium }}>{title && title !== 'Impulse' ? title : ''}</T>
        {loading ? <ActivityIndicator color={c.inkFaint} /> : null}
      </View>
      {token && to ? (
        <Web
          ref={web}
          source={{ uri: `${API}/api/session/web?to=${encodeURIComponent(to)}`, headers: { authorization: `Bearer ${token}` } }}
          style={{ flex: 1, backgroundColor: c.paper }}
          javaScriptEnabled
          domStorageEnabled
          setSupportMultipleWindows={false}
          onNavigationStateChange={(nav) => {
            setTitle(nav.title)
            setLoading(nav.loading)
          }}
          originWhitelist={FRAMES}
          onShouldStartLoadWithRequest={(req) => {
            // Only Impulse's own pages are shown here. Anything else is not ours to hold in the app. A frame inside
            // one of those pages is the page's own business (an iPhone asks about each): it loads where it is.
            if (req.isTopFrame === false) return true
            if (req.url.startsWith(`${origin}/`) || req.url === origin || req.url.startsWith('about:')) return true
            // A file Impulse made is on Impulse's files address, which is Impulse's own too.
            if (filePlace(req.url, filesUrl())) return true
            void Linking.openURL(req.url).catch(() => undefined)
            return false
          }}
          onError={() => setLoading(false)}
        />
      ) : null}
    </Screen>
  )
}
