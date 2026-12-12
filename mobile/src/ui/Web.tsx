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
  /**
   * Which addresses may load inside the web view. An iPhone asks this of every frame, not only of the page, and by
   * default lets only http and https through: a frame with an address of its own kind (about:srcdoc, about:blank)
   * is then refused and handed to the phone to open, which it cannot.
   */
  originWhitelist?: string[]
  /** Answers whether the web view may go to this address itself. */
  onShouldStartLoadWithRequest?: (req: { url: string; /** On an iPhone, false for a frame inside the page. Android asks only about the page itself. */ isTopFrame?: boolean }) => boolean
  onError?: () => void
  /** Keeps cookies with the phone's other web views off: each is the app's own. */
  sharedCookiesEnabled?: boolean
  thirdPartyCookiesEnabled?: boolean
  javaScriptEnabled?: boolean
  domStorageEnabled?: boolean
  setSupportMultipleWindows?: boolean
  startInLoadingState?: boolean
}

/**
 * What may load inside one of the app's web views: web pages, and the frames a page builds for itself, which have
 * no web address (about:srcdoc, about:blank). Without the last an iPhone refuses them: the human check's box, for
 * one, never appears.
 */
export const FRAMES = ['https://*', 'http://*', 'about:*']

export const Web = NativeWebView as unknown as ComponentType<WebProps>
