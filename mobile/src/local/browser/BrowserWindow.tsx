// The browser Impulse works in, on screen while a task uses it, never hidden. Small in the corner over the chat, so
// the person sees it working while they keep talking; a tap opens it full screen to watch, and "Take over" hands the
// page to them (to sign in, to pass a human check), with "Hand back" to let Impulse carry on. The same web view is
// kept through all three, so the page and its logins are never lost between them.
import { useEffect, useRef, useSyncExternalStore } from 'react'
import { BackHandler, Pressable, View, useWindowDimensions, type StyleProp, type ViewStyle } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { WebView as NativeWebView } from 'react-native-webview'
import { Hand, Maximize2, Minimize2 } from 'lucide-react-native'
import { RADIUS } from '@shared/tokens'
import { emitLive } from '@/lib/live'
import { FRAMES } from '@/ui/Web'
import { Button, T } from '@/ui/kit'
import { F, ring, useTheme } from '@/theme'
import { attach, browserView, onLoaded, onPageMessage, setView, watchView } from './driver'
import { BROWSER_WORDS } from '@shared/ondevice'

type Handle = { injectJavaScript(js: string): void }
type Props = {
  ref?: (h: Handle | null) => void
  source: { uri: string }
  style?: StyleProp<ViewStyle>
  onMessage?: (e: { nativeEvent: { data: string } }) => void
  onLoadEnd?: (e: { nativeEvent: { url: string } }) => void
  originWhitelist?: string[]
  javaScriptEnabled?: boolean
  domStorageEnabled?: boolean
  setSupportMultipleWindows?: boolean
  pointerEvents?: 'none' | 'auto'
  sharedCookiesEnabled?: boolean
  thirdPartyCookiesEnabled?: boolean
}
const WebView = NativeWebView as unknown as React.ComponentType<Props>

export function BrowserWindow() {
  const { c, dark } = useTheme()
  const insets = useSafeAreaInsets()
  const screen = useWindowDimensions()
  const view = useSyncExternalStore(watchView, browserView, browserView)
  const handle = useRef<Handle | null>(null)
  const src = useRef({ uri: 'about:blank' })

  useEffect(() => {
    if (view.mode === 'off') return
    attach({
      inject: (js) => handle.current?.injectJavaScript(js),
      // A new address is set by script, so the web view keeps its history and the person's logins.
      load: (url) => handle.current?.injectJavaScript(`location.href = ${JSON.stringify(url)}; true;`),
    })
    return () => attach(undefined)
  }, [view.mode])

  useEffect(() => {
    if (view.mode !== 'full') return
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setView({ ...view, mode: 'mini', takenOver: false })
      return true
    })
    return () => sub.remove()
  }, [view])

  if (view.mode === 'off') return null
  const full = view.mode === 'full'
  const miniW = 116
  const scale = miniW / screen.width
  const frame: StyleProp<ViewStyle> = full
    ? { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, backgroundColor: c.paper, paddingTop: insets.top, zIndex: 20 }
    : [{ position: 'absolute', right: 12, top: insets.top + 72, width: miniW, height: screen.height * scale, borderRadius: RADIUS.card, overflow: 'hidden', backgroundColor: c.surface, zIndex: 20 }, ring(c, dark)]
  return (
    <View style={frame} pointerEvents="box-none">
      {full ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, height: 56 }}>
          <Pressable accessibilityRole="button" accessibilityLabel={BROWSER_WORDS.small} onPress={() => setView({ ...view, mode: 'mini', takenOver: false })} hitSlop={12}>
            <Minimize2 size={20} color={c.ink} />
          </Pressable>
          <T numberOfLines={1} style={{ flex: 1, fontFamily: F.medium }}>{view.takenOver ? BROWSER_WORDS.yours : view.title}</T>
          <Button
            label={view.takenOver ? BROWSER_WORDS.handBack : BROWSER_WORDS.takeOver}
            size="sm"
            kind={view.takenOver ? 'ink' : 'outline'}
            icon={view.takenOver ? undefined : <Hand size={16} color={c.ink} />}
            onPress={() => {
              setView({ ...view, takenOver: !view.takenOver })
              emitLive({ t: 'list' })
            }}
          />
        </View>
      ) : null}
      <View style={full ? { flex: 1 } : { width: screen.width, height: screen.height, transform: [{ scale }], transformOrigin: 'top left' }} pointerEvents={full && view.takenOver ? 'auto' : 'none'}>
        <WebView
          ref={(h) => void (handle.current = h)}
          source={src.current}
          style={{ flex: 1, backgroundColor: c.paper }}
          javaScriptEnabled
          domStorageEnabled
          setSupportMultipleWindows={false}
          originWhitelist={FRAMES}
          onMessage={(e) => onPageMessage(e.nativeEvent.data)}
          onLoadEnd={(e) => onLoaded(e.nativeEvent.url)}
        />
      </View>
      {!full ? <Pressable accessibilityRole="button" accessibilityLabel={BROWSER_WORDS.open(view.title)} onPress={() => setView({ ...view, mode: 'full' })} style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, alignItems: 'flex-end', justifyContent: 'flex-start', padding: 6 }}><Maximize2 size={14} color={c.inkSoft} /></Pressable> : null}
    </View>
  )
}
