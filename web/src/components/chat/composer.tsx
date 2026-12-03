// The bar at the bottom of the chat, as WhatsApp has it: "+", the message field with emoji, the camera, and the
// round button that is a mic while the field is empty and Send once something is written. A reply shows above
// it as a quoted strip.
//
// "+" works as it does in WhatsApp on a phone: nothing covers the conversation. A panel (Photos, Camera,
// Location, Document) rises under the bar where the keyboard would be, the conversation moves up with the bar
// and stays in view, and "+" becomes a keyboard key that puts the keyboard back. A tap on the conversation,
// a swipe down on the panel or the phone's Back puts it away. On a computer it is a small menu over the button.
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { hapticTap } from '@/lib/haptics'
import { useBackClose } from '@/lib/back'
import { api } from '@/lib/api'
import { CameraGlyph, MaterialAttach, MaterialCamera } from '@/components/chat/wa-icons'
import { keyboardRoom, keyboardSwap } from '@/lib/frame'
import { hostOf, typedLink, type TypedCard } from '@/lib/chat'
import { Sheet } from '@/components/chat/sheet'
import { gesture } from '@/lib/gesture'
import { Camera, FileText, Image as ImageIcon, Keyboard, Link2, MapPin, Plus, SendHorizontal, Smile, X } from 'lucide-react'
import { Recorder, type Recording } from '@/components/chat/voice'
import { cn } from '@/lib/utils'

const coarseNow = () => typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches
const EMOJI = '😀 😃 😄 😁 😆 😅 😂 🤣 😊 😇 🙂 😉 😍 🥰 😘 😋 😜 🤪 🤗 🤭 🤔 🤨 😐 😑 😶 🙄 😏 😬 😌 😔 😪 😴 😷 🤒 🥵 🥶 😵 🤯 🥳 😎 🤓 😕 😟 🙁 😮 😲 😳 🥺 😢 😭 😱 😖 😣 😞 😓 😩 😫 😤 😡 😠 🤬 👍 👎 👌 ✌️ 🤞 🤟 🤘 🤙 👋 👏 🙌 🙏 🤝 💪 👀 🧠 ❤️ 🧡 💛 💚 💙 💜 🖤 🤍 💔 💯 ✨ 🔥 🎉 🎂 🎁 ✅ ❌ ⚠️ ❓ ❗ ⭐ 🌟 ☀️ 🌧️ ⛅ 🌙 ☕ 🍕 🍔 🍣 🍜 🥗 🍰 🍷 🍺 ✈️ 🚗 🚕 🚆 🏠 🏥 🏦 🛒 💳 💰 📅 ⏰ 📞 📧 📎 📄 📍 🎵 ⚽ 🏏'.split(' ')

export interface ReplyTo { id: string; text: string; from: string }

const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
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
  handle?: Ref<{ focus(): void }>
}) {
  const [text, setText] = useState(() => {
    try {
      return localStorage.getItem(p.draftKey) ?? ''
    } catch {
      return ''
    }
  })
  const [emoji, setEmoji] = useState(false)
  const [attach, setAttach] = useState(false)
  // WhatsApp's "Choose document": from files, or a photo or video sent as it is.
  const [choosingDoc, setChoosingDoc] = useState(false)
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
  const camera = useRef<HTMLInputElement>(null)
  const docMedia = useRef<HTMLInputElement>(null)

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
  useImperativeHandle(p.handle, () => ({ focus: () => field.current?.focus({ preventScroll: true }) }), [])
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
    { label: 'Photos', icon: ImageIcon, bg: 'bg-[#007bfc]', ink: 'text-[#007aff]', on: () => pick(media.current) },
    { label: 'Camera', icon: Camera, bg: 'bg-[#4b5563]', ink: 'text-[#1c1c1e]', on: () => pick(camera.current) },
    { label: 'Location', icon: MapPin, bg: 'bg-[#1daa61]', ink: 'text-[#1daa61]', on: () => (setAttach(false), p.onLocation()) },
    { label: 'Document', icon: FileText, bg: 'bg-[#7f66ff]', ink: 'text-[#0a84ff]', on: () => (setAttach(false), coarse ? setChoosingDoc(true) : docs.current?.click()) },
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
    onFocus={() => coarse && (setEmoji(false), setAttach(false))}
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
    // WhatsApp on an iPhone shows the field empty, with no placeholder.
    placeholder=""
    aria-label="Message"
    className={cn('max-h-36 min-w-0 flex-1 resize-none bg-transparent outline-none placeholder:text-[var(--chat-meta)]', p.ios ? 'px-3 py-[3.67px] text-[17px] leading-[22px]' : 'py-3 text-[16px] leading-6 sm:text-[15px]')}
  />
  )
  return (
    // With the keyboard open the composer sits right on it; otherwise above the home indicator.
    <div ref={root} className={cn('relative z-10 pt-1.5', p.ios ? 'px-[9px]' : 'px-2', p.ios ? 'border-t border-[var(--chat-line)] bg-[var(--chat-bar)]/95 backdrop-blur' : 'bg-[var(--chat-bg)]')}>
      <input ref={docs} type="file" multiple hidden onChange={(e) => chosen(e, true)} aria-hidden tabIndex={-1} />
      <input ref={media} type="file" multiple accept="image/*,video/*" hidden onChange={(e) => chosen(e)} aria-hidden tabIndex={-1} />
      <input ref={docMedia} type="file" multiple accept="image/*,video/*" hidden onChange={(e) => chosen(e, true)} aria-hidden tabIndex={-1} />
      {choosingDoc ? (
        <Sheet title="Choose document" onClose={() => setChoosingDoc(false)}>
          <p className="-mt-1 px-6 pb-3 text-center text-[13px] text-[#8e8e93]">Send original files up to 64 MB in size.</p>
          <div className="mx-4 mb-2 divide-y divide-[var(--chat-line)] overflow-hidden rounded-xl bg-[var(--chat-sheet)]">
            <button type="button" onClick={() => (setChoosingDoc(false), docs.current?.click())} className="flex w-full items-center gap-3.5 px-4 py-3 text-left text-[16px] active:bg-[var(--chat-press)]">
              <FileText className="size-5 text-[var(--chat-ink)]" strokeWidth={1.75} aria-hidden /> Choose from files
            </button>
            <button type="button" onClick={() => (setChoosingDoc(false), docMedia.current?.click())} className="flex w-full items-center gap-3.5 px-4 py-3 text-left text-[16px] active:bg-[var(--chat-press)]">
              <ImageIcon className="size-5 text-[var(--chat-ink)]" strokeWidth={1.75} aria-hidden /> Choose photo or video
            </button>
          </div>
        </Sheet>
      ) : null}
      {/* The camera itself, as WhatsApp's button opens it. Android shows a chooser when a capture input takes photos and
          videos both, so there it asks for a photo; an iPhone's camera offers both. */}
      <input ref={camera} type="file" accept={p.ios ? 'image/*,video/*' : 'image/*'} capture="environment" hidden onChange={(e) => chosen(e)} aria-hidden tabIndex={-1} />
      {typing && !dismissed ? (
        // WhatsApp's strip over the field for a link being typed: at once, with a link icon and the address as it
        // is typed; once the page's card is found, its picture, title, description and address. ✕ sends without it.
        // One height from the first letter to the found card, as WhatsApp's, so nothing over the field moves when
        // the card arrives (on an iPhone a move under a focused field leaves its cursor drawn in the old place).
        <div className="-mx-2 -mt-1.5 mb-1.5 flex h-[58px] items-center gap-2.5 overflow-hidden border-b border-[var(--chat-line)] bg-[var(--chat-bar)] py-1.5 pl-2 pr-2.5" style={{ animation: 'chat-rise 200ms cubic-bezier(0.2, 0.85, 0.25, 1) both' }}>
          <span className="flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-md bg-[var(--chat-press)]">
            {shown?.image ? <img src={shown.image} alt="" className="size-full object-cover" /> : <Link2 className="size-5 text-[var(--chat-meta)]" aria-hidden />}
          </span>
          {shown ? (
            <span className="min-w-0 flex-1">
              <span className="line-clamp-1 block text-[13.5px] font-semibold leading-tight text-[var(--chat-ink)]">{shown.title}</span>
              {shown.description ? <span className="block truncate text-[12.5px] leading-snug text-[var(--chat-meta)]">{shown.description}</span> : null}
              <span className="block truncate text-[12px] leading-snug text-[var(--chat-meta)]">{hostOf(shown.url)}</span>
            </span>
          ) : (
            <span className="min-w-0 flex-1 truncate text-[13px] text-[var(--chat-meta)]">{typing}</span>
          )}
          <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => setDismissed(true)} className="flex size-[22px] shrink-0 items-center justify-center rounded-full border-[1.5px] border-[var(--chat-ink-soft)] text-[var(--chat-ink-soft)]" aria-label="Remove link preview">
            <X className="size-3" strokeWidth={3} />
          </button>
        </div>
      ) : null}
      {p.reply ? (
        // The message being answered, as WhatsApp shows it over the field: a coloured edge, who wrote it, one line of it, and a round close.
        <div key={p.reply.id} className="-mx-2 -mt-1.5 mb-1.5 flex items-center gap-2 overflow-hidden border-b border-[var(--chat-line)] bg-[var(--chat-bar)] py-1.5 pl-2 pr-2.5" style={{ animation: 'chat-rise 200ms cubic-bezier(0.2, 0.85, 0.25, 1) both' }}>
          <span className={cn('w-[3px] shrink-0 self-stretch rounded-full', p.reply.from === 'me' ? 'bg-[#1c7ed6]' : 'bg-[#d48a3c]')} />
          <span className="min-w-0 flex-1">
            <span className={cn('block truncate text-[13.5px] font-semibold leading-tight', p.reply.from === 'me' ? 'text-[#1c7ed6]' : 'text-[#b9722a]')}>{p.names(p.reply.from)}</span>
            <span className="block truncate text-[13.5px] leading-snug text-[var(--chat-meta)]">{p.reply.text}</span>
          </span>
          <button type="button" onClick={p.onCancelReply} className="flex size-[22px] shrink-0 items-center justify-center rounded-full border-[1.5px] border-[var(--chat-ink-soft)] text-[var(--chat-ink-soft)]" aria-label="Cancel reply">
            <X className="size-3" strokeWidth={3} />
          </button>
        </div>
      ) : null}
      {p.ios ? (
        // WhatsApp on an iPhone, measured from the owner's screenshot at 3x (2026-12-03): "+" centred 23.33 pt
        // from the left, the field from 47 to 298 pt, 30 pt tall with a hairline, and the 32 pt mic ending 9 pt from
        // the right. The emoji, the camera and the mic have equal room between them (18.5 pt), as the owner asked.
        <div className="flex items-end">
          {recording ? null : (
            <>
              <button type="button" onClick={toggleAttach} className="flex h-[30px] w-[28.67px] shrink-0 items-center justify-center text-[var(--chat-ink)]" aria-label={attach ? 'Keyboard' : 'Attach'} aria-expanded={attach}>
                {attach && coarse ? <Keyboard className="size-6" strokeWidth={1.75} /> : <Plus className={cn('size-[30.5px] transition-transform duration-200', attach ? 'rotate-45' : '')} strokeWidth={1.35} />}
              </button>
              <div className="ml-[9.33px] flex min-h-[30px] min-w-0 flex-1 items-end rounded-[15px] border-[0.33px] border-[var(--chat-field-line)] bg-[var(--chat-field)]">
                {messageField}
                <button type="button" onClick={emojiOrKeyboard} className="flex h-[29.33px] w-9 shrink-0 items-center justify-center text-[var(--chat-ink)]" aria-label={emoji ? 'Keyboard' : 'Emoji'} aria-expanded={emoji}>
                  {/* Emoji, as the button opens: WhatsApp's sticker icon there is for stickers and GIFs, which Chat does not have. */}
                  {emoji ? <Keyboard className="size-[22px]" /> : <Smile className="size-[22px]" strokeWidth={1.75} />}
                </button>
              </div>
              {text.trim() ? null : (
                <button type="button" onClick={() => pick(camera.current)} className="ml-[3.17px] flex h-[30px] w-10 shrink-0 items-center justify-center text-[var(--chat-ink)]" aria-label="Camera">
                  <CameraGlyph />
                </button>
              )}
            </>
          )}
          <div className={cn('relative flex', recording ? 'flex-1' : text.trim() ? 'ml-[9.33px]' : 'ml-[10.83px]')}>
            {text.trim() && !recording ? (
              <button ref={hapticTap} type="button" onMouseDown={(e) => e.preventDefault()} onClick={send} className="flex size-8 shrink-0 items-center justify-center rounded-full bg-[var(--chat-mic)] text-[var(--chat-mic-ink)]" aria-label="Send">
                <SendHorizontal className="size-[18px]" />
              </button>
            ) : (
              <Recorder onDone={p.onVoice} onState={setRecording} small />
            )}
          </div>
        </div>
      ) : (
      <div className="flex items-end gap-1.5">
          {recording ? null : (
            <div className="flex min-h-12 flex-1 items-end rounded-[1.6rem] bg-[var(--chat-field)] shadow-[0_1px_0.5px_rgb(11_20_26/0.13)]">
              <button type="button" onClick={emojiOrKeyboard} className="flex size-12 shrink-0 items-center justify-center text-[var(--chat-meta)]" aria-label={emoji ? 'Keyboard' : 'Emoji'} aria-expanded={emoji}>
                {emoji ? <Keyboard className="size-6" /> : <Smile className="size-6" />}
              </button>
              <textarea
                ref={field}
                value={text}
                rows={1}
                onChange={(e) => setText(e.target.value)}
                onFocus={() => coarse && (setEmoji(false), setAttach(false))}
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
                placeholder="Message"
                aria-label="Message"
                className="max-h-36 min-w-0 flex-1 resize-none bg-transparent py-3 text-[16px] leading-6 outline-none placeholder:text-[var(--chat-meta)] sm:text-[15px]"
              />
              <button type="button" onClick={toggleAttach} className="flex size-12 shrink-0 items-center justify-center text-[var(--chat-meta)]" aria-label={attach && coarse ? 'Keyboard' : 'Attach'} aria-expanded={attach}>
                {attach && coarse ? <Keyboard className="size-6" /> : <MaterialAttach className="size-6" />}
              </button>
              {text.trim() ? null : (
                <button type="button" onClick={() => pick(camera.current)} className="-ml-2 flex size-12 shrink-0 items-center justify-center text-[var(--chat-meta)]" aria-label="Camera">
                  <MaterialCamera className="size-6" />
                </button>
              )}
            </div>
          )}
          <div className={cn('relative flex', recording ? 'flex-1' : '')}>
            {text.trim() && !recording ? (
              <button ref={hapticTap} type="button" onMouseDown={(e) => e.preventDefault()} onClick={send} className="flex size-12 shrink-0 items-center justify-center rounded-full bg-[var(--chat-mic)] text-[var(--chat-mic-ink)]" aria-label="Send">
                <SendHorizontal className="size-5" />
              </button>
            ) : (
              <Recorder onDone={p.onVoice} onState={setRecording} />
            )}
          </div>
        </div>
      )}
      {emoji ? (
        <div className={cn('mt-2 grid grid-cols-8 content-start gap-1 overflow-y-auto rounded-xl bg-[var(--chat-surface)] p-2 sm:grid-cols-12', coarse && keyboardRoom() ? '' : 'max-h-56')} style={coarse && keyboardRoom() ? { height: keyboardRoom()! - 8 } : undefined} role="listbox" aria-label="Emoji">
          {EMOJI.map((e) => (
            <button
              key={e}
              type="button"
              role="option"
              aria-selected={false}
              className="flex aspect-square items-center justify-center rounded-lg text-2xl hover:bg-[var(--chat-press)]"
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
          <div className={cn('-mx-2 grid transition-[grid-template-rows] duration-[280ms] ease-[cubic-bezier(0.33,1,0.68,1)]', attach ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]')} aria-hidden={!attach} inert={!attach}>
            <div className="min-h-0 overflow-hidden">
              <div ref={panel} role="menu" aria-label="Attach" className={cn('mt-1.5 touch-none rounded-t-[26px] px-3 pb-[max(1rem,env(safe-area-inset-bottom))] pt-2', p.ios ? 'bg-[var(--chat-panel)]' : 'bg-[var(--chat-surface)] shadow-[0_-1px_0_rgb(0_0_0/0.06)]')}>
                <div className="mx-auto mb-3 h-[5px] w-9 rounded-full bg-black/20" aria-hidden />
                <div className="grid grid-cols-4 gap-y-4">
                  {OPTIONS.map((a) => (
                    <button key={a.label} ref={hapticTap} type="button" role="menuitem" onClick={a.on} className="flex flex-col items-center gap-1.5 text-[12px] text-[var(--chat-ink)] active:opacity-60">
                      {p.ios ? (
                        <span className={cn('flex size-[54px] items-center justify-center rounded-[16px] bg-[var(--chat-surface)] shadow-[0_0.5px_1px_rgb(0_0_0/0.08)]', a.ink)}>
                          <a.icon className="size-[27px]" strokeWidth={1.9} aria-hidden />
                        </span>
                      ) : (
                        <span className={cn('flex size-14 items-center justify-center rounded-full text-white', a.bg)}>
                          <a.icon className="size-6" aria-hidden />
                        </span>
                      )}
                      {a.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
          {/* Room for the home indicator while nothing is under the bar; none on the keyboard or over the panel. */}
          <div className={cn('transition-[height] duration-[280ms]', attach ? 'h-0' : p.keyboard || (emoji && coarse) ? 'h-1.5' : p.ios ? 'h-[calc(env(safe-area-inset-bottom)+8px)]' : 'h-[max(0.5rem,env(safe-area-inset-bottom))]')} />
        </>
      ) : (
        <>
          {attach ? (
            <div role="menu" aria-label="Attach" className="absolute bottom-full left-2 mb-2 w-56 overflow-hidden rounded-2xl bg-[var(--chat-surface)] py-1.5 shadow-xl ring-1 ring-black/5" style={{ animation: 'chat-grow 160ms ease-out both', transformOrigin: 'bottom left' }}>
              {OPTIONS.filter((a) => a.label !== 'Camera').map((a) => (
                <button key={a.label} type="button" role="menuitem" onClick={a.on} className="flex w-full items-center gap-3 px-4 py-2.5 text-left text-[15px] hover:bg-[var(--chat-press)]">
                  <a.icon className={cn('size-5', a.ink)} aria-hidden /> {a.label === 'Photos' ? 'Photos and videos' : a.label}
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
