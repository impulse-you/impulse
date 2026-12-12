// A web view, with the handful of settings the app uses. react-native-webview's own types are written against
// React Native's older type definitions and do not line up with the ones this version ships (its props come out
// as "never"), so the component is given the shape the app relies on here, in one place.
import type { ComponentType, Ref } from 'react'
import type { StyleProp, ViewStyle } from 'react-native'
import { WebView as NativeWebView } from 'react-native-webview'

export interface WebHandle { reload(): void; goBack(): void; stopLoading(): void }
export interface WebNav { url: string; canGoBack: boolean; loading: boolean; title: string }
export interface WebProps {
  ref?: Ref<WebHandle>
  source: { uri: string; headers?: Record<string, string> }
  style?: StyleProp<ViewStyle>
  scrollEnabled?: boolean
  overScrollMode?: 'always' | 'content' | 'never'
  onMessage?: (e: { nativeEvent: { data: string } }) => void
  onNavigationStateChange?: (nav: WebNav) => void
  /** Answers whether the web view may go to this address itself. */
  onShouldStartLoadWithRequest?: (req: { url: string }) => boolean
  onError?: () => void
  /** Keeps cookies with the phone's other web views off: each is the app's own. */
  sharedCookiesEnabled?: boolean
  thirdPartyCookiesEnabled?: boolean
  javaScriptEnabled?: boolean
  domStorageEnabled?: boolean
  setSupportMultipleWindows?: boolean
  startInLoadingState?: boolean
}

export const Web = NativeWebView as unknown as ComponentType<WebProps>
