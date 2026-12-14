// A conversation on screen: the person's chat with Impulse, or a group. The newest message sits at the bottom
// above the composer, older ones load on scrolling up, and the screen stays at the newest unless the person has
// scrolled away, when a round arrow offers the way back. Under the person's newest message one small line says
// how far it got: Sending, Delivered, or Read with the time Impulse took it up. No ticks.
import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react'
import { ActivityIndicator, FlatList, Modal, Pressable, Share, View, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native'
import { KeyboardAvoidingView } from 'react-native-keyboard-controller'
import { Image } from 'expo-image'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import * as Clipboard from 'expo-clipboard'
import { ArrowDown, ChevronRight, MessageSquare, X } from 'lucide-react-native'
import { router } from 'expo-router'
import { isVideo, topicLabel, TOPIC_WORDS, type ChatFile, type ChatItem, type ChatTopic } from '@shared/chat'
import { labelOf } from '@shared/label'
import { reason } from '../lib/api'
import { ready, type Picked } from '../lib/attach'
import { sizeOf, upload } from '../lib/upload'
import { openLink } from '../lib/open'
import { useChat, type ThreadInfo } from '../lib/use-chat'
import { rowsOf, type Row } from './rows'
import { readWords, type Status } from './status'
import { F, useTheme } from '../theme'
import { Button, Round, T } from '../ui/kit'
import { Bubble } from './Bubble'
import { Composer, type VoiceNote } from './Composer'
import { MessageMenu } from './MessageMenu'
import { actionsFor, type Rect, type Where } from './menu-rules'
import { SwipeReply } from './SwipeReply'
import { keepRoot, rootOf } from './roots'
import { Dots } from './Working'
import { RADIUS } from '@shared/tokens'
import { canListen } from '../local/voice/recorder'

/** The line under the person's newest message. A message that failed says so on the bubble itself. */
export function StatusLine({ status }: { status: Status }) {
  if (status.kind === 'failed') return null
  return (
    <T v="fine" tone="soft" style={{ alignSelf: 'flex-end', marginTop: 4, marginRight: 24 }}>
      {status.kind === 'read' ? (
        <>
          <T v="fine" tone="soft" style={{ fontFamily: F.semi }}>Read</T>
          {status.at ? ` ${readWords(status.at)}` : ''}
        </>
      ) : status.kind === 'sending' ? 'Sending' : 'Delivered'}
    </T>
  )
}

/** Opens a thread of the person's own chat, over the chat. */
export const openTopic = (id: string) => router.push({ pathname: '/topic/[id]', params: { id } })

/**
 * Replying to a message opens its thread at once, as in Instinct's app: the thread it is in, or a new one showing the
 * message alone with "Reply in thread", made by the server when the first message is sent there. The keyboard opens.
 */
export function startTopic(item: ChatItem) {
  if (item.topic) return void router.push({ pathname: '/topic/[id]', params: { id: item.topic.id, reply: '1' } })
  keepRoot(item)
  router.push({ pathname: '/topic/[id]', params: { id: 'new', on: item.id, reply: '1' } })
}

/** The line under a run of a thread's messages: its name or how many messages it has, and a tap opens it. */
function RunLine({ topic, words, mine, status }: { topic: ChatTopic; words: string; mine: boolean; status?: Status | undefined }) {
  const { c } = useTheme()
  // As Instinct's app: one line, "2 messages · Read 8:11 pm ›", when the run ends with the person's newest message.
  const how = status && status.kind !== 'failed' ? status : undefined
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`Open thread, ${words}`} onPress={() => openTopic(topic.id)} hitSlop={8} style={{ flexDirection: 'row', alignItems: 'center', gap: 2, alignSelf: mine || how ? 'flex-end' : 'flex-start', maxWidth: '84%', marginTop: 4, marginHorizontal: 24 }}>
      <T v="fine" tone="soft" numberOfLines={1} style={{ flexShrink: 1 }}>
        {words}
        {how ? (
          <>
            {' · '}
            {how.kind === 'read' ? (
              <>
                <T v="fine" tone="soft" style={{ fontFamily: F.semi }}>Read</T>
                {how.at ? ` ${readWords(how.at)}` : ''}
              </>
            ) : how.kind === 'sending' ? 'Sending' : 'Delivered'}
          </>
        ) : null}
      </T>
      <ChevronRight size={14} color={c.inkSoft} />
    </Pressable>
  )
}

export interface ConversationProps {
  thread: string
  /** One thread of the person's own chat, shown alone, and what closes it. */
  topic?: { /** Unset until the server has made the thread, which is then started on `on`. */ id?: string | undefined; on?: string | undefined; onClose: () => void; /** The server made the thread: its id. */ onMade?: (id: string) => void; /** Open with the keyboard up (a reply was started). */ focus?: boolean } | undefined
  /** What floats over the top of the conversation (the round buttons), given whether Impulse is working. */
  top: (o: { busy: boolean; title?: string | undefined; info?: ThreadInfo | undefined; refresh: () => void }) => ReactNode
  /** How much room the floating top takes, so the oldest message can scroll clear of it. */
  topHeight: number
}

export function Conversation({ thread, topic, top, topHeight }: ConversationProps) {
  const { c } = useTheme()
  const insets = useSafeAreaInsets()
  const where: Where = topic ? 'topic' : thread === 'impulse' ? 'chat' : 'group'
  // A thread not made yet shows the message it starts on, and its first message makes it (lib/use-chat.ts).
  const chat = useChat(thread, topic?.id, topic?.onMade, topic && !topic.id && topic.on ? { on: topic.on, root: rootOf(topic.on) } : undefined)
  const list = useRef<FlatList<Row>>(null)
  const [away, setAway] = useState(false)
  const [viewing, setViewing] = useState<ChatFile>()
  /** The message a long press is about, and the one the next message answers. */
  const [pressed, setPressed] = useState<ChatItem>()
  // Where the pressed message is on the screen, so the menu draws it again in place over the dim.
  const [pressedAt, setPressedAt] = useState<Rect>()
  // The message the next one answers: in the person's own chat a thread is started on it, in a group it is quoted.
  const [replyTo, setReplyTo] = useState<{ id: string; text: string; from: string }>()
  const rows = useMemo(() => rowsOf(chat.items, chat.pending, chat.busy, undefined, undefined, where === 'chat').reverse(), [chat.items, chat.pending, chat.busy, where])
  // What the chip over the field says inside a thread: its name, or how many messages it has.
  const shownTopic = useMemo(() => chat.items.find((i) => i.topic)?.topic, [chat.items])

  const names = useMemo(() => new Map((chat.info?.members ?? []).map((m) => [m.id, m.name])), [chat.info])

  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => setAway(e.nativeEvent.contentOffset.y > 320), [])
  const toNewest = useCallback(() => list.current?.scrollToOffset({ offset: 0, animated: true }), [])
  const onImage = useCallback((f: ChatFile) => (isVideo(f) ? openLink(f.url) : setViewing(f)), [])

  const quoting = where === 'group'
  // What the server is told of the message answered: in a group the quoted line. A thread is named by the chat hook.
  const answer = (on: { id: string } | undefined) => (on && quoting ? { replyTo: on.id } : {})
  // Starting a reply also puts the cursor in the field, so the keyboard is up as soon as the swipe or the menu ends.
  const [focusTick, setFocusTick] = useState(topic?.focus ? 1 : 0)
  // In the person's own chat a reply opens the message's thread; in a group it is quoted over the field.
  const reply = (item: ChatItem) => (where === 'chat' ? startTopic(item) : (setReplyTo({ id: item.id, text: labelOf(item) || 'Message', from: item.from }), setFocusTick((n) => n + 1)))

  const send = (text: string, picked: Picked[]) => {
    const answering = replyTo
    setReplyTo(undefined)
    toNewest()
    if (!picked.length) return void chat.send({ kind: 'text', text, ...(answering && quoting ? { replyTo: answering } : {}), body: { text, ...answer(answering) } })
    // With something attached the message is shown at once from the phone's own copies. Each item is made ready
    // and goes up in turn, and the message is then sent naming what went up, the words as its caption.
    const shown = picked.map((p) => ({ url: p.uri, mime: p.mime, name: p.name, ...(p.size ? { size: p.size } : {}), ...(p.w && p.h ? { w: p.w, h: p.h } : {}), ...(p.seconds ? { seconds: p.seconds } : {}), ...(p.kind === 'file' ? { doc: true } : {}) }))
    chat.sendWith({ kind: 'text', text, files: shown, ...(answering && quoting ? { replyTo: answering } : {}) }, async (progress) => {
      const files: Array<Record<string, unknown>> = []
      for (const [i, p] of picked.entries()) {
        const r = await ready(p)
        const up = await upload(r.uri, r.mime, r.name, (done) => progress((i + done) / picked.length))
        const poster = r.poster ? await upload(r.poster.uri, r.poster.mime, r.poster.name).then((x) => x.key).catch(() => undefined) : undefined
        files.push({ key: up.key, mime: r.mime, name: r.name, ...(r.size ? { size: r.size } : {}), ...(r.w && r.h ? { w: r.w, h: r.h } : {}), ...(r.thumb ? { thumb: r.thumb } : {}), ...(r.seconds ? { seconds: r.seconds } : {}), ...(r.doc ? { doc: true } : {}), ...(poster ? { poster } : {}) })
      }
      return { text, files, ...answer(answering) }
    })
  }
  // A voice note is shown at once, from the phone's own copy, while it goes up. It is then sent naming what went
  // up, with its shape and length for its pill.
  const sendVoice = (note: VoiceNote) => {
    const answering = replyTo
    setReplyTo(undefined)
    const wav = /\.wav$/i.test(note.uri)
    const mime = wav ? 'audio/wav' : 'audio/mp4'
    const name = wav ? 'voice.wav' : 'voice.m4a'
    const audio = { url: note.uri, mime, name, size: sizeOf(note.uri), waveform: note.waveform, seconds: note.seconds }
    chat.sendWith({ kind: 'voice', text: note.transcript ?? '', audio, ...(answering && quoting ? { replyTo: answering } : {}) }, async () => {
      const up = await upload(note.uri, mime, name)
      return { voice: { key: up.key, mime, waveform: note.waveform, seconds: note.seconds }, text: note.transcript ?? '', ...answer(answering) }
    })
    toNewest()
  }
  const who = (from: string) => (from === 'me' ? 'You' : from === 'impulse' ? 'Impulse' : (names.get(from) ?? 'Someone'))

  const empty = chat.loaded && !rows.length
  return (
    // The chat reaches the foot of the screen and keeps the home bar's room under the field itself, so the keyboard's
    // height less that room is all it rises by: the field then sits on the keyboard, moving with it frame by frame.
    <KeyboardAvoidingView behavior="padding" keyboardVerticalOffset={-insets.bottom} style={{ flex: 1, backgroundColor: c.paper }}>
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
            extraData={pressed?.id}
            renderItem={({ item: r }) =>
              r.k === 'time' ? (
                <T v="fine" tone="faint" style={{ textAlign: 'center', marginTop: 24, marginBottom: 4 }}>
                  <T v="fine" tone="soft" style={{ fontFamily: F.semi }}>{r.day}</T> {r.time}
                </T>
              ) : (
                // The pressed message is drawn again over the dim by its menu, sometimes moved to fit: the one in the list
                // is hidden meanwhile, so it is never seen twice.
                <View style={{ opacity: pressed?.id === r.item.id ? 0 : 1 }}>
                  <SwipeReply enabled={!!actionsFor(r.item, where)?.reply} onReply={() => reply(r.item)}>
                  <Bubble
                    item={r.item}
                    first={r.first}
                    label={r.label}
                    sender={r.item.from !== 'me' && r.item.from !== 'impulse' ? (names.get(r.item.from) ?? 'Someone') : chat.info?.isGroup && r.item.from === 'impulse' ? 'Impulse' : undefined}
                    replyFrom={r.item.reply ? who(r.item.reply.from) : undefined}
                    failed={r.failed}
                    progress={r.progress}
                    onLink={openLink}
                    onImage={onImage}
                    onRetry={() => r.item.cid && chat.retry(r.item.cid)}
                    onLongPress={(held, at) => (setPressedAt(at), setPressed(held))}
                  />
                  </SwipeReply>
                  {r.run && r.status && r.status.kind !== 'failed' ? (
                    // The person's newest message ends a thread's run: one line says both, and opens the thread.
                    <RunLine topic={r.run.topic} words={r.run.words} mine status={r.status} />
                  ) : (
                    <>
                      {r.run ? <RunLine topic={r.run.topic} words={r.run.words} mine={r.item.from === 'me'} /> : null}
                      {r.status ? <StatusLine status={r.status} /> : null}
                    </>
                  )}
                </View>
              )
            }
          />
        )}
        {top({ busy: chat.busy, title: chat.info?.title, info: chat.info, refresh: () => void chat.refresh().catch(() => undefined) })}
        {away ? (
          <Round label="Go to the newest message" onPress={toNewest} style={{ position: 'absolute', right: 16, bottom: 12 }}>
            <ArrowDown size={20} color={c.ink} />
          </Round>
        ) : null}
      </View>
      {chat.loaded && chat.error ? <T v="fine" tone="faint" style={{ textAlign: 'center', paddingBottom: 8, paddingHorizontal: 24 }}>{chat.error}</T> : null}
      {/* The home bar's room under the field. With the keyboard up it is taken out of what the view rises by. */}
      <View style={{ paddingBottom: insets.bottom }}>
        <Composer
          // A thread keeps a draft of its own.
          thread={topic ? `${thread}:topic:${topic.id ?? `new:${topic.on}`}` : thread}
          focus={focusTick}
          onSend={send}
          onVoice={canListen() ? sendVoice : undefined}
          above={
            topic ? (
              // Inside a thread: its name, or how many messages it has, and the way back to the chat.
              <Chip words={shownTopic ? (topicLabel(shownTopic) ?? TOPIC_WORDS.reply) : TOPIC_WORDS.reply} close={TOPIC_WORDS.close} onClose={topic.onClose} />
            ) : replyTo && !quoting ? (
              <Chip words={TOPIC_WORDS.reply} close="Do not reply" onClose={() => setReplyTo(undefined)} />
            ) : replyTo ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingLeft: 20, paddingRight: 12, paddingTop: 12 }}>
                <View style={{ flex: 1, borderLeftWidth: 2, borderLeftColor: c.ink, paddingLeft: 12 }}>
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
        at={pressedAt}
        bubble={pressed ? <Bubble bare first={false} item={pressed} replyFrom={pressed.reply ? who(pressed.reply.from) : undefined} onLink={() => undefined} onImage={() => undefined} /> : null}
        onShare={() => {
          if (pressed?.text) void Share.share({ message: pressed.text }).catch(() => undefined)
          setPressed(undefined)
        }}
        onClose={() => setPressed(undefined)}
        onReact={(emoji) => {
          if (pressed) void chat.react(pressed.id, emoji)
          setPressed(undefined)
        }}
        where={where}
        onReply={() => {
          if (pressed) reply(pressed)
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

/**
 * The chip over the field, as Instinct's app has it: a tinted strip inside the composer with a speech bubble, "Reply
 * in thread" or inside a thread its name, and a cross.
 */
function Chip({ words, close, onClose }: { words: string; close: string; onClose: () => void }) {
  const { c } = useTheme()
  return (
    // 8 in from the composer's edge, with its corners the composer's 28 less those 8, so the two curves run together.
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 8, marginTop: 8, paddingLeft: 12, paddingRight: 4, minHeight: 40, borderRadius: RADIUS.round, backgroundColor: c.mist }}>
      <MessageSquare size={16} color={c.inkSoft} />
      <T v="small" tone="soft" style={{ flex: 1, fontFamily: F.medium }} numberOfLines={1}>{words}</T>
      <Pressable accessibilityRole="button" accessibilityLabel={close} onPress={onClose} hitSlop={10} style={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center' }}>
        <X size={16} color={c.inkSoft} />
      </Pressable>
    </View>
  )
}
