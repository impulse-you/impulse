// A conversation on screen: the person's chat with Impulse, or a group. The newest message sits at the bottom
// above the composer, older ones load on scrolling up, and the screen stays at the newest unless the person has
// scrolled away, when a round arrow offers the way back. Under the person's newest message one small line says
// how far it got: Sending, Delivered, or Read with the time Impulse took it up. No ticks.
import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react'
import { ActivityIndicator, FlatList, KeyboardAvoidingView, Modal, Pressable, View, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native'
import { Image } from 'expo-image'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { ArrowDown, X } from 'lucide-react-native'
import { isVideo, timeLabel, type ChatFile, type ChatItem } from '@shared/chat'
import { openLink } from '../lib/open'
import { useChat } from '../lib/use-chat'
import { rowsOf, type Row } from './rows'
import type { Status } from './status'
import { F, useTheme } from '../theme'
import { Button, Round, T } from '../ui/kit'
import { Bubble } from './Bubble'
import { Composer } from './Composer'
import { Dots } from './Working'

/** The line under the person's newest message. A message that failed says so on the bubble itself. */
export function StatusLine({ status }: { status: Status }) {
  if (status.kind === 'failed') return null
  return (
    <T v="fine" tone="soft" style={{ alignSelf: 'flex-end', marginTop: 5, marginRight: 22 }}>
      {status.kind === 'read' ? (
        <>
          <T v="fine" tone="soft" style={{ fontFamily: F.semi }}>Read</T>
          {status.at ? ` ${timeLabel(status.at).toLowerCase()}` : ''}
        </>
      ) : status.kind === 'sending' ? 'Sending' : 'Delivered'}
    </T>
  )
}

export interface ConversationProps {
  thread: string
  /** What floats over the top of the conversation (the three round buttons), given whether Impulse is working. */
  top: (o: { busy: boolean; title?: string | undefined }) => ReactNode
  /** How much room the floating top takes, so the oldest message can scroll clear of it. */
  topHeight: number
  /** What the composer shows in place of Send while nothing is typed. */
  composerExtra?: (chat: ReturnType<typeof useChat>) => ReactNode
  onLongPress?: (item: ChatItem, chat: ReturnType<typeof useChat>) => void
  /** A bar above the composer's field, and what to send with the next message (a reply). */
  composerAbove?: ReactNode
  replyTo?: { id: string; text: string; from: string } | undefined
  onSent?: () => void
}

export function Conversation({ thread, top, topHeight, composerExtra, onLongPress, composerAbove, replyTo, onSent }: ConversationProps) {
  const { c } = useTheme()
  const insets = useSafeAreaInsets()
  const chat = useChat(thread)
  const list = useRef<FlatList<Row>>(null)
  const [away, setAway] = useState(false)
  const [viewing, setViewing] = useState<ChatFile>()
  const rows = useMemo(() => rowsOf(chat.items, chat.pending, chat.busy).reverse(), [chat.items, chat.pending, chat.busy])
  const names = useMemo(() => new Map((chat.info?.members ?? []).map((m) => [m.id, m.name])), [chat.info])

  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => setAway(e.nativeEvent.contentOffset.y > 320), [])
  const toNewest = useCallback(() => list.current?.scrollToOffset({ offset: 0, animated: true }), [])
  const onImage = useCallback((f: ChatFile) => (isVideo(f) ? openLink(f.url) : setViewing(f)), [])

  const send = (text: string) => {
    chat.send({ kind: 'text', text, ...(replyTo ? { replyTo } : {}), body: { text, ...(replyTo ? { replyTo: replyTo.id } : {}) } })
    onSent?.()
    toNewest()
  }

  const empty = chat.loaded && !rows.length
  return (
    <KeyboardAvoidingView behavior="padding" style={{ flex: 1, backgroundColor: c.paper }}>
      <View style={{ flex: 1 }}>
        {!chat.loaded && chat.error ? (
          <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 16 }}>
            <T tone="soft" style={{ textAlign: 'center' }}>{chat.error}</T>
            <Button label="Try again" kind="outline" size="md" onPress={() => void chat.refresh()} />
          </View>
        ) : !chat.loaded ? (
          <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
            <ActivityIndicator color={c.inkFaint} />
          </View>
        ) : (
          <FlatList
            ref={list}
            data={rows}
            inverted
            keyExtractor={(r) => r.key}
            onScroll={onScroll}
            scrollEventThrottle={64}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="interactive"
            onEndReached={() => void chat.loadOlder()}
            onEndReachedThreshold={0.6}
            contentContainerStyle={{ paddingTop: 12, paddingBottom: topHeight + insets.top + 8, flexGrow: 1, justifyContent: 'flex-end' }}
            ListHeaderComponent={chat.busy ? <Dots /> : undefined}
            ListFooterComponent={chat.more ? <ActivityIndicator color={c.inkFaint} style={{ marginVertical: 16 }} /> : undefined}
            ListEmptyComponent={empty ? <T tone="faint" style={{ textAlign: 'center', padding: 32, transform: [{ scaleY: -1 }] }}>Say hello to get started.</T> : undefined}
            renderItem={({ item: r }) =>
              r.k === 'day' ? (
                <T v="fine" tone="faint" style={{ textAlign: 'center', marginTop: 22, marginBottom: 4 }}>{r.label}</T>
              ) : (
                <View>
                  <Bubble
                    item={r.item}
                    first={r.first}
                    label={r.label}
                    sender={r.item.from !== 'me' && r.item.from !== 'impulse' ? (names.get(r.item.from) ?? 'Someone') : chat.info?.isGroup && r.item.from === 'impulse' ? 'Impulse' : undefined}
                    failed={r.failed}
                    onLink={openLink}
                    onImage={onImage}
                    onRetry={() => r.item.cid && chat.retry(r.item.cid)}
                    {...(onLongPress ? { onLongPress: (i: ChatItem) => onLongPress(i, chat) } : {})}
                  />
                  {r.status ? <StatusLine status={r.status} /> : null}
                </View>
              )
            }
          />
        )}
        {top({ busy: chat.busy, title: chat.info?.title })}
        {away ? (
          <Round label="Go to the newest message" onPress={toNewest} style={{ position: 'absolute', right: 16, bottom: 12 }}>
            <ArrowDown size={20} color={c.ink} />
          </Round>
        ) : null}
      </View>
      {chat.loaded && chat.error ? <T v="fine" tone="faint" style={{ textAlign: 'center', paddingBottom: 6 }}>{chat.error}</T> : null}
      <View style={{ paddingBottom: insets.bottom }}>
        <Composer thread={thread} onSend={send} extra={composerExtra?.(chat)} above={composerAbove} />
      </View>
      <Modal visible={!!viewing} transparent animationType="fade" onRequestClose={() => setViewing(undefined)} statusBarTranslucent navigationBarTranslucent>
        <Pressable accessibilityLabel="Close picture" onPress={() => setViewing(undefined)} style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.94)', justifyContent: 'center' }}>
          {viewing ? <Image source={{ uri: viewing.url }} style={{ width: '100%', height: '80%' }} contentFit="contain" /> : null}
          <Round label="Close" onPress={() => setViewing(undefined)} style={{ position: 'absolute', top: insets.top + 12, left: 16 }}>
            <X size={20} color={c.ink} />
          </Round>
        </Pressable>
      </Modal>
    </KeyboardAvoidingView>
  )
}
