// The bar at the bottom of the chat (issue #242). Drawn in Impulse's look everywhere (Campfire's composer.css: one
// pill field with a hairline and a soft ring on focus, and a round green button that is the mic while the field is
// empty and Send once something is written), and arranged as WhatsApp arranges it on each platform: on an iPhone
// "+" left of the field, emoji inside it, then camera and mic; on Android emoji inside on the left, attach and
// camera inside on the right, the mic outside; on a computer "+" and emoji on the left. A reply shows above it.
//
// "+" works as it does in WhatsApp on a phone: nothing covers the conversation. A panel (Photos, Camera,
// Location, Document) rises under the bar where the keyboard would be, the conversation moves up with the bar
// and stays in view, and "+" becomes a keyboard key that puts the keyboard back. A tap on the conversation,
// a swipe down on the panel or the phone's Back puts it away. On a computer it is a small menu over the button.
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { hapticTap } from '@/lib/haptics'
import { handOff, useBackClose } from '@/lib/back'
import { api } from '@/lib/api'
import { habits } from '@/lib/habits'
import { keyboardRoom, keyboardSwap } from '@/lib/frame'
import { hostOf, typedLink, type TypedCard } from '@/lib/chat'
import { gesture } from '@/lib/gesture'
import { Camera, FileText, Image as ImageIcon, Keyboard, Link2, MapPin, Paperclip, Plus, Smile, X, MessageSquare } from 'lucide-react'
import { Recorder, type Recording } from '@/components/chat/voice'
import { AndroidSend, IosSend, MaterialSend, SymbolAdd, SymbolAttach, SymbolCamera } from '@/components/chat/wa-icons'
import { cn } from '@/lib/utils'

const coarseNow = () => typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches
const EMOJI = '😀 😃 😄 😁 😆 😅 😂 🤣 😊 😇 🙂 😉 😍 🥰 😘 😋 😜 🤪 🤗 🤭 🤔 🤨 😐 😑 😶 🙄 😏 😬 😌 😔 😪 😴 😷 🤒 🥵 🥶 😵 🤯 🥳 😎 🤓 😕 😟 🙁 😮 😲 😳 🥺 😢 😭 😱 😖 😣 😞 😓 😩 😫 😤 😡 😠 🤬 👍 👎 👌 ✌️ 🤞 🤟 🤘 🤙 👋 👏 🙌 🙏 🤝 💪 👀 🧠 ❤️ 🧡 💛 💚 💙 💜 🖤 🤍 💔 💯 ✨ 🔥 🎉 🎂 🎁 ✅ ❌ ⚠️ ❓ ❗ ⭐ 🌟 ☀️ 🌧️ ⛅ 🌙 ☕ 🍕 🍔 🍣 🍜 🥗 🍰 🍷 🍺 ✈️ 🚗 🚕 🚆 🏠 🏥 🏦 🛒 💳 💰 📅 ⏰ 📞 📧 📎 📄 📍 🎵 ⚽ 🏏'.split(' ')

/** What Document may pick on an iPhone: documents, not pictures, so Safari opens the file browser straight away. */
const DOCUMENTS = ['.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.pages', '.numbers', '.key', '.odt', '.ods', '.odp', '.rtf', '.txt', '.md', '.csv', '.tsv', '.json', '.xml', '.html', '.eml', '.ics', '.vcf', '.epub', '.zip', '.rar', '.7z', '.gz', '.tar', '.mp3', '.m4a', '.wav', '.aac', '.ogg', '.opus', '.flac', 'application/pdf', 'text/plain'].join(',')

export interface ReplyTo { id: string; text: string; from: string }

const isIos = () => habits() === 'ios'
let stepField: HTMLInputElement | undefined
/** A field nobody sees, there only to be stepped onto and off again (16 px, so the phone does not zoom). */
function capitalStep(): HTMLInputElement {
  if (!stepField) {
    stepField = document.createElement('input')
    stepField.tabIndex = -1
    stepField.setAttribute('aria-hidden', 'true')
    stepField.style.cssText = 'position:fixed;z-index:-1;bottom:1rem;left:0;width:1px;font-size:16px;opacity:0;pointer-events:none'
    document.body.appendChild(stepField)
  }
  return stepField
}

export function Composer(p: {
  reply?: ReplyTo
  /** The colour of the person being replied to, as their quotes show it. */
  replyColour?: string
  /** In place of who wrote it, what the strip says: "Reply in thread", or inside a thread its name. */
  replyTitle?: string
  /** What the strip's cross is called, when it does more than drop the reply (it closes a thread). */
  replyClose?: string
  names: (from: string) => string
  onCancelReply: () => void
  /** `card` is the link card shown above the field: kept, or taken off with ✕ (`off`). */
  onSend: (text: string, card?: { preview?: TypedCard; off?: boolean }) => void
  /** Files chosen to send. `document` is true when they came through Document: they go as they are, as files. */
  onFiles: (files: File[], document?: boolean) => void
  onLocation: () => void
  onVoice: (r: Recording) => void
  draftKey: string
  /** WhatsApp's iPhone layout. */
  ios?: boolean
  /** The keyboard is open. */
  keyboard?: boolean
  /** Lets the screen put the cursor in the field. */
  handle?: Ref<{ focus(): void; emoji(): void }>
}) {
  const [text, setText] = useState(() => {
    try {
      return localStorage.getItem(p.draftKey) ?? ''
    } catch {
      return ''
    }
  })
  const [emoji, setEmoji] = useState(false)
  const emojiPanel = useRef<HTMLDivElement>(null)
  const emojiToggle = useRef<HTMLButtonElement>(null)
  // On a computer the emoji pop-up closes on a click elsewhere or Esc, as WhatsApp Web's.
  useEffect(() => {
    if (!emoji || coarseNow()) return
    const down = (e: MouseEvent) => {
      const t = e.target as Node
      if (!emojiPanel.current?.contains(t) && !emojiToggle.current?.contains(t)) setEmoji(false)
    }
    const key = (e: KeyboardEvent) => e.key === 'Escape' && (e.stopPropagation(), setEmoji(false))
    document.addEventListener('mousedown', down)
    window.addEventListener('keydown', key, true)
    return () => (document.removeEventListener('mousedown', down), window.removeEventListener('keydown', key, true))
  }, [emoji])
  const [attach, setAttach] = useState(false)
  // WhatsApp's "Choose document": from files, or a photo or video sent as it is.
  const [recording, setRecording] = useState(false)
  const field = useRef<HTMLTextAreaElement>(null)
  // The link card while typing, as WhatsApp shows it above the field: asked for once the link is complete.
  const [settled, setSettled] = useState(false)
  const [card, setCard] = useState<{ url: string; preview?: TypedCard; off?: boolean }>()
  useEffect(() => {
    setSettled(false)
    const t = window.setTimeout(() => setSettled(true), 500)
    return () => window.clearTimeout(t)
  }, [text])
  const link = typedLink(text, settled)
  // The link as it is being typed (shown at once), and whether the person took the card off.
  const typing = /https?:\/\/[^\s]*/i.exec(text)?.[0]
  const [dismissed, setDismissed] = useState(false)
  useEffect(() => {
    if (!typing) setDismissed(false)
  }, [typing])
  const shown = card?.preview && card.url === link ? card.preview : undefined
  // When the card arrives no key was pressed, and an iPhone can leave the field's cursor drawn where it was
  // before the screen changed. Putting the cursor back where it is makes the phone draw it afresh.
  const strip = typing && !dismissed ? (shown ? 'card' : 'link') : ''
  useEffect(() => {
    const t = field.current
    if (!t || document.activeElement !== t) return
    const id = requestAnimationFrame(() => {
      if (document.activeElement !== t) return
      const [a, b, d] = [t.selectionStart, t.selectionEnd, t.selectionDirection ?? 'none']
      t.setSelectionRange(a, b, d)
    })
    return () => cancelAnimationFrame(id)
  }, [strip, shown?.image])
  useEffect(() => {
    if (!link) return void setCard(undefined)
    if (card?.url === link) return
    setCard({ url: link })
    let gone = false
    void api<{ preview: TypedCard | null }>('/chat/card', { url: link })
      .then((r) => !gone && setCard((c) => (c?.url === link ? { ...c, ...(r.preview ? { preview: r.preview } : {}) } : c)))
      .catch(() => {})
    return () => void (gone = true)
  }, [link]) // eslint-disable-line react-hooks/exhaustive-deps
  const docs = useRef<HTMLInputElement>(null)
  const media = useRef<HTMLInputElement>(null)
  const cameraInput = useRef<HTMLInputElement>(null)
  const heldFrom = useRef<number | undefined>(undefined)

  // A draft survives leaving the chat, as in WhatsApp.
  useEffect(() => {
    try {
      if (text) localStorage.setItem(p.draftKey, text)
      else localStorage.removeItem(p.draftKey)
    } catch {
      /* nowhere to keep it */
    }
  }, [text, p.draftKey])
  // The field grows with what is written, up to six lines.
  useEffect(() => {
    const f = field.current
    if (!f) return
    f.style.height = 'auto'
    f.style.height = `${Math.min(f.scrollHeight, 144)}px`
  }, [text])
  // Whoever opens a reply (a swipe, the menu) puts the cursor in the field inside their own touch, which is
  // what lets a phone open its keyboard.
  useImperativeHandle(p.handle, () => ({ focus: () => field.current?.focus({ preventScroll: true }), emoji: () => setEmoji(true) }), [])
  useEffect(() => {
    if (p.reply && !coarseNow()) field.current?.focus()
  }, [p.reply])

  // The emoji button, or the keyboard button while the emoji are open: that one brings the keyboard back in the
  // same tap (a phone raises it only for a focus made during a tap). It used to close the emoji and leave neither.
  // The two swap places in one step, the panel the keyboard's height, so nothing else on screen moves.
  const emojiOrKeyboard = () => {
    setAttach(false)
    if (emoji) {
      keyboardSwap(true)
      setEmoji(false)
      field.current?.focus({ preventScroll: true })
    } else {
      keyboardSwap(false)
      setEmoji(true)
      if (coarse) field.current?.blur()
    }
  }
  const send = () => {
    const t = text.trim()
    if (!t) return
    p.onSend(t, typedLink(t, true) ? (dismissed ? { off: true } : card?.preview && card.url === typedLink(t, true) ? { preview: card.preview } : undefined) : undefined)
    setDismissed(false)
    setText('')
    setCard(undefined)
    setEmoji(false)
    // On an iPhone the keyboard decides on a capital when the cursor arrives in a field, and emptying the field
    // does not ask it again: the next message would start in lower case. Stepping to a hidden field and straight
    // back, inside this same tap, asks it again while the keyboard stays where it is.
    if (isIos() && field.current && document.activeElement === field.current) {
      // Emptied in the page now (React's own update comes after this tap), so the keyboard sees an empty field.
      field.current.value = ''
      capitalStep().focus({ preventScroll: true })
    }
    field.current?.focus({ preventScroll: true })
  }
  const coarse = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches
  // The attach panel: Back puts it away, as does a touch anywhere outside the bar, or a swipe down on it.
  const root = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  useBackClose(attach, () => setAttach(false))
  // The emoji panel in the keyboard's place on a phone: Back closes it and stays in the chat, as it does the keyboard
  // (the owner, 2026-12-05: Android's Back left the chat with the emoji open).
  useBackClose(emoji && coarse, () => setEmoji(false))
  useEffect(() => {
    if (!attach) return
    const away = (e: PointerEvent) => !root.current?.contains(e.target as Node) && setAttach(false)
    document.addEventListener('pointerdown', away, true)
    const undo = panel.current ? gesture(panel.current, { axis: 'y', edge: 0, onEnd: (d) => d.dy > 24 && setAttach(false) }) : undefined
    return () => {
      document.removeEventListener('pointerdown', away, true)
      undo?.()
    }
  }, [attach])
  /** "+" opens the panel in the keyboard's place; as a keyboard key it brings the keyboard back, inside the same tap. */
  const toggleAttach = () => {
    setEmoji(false)
    if (attach) {
      setAttach(false)
      if (coarse) field.current?.focus({ preventScroll: true })
    } else {
      if (coarse) field.current?.blur()
      setAttach(true)
    }
  }
  const OPTIONS = [
    { label: 'Photos', icon: ImageIcon, on: () => pick(media.current) },
    { label: 'Camera', icon: Camera, on: () => pick(cameraInput.current) },
    // Once the panel has gone, so a swipe back from the map shows the chat, not the panel (back.ts).
    { label: 'Location', icon: MapPin, on: () => handOff(() => setAttach(false), p.onLocation) },
    { label: 'Document', icon: FileText, on: () => (setAttach(false), docs.current?.click()) },
  ]
  const pick = (input: HTMLInputElement | null) => {
    setAttach(false)
    input?.click()
  }
  const chosen = (e: React.ChangeEvent<HTMLInputElement>, document?: boolean) => {
    const files = [...(e.target.files ?? [])]
    e.target.value = ''
    if (files.length) p.onFiles(files, document)
  }

  const messageField = (
    <textarea
    ref={field}
    value={text}
    rows={1}
    onChange={(e) => setText(e.target.value)}
    onFocus={() => {
      if (!coarse) return
      // A tap on the field while the emoji are open: the same swap as the keyboard button, in one step with the
      // panel the keyboard's height. It glided up while the panel had already gone, so the field dropped and rose
      // back (the owner, 2026-12-04).
      if (emoji) keyboardSwap(true)
      setEmoji(false)
      setAttach(false)
    }}
    onKeyDown={(e) => {
      // Enter sends on a computer, as WhatsApp Web; on a phone it is a new line, and Send sends.
      if (e.key === 'Enter' && !e.shiftKey && !coarse && !e.nativeEvent.isComposing) {
        e.preventDefault()
        send()
      }
    }}
    onPaste={(e) => {
      const files = [...e.clipboardData.files]
      if (files.length) {
        e.preventDefault()
        p.onFiles(files)
      }
    }}
    // The cursor is WhatsApp's green on every platform, its mic's (on a computer WhatsApp Web's own), as measured from the
    // owner's screenshots and his WhatsApp Web (2026-12-05). On an iPhone it is 24 tall, 3 clear of the field's edge
    // above and below and 9 in from its left: a 23 line centred in the 30 field, the field's outline inside those 30.
    // Android's cannot be sized: Chrome draws it 1 wide and as tall as the text.
    // WhatsApp on an iPhone shows the field empty, with no placeholder.
    placeholder={habits() === 'android' ? 'Message' : habits() === 'web' ? 'Type a message' : ''}
    aria-label="Message"
    data-own-size
    // The field sizes itself from its content, so its padding and line height together make the bar's height: 52 on a
    // computer, 30 on an iPhone, as its buttons (computer-bar.mjs). The padding is on the spacing scale, the line height
    // makes up the rest.
    className={cn('max-h-36 min-w-0 flex-1 resize-none bg-transparent leading-[22px] caret-[var(--chat-caret,var(--chat-mic))] outline-none placeholder:text-[var(--chat-meta)] [@media(pointer:fine)]:text-body', habits() === 'ios' ? 'py-1 pl-2 pr-0.5 text-body leading-[22px]' : habits() === 'android' ? 'py-3 pl-2 pr-1 text-body leading-[24px] placeholder:text-[var(--chat-icon)]' : habits() === 'web' ? 'py-4 pl-1 pr-3 text-body leading-[20px]' : 'px-3 py-2 text-body leading-[20px]')}
  />
  )
  return (
    // With the keyboard open the composer sits right on it; otherwise above the home indicator.
    // On Android the field and the mic float over the chat with no bar of their own, as WhatsApp's (the owner's
    // screenshots, 2026-12-04), 8 from the left and 10 from the right.
    <div ref={root} className={cn('relative z-10 px-2 pt-1.5 sm:px-4', habits() === 'android' ? 'bg-[var(--chat-wall)] pr-2.5' : habits() === 'web' ? 'bg-[var(--chat-wall)] sm:px-3' : habits() === 'ios' ? 'bg-[var(--chat-bar)] pr-2' : 'bg-[var(--chat-bar)]')}>
      {/* Document opens the phone's file browser at once (the owner, 2026-12-04). On an iPhone Safari first offers
          Photo Library and Take Photo whenever pictures may be chosen, so there it asks only for documents. Chrome on
          Android adds Camera and Camcorder unless the types asked for leave out pictures and videos, and the generic
          type does that while still letting every file be picked (Chromium's SelectFileDialog.java). */}
      <input ref={docs} type="file" multiple accept={p.ios ? DOCUMENTS : habits() === 'android' ? 'application/octet-stream' : undefined} hidden onChange={(e) => chosen(e, true)} aria-hidden tabIndex={-1} />
      <input ref={media} type="file" multiple accept="image/*,video/*" hidden onChange={(e) => chosen(e)} aria-hidden tabIndex={-1} />
      {/* The camera itself, as WhatsApp's button opens it. Android shows a chooser when a capture input takes photos and
          videos both, so there it asks for a photo; an iPhone's camera offers both. */}
      <input ref={cameraInput} type="file" accept={p.ios ? 'image/*,video/*' : 'image/*'} capture="environment" hidden onChange={(e) => chosen(e)} aria-hidden tabIndex={-1} />
      {typing && !dismissed ? (
        // WhatsApp's strip over the field for a link being typed: at once, with a link icon and the address as it
        // is typed; once the page's card is found, its picture, title, description and address. ✕ sends without it.
        // One height from the first letter to the found card, as WhatsApp's, so nothing over the field moves when
        // the card arrives (on an iPhone a move under a focused field leaves its cursor drawn in the old place).
        // WhatsApp's (the owner's screenshots, 2026-12-04): 70 tall over a hairline, the picture a 70 square flush at
        // the left on a darker grey, the title 14, the description and address 12.5 in grey, 9 from the picture, and
        // the reply strip's round cross 8 from the right.
        <div className="-mx-2 -mt-1.5 mb-2 flex h-[71px] items-center gap-2 overflow-hidden border-b border-[var(--chat-line)] bg-[var(--chat-bar)] pr-2" style={{ animation: 'chat-rise 200ms cubic-bezier(0.2, 0.85, 0.25, 1) both' }}>
          <span className="flex size-[70px] shrink-0 items-center justify-center overflow-hidden bg-black/[0.05] dark:bg-white/[0.06]">
            {shown?.image ? <img src={shown.image} alt="" className="size-full object-cover" /> : <Link2 className="size-5 text-[var(--chat-meta)]" aria-hidden />}
          </span>
          {shown ? (
            <span className="min-w-0 flex-1">
              <span className="line-clamp-1 block text-small font-semibold leading-[18px] text-[var(--chat-ink)]">{shown.title}</span>
              {shown.description ? <span className="block truncate text-fine leading-[18px] text-[var(--chat-meta)]">{shown.description}</span> : null}
              <span className="block truncate text-fine leading-[18px] text-[var(--chat-meta)]">{hostOf(shown.url)}</span>
            </span>
          ) : (
            <span className="min-w-0 flex-1 truncate text-small/[inherit] text-[var(--chat-meta)]">{typing}</span>
          )}
          <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => setDismissed(true)} className="relative flex size-[23px] shrink-0 items-center justify-center rounded-full text-[var(--chat-ink)] after:absolute after:-inset-3" aria-label="Remove link preview">
            <svg viewBox="0 0 23 23" width="23" height="23" aria-hidden className="shrink-0"><circle cx="11.5" cy="11.5" r="10.75" fill="none" stroke="currentColor" strokeWidth="1.45" /><path d="M7.5 7.5L15.5 15.5M15.5 7.5L7.5 15.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /></svg>
          </button>
        </div>
      ) : null}
      {p.reply ? (
        // A tinted strip with a soft shadow above, so a message scrolled beneath it is clearly apart from it (the owner,
        // 2026-12-13). The message being answered, as WhatsApp shows it over the field: a coloured edge, who wrote it, one line of it, and a round close.
        // WhatsApp's (the owner's screenshots, 2026-12-04): the bar's own background, full width, a bar at the very
        // edge in the person's colour, their name in it, one line of the message, and a ringed cross.
        <div key={p.reply.id} className="mb-2 flex items-stretch gap-2 overflow-hidden rounded-surface bg-[var(--chat-chip)] pr-3 shadow-[0_-2px_14px_rgb(0_0_0/0.14)]" style={{ animation: 'chat-rise 200ms cubic-bezier(0.2, 0.85, 0.25, 1) both' }}>
          {/* A thread's strip, as Instinct's app has it: a speech bubble in place of the quote's coloured edge. */}
          {p.replyTitle ? <MessageSquare className="ml-3 size-4 shrink-0 self-center text-[var(--chat-ink-soft)]" aria-hidden /> : <span className="w-1 shrink-0 self-stretch" style={{ background: p.replyColour ?? 'var(--chat-ink)' }} />}
          <span className="min-w-0 flex-1 self-center py-1.5">
            <span className="block truncate text-body font-semibold leading-[20px]" style={{ color: p.replyTitle ? 'var(--chat-ink-soft)' : (p.replyColour ?? 'var(--chat-ink)') }}>{p.replyTitle ?? p.names(p.reply.from)}</span>
            {p.reply.text ? <span className="block truncate text-body leading-[20px] text-[var(--chat-ink)]">{p.reply.text}</span> : null}
          </span>
          <button type="button" onClick={p.onCancelReply} className="relative flex size-[23px] shrink-0 items-center justify-center self-center rounded-full after:absolute after:-inset-3 text-[var(--chat-ink)]" aria-label={p.replyClose ?? 'Cancel reply'}>
            {/* WhatsApp's cross, measured on the owner's iPhone: a ring 23 across and 1.45 thick, a cross 9.6 across
                with strokes of 1.7. Drawn, not a border, so its thickness is exact. */}
            <svg viewBox="0 0 23 23" width="23" height="23" aria-hidden className="shrink-0"><circle cx="11.5" cy="11.5" r="10.75" fill="none" stroke="currentColor" strokeWidth="1.45" /><path d="M7.5 7.5L15.5 15.5M15.5 7.5L7.5 15.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /></svg>
          </button>
        </div>
      ) : null}
      {(() => {
        // One drawing, placed three ways (lib/habits.ts).
        const where = habits()
        // WhatsApp's field (the owner's screenshots, 2026-12-04): a hairline edge and nothing more while typing; on an
        // iPhone 30 tall.
        const pill = cn('flex min-w-0 flex-1 items-end rounded-surface bg-[var(--chat-field)] ring-[var(--chat-field-line)] [@media(pointer:fine)]:focus-within:ring-3 [@media(pointer:fine)]:focus-within:ring-[var(--chat-ring)]', where === 'ios' ? 'min-h-[30px] ring-[0.5px] ring-inset' : 'min-h-9 ring-1')
        // 36px to see, 44px to touch: an invisible edge around each button keeps the target a finger's size.
        const icon = "relative flex size-9 shrink-0 items-center justify-center rounded-full text-[var(--chat-ink)] after:absolute after:-inset-1 after:content-[''] hover:opacity-80"
        const emojiButton = (
          <button ref={emojiToggle} type="button" onClick={emojiOrKeyboard} className={cn(icon, 'chat-bar-btn', where === 'ios' ? 'mr-1 h-[30px]' : '', !coarse && emoji ? 'bg-[var(--chat-press)] text-[var(--chat-ink)]' : '')} aria-label={emoji && coarse ? 'Keyboard' : 'Emoji'} aria-expanded={emoji}>
            {/* On a phone it becomes the keyboard key that puts the keyboard back; a computer has no such keyboard. */}
            {emoji && coarse ? <Keyboard className="size-[21px]" strokeWidth={1.75} /> : <Smile className={where === 'android' ? 'size-[21.4px]' : where === 'web' ? 'size-[22px]' : 'size-[21px]'} strokeWidth={where === 'android' ? 2.2 : where === 'web' ? 2 : 1.75} />}
          </button>
        )
        // Holding attach opens the photos straight away, as WhatsApp's does on a phone. Decided as the finger lifts
        // (a hold of 420 ms or more), since a phone opens the photo picker only from the person's own touch, and on the
        // lift itself: Chrome on Android sends no click after a long press (review of PR #243). A held lift sends no
        // click either, so a tap alone opens the panel.
        const holdForPhotos = coarse
          ? {
              onTouchStart: () => (heldFrom.current = performance.now()),
              onTouchCancel: () => (heldFrom.current = undefined),
              onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
              onTouchEnd: (e: React.TouchEvent) => {
                const held = heldFrom.current !== undefined && performance.now() - heldFrom.current >= 420
                heldFrom.current = undefined
                if (!held) return
                e.preventDefault()
                setAttach(false)
                pick(media.current)
              },
              onClick: toggleAttach,
            }
          : { onClick: toggleAttach }
        const plus = (
          <button type="button" {...holdForPhotos} className={cn(icon, 'chat-bar-btn', where === 'ios' ? 'w-[31px]' : '', 'text-[var(--chat-ink)] [-webkit-touch-callout:none]')} aria-label={attach && coarse ? 'Keyboard' : 'Attach'} aria-expanded={attach}>
            {attach && coarse ? <Keyboard className="size-[21px]" strokeWidth={1.75} /> : where === 'web' ? <SymbolAdd className={cn('size-6 transition-transform duration-200', attach ? 'rotate-45' : '')} /> : <Plus className={cn('transition-transform duration-200', where === 'ios' ? 'size-[31.5px]' : 'size-6', attach ? 'rotate-45' : '')} strokeWidth={where === 'ios' ? 1.4 : 1.6} />}
          </button>
        )
        const camera = text.trim() ? null : (
          <button type="button" onClick={() => pick(cameraInput.current)} className={cn(icon, where === 'android' ? 'w-12' : '')} aria-label="Camera">
            {where === 'android' ? <SymbolCamera className="size-6" /> : <Camera className={where === 'ios' ? 'size-[27px]' : 'size-6'} strokeWidth={1.6} />}
          </button>
        )
        const big = where === 'android'
        const action = (
          // On a computer the mic and Send sit centred in the field's last line, 52 tall.
          <div className={cn('relative flex', recording ? 'flex-1' : '', where === 'web' ? 'h-[52px] items-center' : '')}>
            {text.trim() && !recording ? (
              <button ref={hapticTap} type="button" onMouseDown={(e) => e.preventDefault()} onClick={send} className={cn('flex shrink-0 items-center justify-center rounded-full bg-[var(--chat-mic)] text-[var(--chat-mic-ink)] transition-[filter] hover:brightness-[1.08]', big ? 'size-12 elevation-flat' : where === 'ios' ? 'size-8' : 'size-9')} aria-label="Send">
                {where === 'ios' ? <IosSend /> : big ? <AndroidSend /> : <MaterialSend className="size-5 translate-x-px" />}
              </button>
            ) : (
              <Recorder onDone={p.onVoice} onState={setRecording} small={!big} />
            )}
          </div>
        )
        if (where === 'ios')
          return (
            // 8 between the field and the round button, as WhatsApp's: at 4 Send almost touched the field (the owner).
            <div className="flex items-end gap-2">
              {recording ? null : (
                <>
                  {plus}
                  <div className={pill}>
                    {messageField}
                    {emojiButton}
                  </div>
                  {camera}
                </>
              )}
              {action}
            </div>
          )
        if (where === 'android')
          return (
            // WhatsApp's on Android (the owner's screenshots, 2026-12-04): a field 48 tall, the emoji 24 in, the words
            // 49 in at 18, the clip and the camera 49 apart and the camera 24 from the right, all in a soft grey; then
            // the round mic, 48, 8 away.
            <div className="flex items-end gap-2">
              {recording ? null : (
                <div className={cn(pill, 'min-h-12 rounded-surface pl-1.5 [&>button]:h-12 [&>button]:text-[var(--chat-icon)]')}>
                  {emojiButton}
                  {messageField}
                  <button type="button" {...holdForPhotos} className={cn(icon, 'w-12 [-webkit-touch-callout:none]')} aria-label={attach && coarse ? 'Keyboard' : 'Attach'} aria-expanded={attach}>
                    {attach && coarse ? <Keyboard className="size-[22px]" strokeWidth={1.75} /> : <SymbolAttach className="size-6" />}
                  </button>
                  {camera}
                </div>
              )}
              {action}
            </div>
          )
        // A computer, as WhatsApp Web: one bar with "+" and emoji on the left and the mic or Send inside it on the right.
        return (
          // WhatsApp Web's (the owner's, measured 2026-12-04): a field 52 tall with round ends, floating 12 from the
          // edges, "+" and the emoji at 26 and 66, the words from 92, the plain mic at the right.
          // No line around it and no ring when focused, only WhatsApp Web's soft shadow.
          <div data-bar className={cn(pill, 'min-h-[52px] items-end gap-1 rounded-surface px-2 elevation-floating ring-0 [@media(pointer:fine)]:focus-within:elevation-floating [&>button]:h-[52px] [&>button]:text-[var(--chat-icon)]')}>
            {recording ? null : (
              <>
                {plus}
                {emojiButton}
                {messageField}
              </>
            )}
            {action}
          </div>
        )
      })()}
      {emoji ? (
        <div ref={emojiPanel} className={cn('grid grid-cols-8 content-start gap-1 overflow-y-auto rounded-card bg-[var(--chat-surface)] p-2 ring-1 ring-[var(--chat-line)]', coarse ? (keyboardRoom() ? 'mt-2' : 'mt-2 max-h-56 sm:grid-cols-12') : 'absolute bottom-full left-4 z-20 mb-2 max-h-80 w-[22.5rem] elevation-floating')} style={coarse && keyboardRoom() ? { height: keyboardRoom()! - 8 } : undefined} role="listbox" aria-label="Emoji">
          {EMOJI.map((e) => (
            <button
              key={e}
              type="button"
              role="option"
              aria-selected={false}
              className={cn('flex items-center justify-center rounded-small hover:bg-[var(--chat-press)]', coarse ? 'aspect-square text-heading' : 'size-10 text-heading')}
              onClick={() => {
                const f = field.current
                const at = f?.selectionStart ?? text.length
                setText((t) => t.slice(0, at) + e + t.slice(f?.selectionEnd ?? at))
              }}
            >
              {e}
            </button>
          ))}
        </div>
      ) : null}
      {coarse ? (
        <>
          {/* The panel takes the keyboard's place: it grows under the bar, and the conversation moves up with it. */}
          <div className={cn('-mx-2 grid transition-[grid-template-rows] duration-300 ease-enter', attach ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]')} aria-hidden={!attach} inert={!attach}>
            <div className="min-h-0 overflow-hidden">
              <div ref={panel} role="menu" aria-label="Attach" className="mt-1.5 touch-none rounded-t-surface bg-[var(--chat-bg)] px-3 pb-[max(1rem,env(safe-area-inset-bottom))] pt-2 ring-1 ring-[var(--chat-line)]">
                <div className="mx-auto mb-3 h-[5px] w-9 rounded-full bg-[var(--chat-line)]" aria-hidden />
                <div className="grid grid-cols-4 gap-y-4">
                  {OPTIONS.map((a) => (
                    <button key={a.label} ref={hapticTap} type="button" role="menuitem" onClick={a.on} className="flex flex-col items-center gap-1.5 text-fine/[inherit] text-[var(--chat-ink)] active:opacity-60">
                      <span className="flex size-14 items-center justify-center rounded-card bg-[var(--chat-surface)] text-[var(--chat-ink)] ring-1 ring-[var(--chat-line)]">
                        <a.icon className="size-6" strokeWidth={1.75} aria-hidden />
                      </span>
                      {a.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
          {/* Room for the home indicator while nothing is under the bar; none on the keyboard or over the panel. */}
          <div className={cn('transition-[height] duration-300', attach ? 'h-0' : p.keyboard || (emoji && coarse) ? 'h-1.5' : p.ios ? 'h-[calc(env(safe-area-inset-bottom)+7px)]' : habits() === 'android' ? 'h-[max(5px,env(safe-area-inset-bottom))]' : habits() === 'web' ? 'h-3' : 'h-[max(0.5rem,env(safe-area-inset-bottom))]')} />
        </>
      ) : (
        <>
          {attach ? (
            <div role="menu" aria-label="Attach" className="absolute bottom-full left-4 mb-2 w-56 overflow-hidden rounded-card bg-[var(--chat-surface)] p-1.5 elevation-floating ring-1 ring-[var(--chat-line)]" style={{ animation: 'chat-grow 150ms ease-out both', transformOrigin: 'bottom left' }}>
              {OPTIONS.filter((a) => a.label !== 'Camera').map((a) => (
                <button key={a.label} type="button" role="menuitem" onClick={a.on} className="flex w-full items-center gap-3 rounded-small px-3 py-2 text-left text-small/[inherit] hover:bg-[var(--chat-press)]">
                  <a.icon className="size-[18px] text-[var(--chat-ink-soft)]" aria-hidden /> {a.label === 'Photos' ? 'Photos and videos' : a.label}
                </button>
              ))}
            </div>
          ) : null}
          <div className="h-2" />
        </>
      )}
    </div>
  )
}
