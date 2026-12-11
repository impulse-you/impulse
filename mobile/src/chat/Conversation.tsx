// A conversation on screen: the person's chat with Impulse, or a group. The newest message sits at the bottom
// above the composer, older ones load on scrolling up, and the screen stays at the newest unless the person has
// scrolled away, when a round arrow offers the way back. Under the person's newest message one small line says
// how far it got: Sending, Delivered, or Read with the time Impulse took it up. No ticks.
import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react'
import { ActivityIndicator, FlatList, KeyboardAvoidingView, Modal, Pressable, View, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native'
import { Image } from 'expo-image'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import * as Clipboard from 'expo-clipboard'
import { ArrowDown, X } from 'lucide-react-native'
import { isVideo, timeLabel, type ChatFile, type ChatItem } from '@shared/chat'
import { labelOf } from '@shared/label'
import { reason } from '../lib/api'
import { upload } from '../lib/upload'
import { openLink } from '../lib/open'
import { useChat } from '../lib/use-chat'
import { rowsOf, type Row } from './rows'
import type { Status } from './status'
import { F, useTheme } from '../theme'
import { Button, Round, T } from '../ui/kit'
import { Bubble } from './Bubble'
import { Composer, type VoiceNote } from './Composer'
import { MessageMenu } from './MessageMenu'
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
  /** What floats over the top of the conversation (the round buttons), given whether Impulse is working. */
  top: (o: { busy: boolean; title?: string | undefined }) => ReactNode
  /** How much room the floating top takes, so the oldest message can scroll clear of it. */
  topHeight: number
}

export function Conversation({ thread, top, topHeight }: ConversationProps) {
  const { c } = useTheme()
  const insets = useSafeAreaInsets()
  const chat = useChat(thread)
  const list = useRef<FlatList<Row>>(null)
  const [away, setAway] = useState(false)
  const [viewing, setViewing] = useState<ChatFile>()
  /** The message a long press is about, and the one the next message answers. */
  const [pressed, setPressed] = useState<ChatItem>()
  const [replyTo, setReplyTo] = useState<{ id: string; text: string; from: string }>()
  const [voiceError, setVoiceError] = useState<string>()
  const rows = useMemo(() => rowsOf(chat.items, chat.pending, chat.busy).reverse(), [chat.items, chat.pending, chat.busy])
  const names = useMemo(() => new Map((chat.info?.members ?? []).map((m) => [m.id, m.name])), [chat.info])

  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => setAway(e.nativeEvent.contentOffset.y > 320), [])
  const toNewest = useCallback(() => list.current?.scrollToOffset({ offset: 0, animated: true }), [])
  const onImage = useCallback((f: ChatFile) => (isVideo(f) ? openLink(f.url) : setViewing(f)), [])

  const send = (text: string) => {
    chat.send({ kind: 'text', text, ...(replyTo ? { replyTo } : {}), body: { text, ...(replyTo ? { replyTo: replyTo.id } : {}) } })
    setReplyTo(undefined)
    toNewest()
  }
  // A voice note goes up first, then is sent naming what went up, with its shape and length for its bubble.
  const sendVoice = async (note: VoiceNote) => {
    setVoiceError(undefined)
    const answering = replyTo
    setReplyTo(undefined)
    try {
      const up = await upload(note.uri, 'audio/mp4', 'voice.m4a')
      const audio = { url: up.url, mime: 'audio/mp4', waveform: note.waveform, seconds: note.seconds }
      chat.send({ kind: 'voice', text: '', audio, ...(answering ? { replyTo: answering } : {}), body: { voice: { key: up.key, mime: 'audio/mp4', waveform: note.waveform, seconds: note.seconds }, ...(answering ? { replyTo: answering.id } : {}) } })
      toNewest()
    } catch (e) {
      setVoiceError(`Your voice note was not sent. ${reason(e)}`)
    }
  }
  const who = (from: string) => (from === 'me' ? 'You' : from === 'impulse' ? 'Impulse' : (names.get(from) ?? 'Someone'))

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
            // The list is drawn upside down, so its start is the bottom: a short conversation sits just above the
            // composer, as it does in a messenger, with nothing pushing it up.
            contentContainerStyle={{ paddingTop: 12, paddingBottom: topHeight + insets.top + 8, flexGrow: 1 }}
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
                    replyFrom={r.item.reply ? who(r.item.reply.from) : undefined}
                    failed={r.failed}
                    onLink={openLink}
                    onImage={onImage}
                    onRetry={() => r.item.cid && chat.retry(r.item.cid)}
                    onLongPress={setPressed}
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
      {voiceError || (chat.loaded && chat.error) ? <T v="fine" tone={voiceError ? 'bad' : 'faint'} style={{ textAlign: 'center', paddingBottom: 6, paddingHorizontal: 24 }}>{voiceError ?? chat.error}</T> : null}
      <View style={{ paddingBottom: insets.bottom }}>
        <Composer
          thread={thread}
          onSend={send}
          onVoice={(note) => void sendVoice(note)}
          above={
            replyTo ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 20, paddingRight: 10, paddingTop: 12 }}>
                <View style={{ flex: 1, borderLeftWidth: 2, borderLeftColor: c.ink, paddingLeft: 10 }}>
                  <T v="fine" style={{ fontFamily: F.medium }}>{who(replyTo.from)}</T>
                  <T v="small" tone="soft" numberOfLines={1}>{replyTo.text}</T>
                </View>
                <Pressable accessibilityRole="button" accessibilityLabel="Do not reply" onPress={() => setReplyTo(undefined)} hitSlop={10} style={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center' }}>
                  <X size={18} color={c.inkSoft} />
                </Pressable>
              </View>
            ) : undefined
          }
        />
      </View>
      <MessageMenu
        item={pressed}
        onClose={() => setPressed(undefined)}
        onReact={(emoji) => {
          if (pressed) void chat.react(pressed.id, emoji)
          setPressed(undefined)
        }}
        onReply={() => {
          if (pressed) setReplyTo({ id: pressed.id, text: labelOf(pressed) || 'Message', from: pressed.from })
          setPressed(undefined)
        }}
        onCopy={() => {
          if (pressed?.text) void Clipboard.setStringAsync(pressed.text)
          setPressed(undefined)
        }}
      />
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
