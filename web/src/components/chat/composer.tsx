// The bar at the bottom of the chat, as WhatsApp has it: emoji, the message field, the paperclip (document,
// photos and videos, camera, location), the camera, and the round button that is a mic while the field is
// empty and Send once something is written. A reply shows above it as a quoted strip.
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { hapticTap } from '@/lib/haptics'
import { Sheet } from '@/components/chat/sheet'
import { Camera, FileText, Image as ImageIcon, Keyboard, MapPin, Paperclip, Plus, SendHorizontal, Smile, X } from 'lucide-react'
import { Recorder, type Recording } from '@/components/chat/voice'
import { cn } from '@/lib/utils'

const coarseNow = () => typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches
const EMOJI = '😀 😃 😄 😁 😆 😅 😂 🤣 😊 😇 🙂 😉 😍 🥰 😘 😋 😜 🤪 🤗 🤭 🤔 🤨 😐 😑 😶 🙄 😏 😬 😌 😔 😪 😴 😷 🤒 🥵 🥶 😵 🤯 🥳 😎 🤓 😕 😟 🙁 😮 😲 😳 🥺 😢 😭 😱 😖 😣 😞 😓 😩 😫 😤 😡 😠 🤬 👍 👎 👌 ✌️ 🤞 🤟 🤘 🤙 👋 👏 🙌 🙏 🤝 💪 👀 🧠 ❤️ 🧡 💛 💚 💙 💜 🖤 🤍 💔 💯 ✨ 🔥 🎉 🎂 🎁 ✅ ❌ ⚠️ ❓ ❗ ⭐ 🌟 ☀️ 🌧️ ⛅ 🌙 ☕ 🍕 🍔 🍣 🍜 🥗 🍰 🍷 🍺 ✈️ 🚗 🚕 🚆 🏠 🏥 🏦 🛒 💳 💰 📅 ⏰ 📞 📧 📎 📄 📍 🎵 ⚽ 🏏'.split(' ')

export interface ReplyTo { id: string; text: string; from: string }

export function Composer(p: {
  reply?: ReplyTo
  names: (from: string) => string
  onCancelReply: () => void
  onSend: (text: string) => void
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
  const [recording, setRecording] = useState(false)
  const field = useRef<HTMLTextAreaElement>(null)
  const docs = useRef<HTMLInputElement>(null)
  const media = useRef<HTMLInputElement>(null)
  const camera = useRef<HTMLInputElement>(null)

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

  const send = () => {
    const t = text.trim()
    if (!t) return
    p.onSend(t)
    setText('')
    setEmoji(false)
    field.current?.focus()
  }
  const coarse = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches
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
    onFocus={() => coarse && setEmoji(false)}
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
    className={cn('max-h-36 min-w-0 flex-1 resize-none bg-transparent outline-none placeholder:text-[var(--wa-meta)]', p.ios ? 'px-3 py-[7px] text-[17px] leading-[22px]' : 'py-3 text-[16px] leading-6 sm:text-[15px]')}
  />
  )
  return (
    // With the keyboard open the composer sits right on it; otherwise above the home indicator.
    <div className={cn('relative z-10 px-2 pt-1.5', p.ios ? 'border-t border-black/5 bg-[#f6f5f3]/95 backdrop-blur' : 'bg-[var(--wa-bg)]', p.keyboard ? 'pb-1.5' : 'pb-[max(0.5rem,env(safe-area-inset-bottom))]')}>
      <input ref={docs} type="file" multiple hidden onChange={(e) => chosen(e, true)} aria-hidden tabIndex={-1} />
      <input ref={media} type="file" multiple accept="image/*,video/*" hidden onChange={(e) => chosen(e)} aria-hidden tabIndex={-1} />
      <input ref={camera} type="file" accept="image/*,video/*" capture="environment" hidden onChange={(e) => chosen(e)} aria-hidden tabIndex={-1} />
      {attach ? (
        // WhatsApp's attach sheet: round coloured buttons rising from the bottom.
        <Sheet title="Send" onClose={() => setAttach(false)}>
          <div className="grid grid-cols-4 gap-y-4 px-3 pb-3 pt-2" role="menu" aria-label="Attach">
            {[
              { label: 'Photos', icon: ImageIcon, bg: 'bg-[#007bfc]', on: () => pick(media.current) },
              { label: 'Camera', icon: Camera, bg: 'bg-[#4b5563]', on: () => pick(camera.current) },
              { label: 'Location', icon: MapPin, bg: 'bg-[#1daa61]', on: () => (setAttach(false), p.onLocation()) },
              { label: 'Document', icon: FileText, bg: 'bg-[#7f66ff]', on: () => pick(docs.current) },
            ].map((a) => (
              <button key={a.label} ref={hapticTap} type="button" role="menuitem" onClick={a.on} className="flex flex-col items-center gap-1.5 text-[13px] text-[#3b4a54] active:opacity-60">
                <span className={cn('flex size-14 items-center justify-center rounded-full text-white', a.bg)}>
                  <a.icon className="size-6" aria-hidden />
                </span>
                {a.label}
              </button>
            ))}
          </div>
        </Sheet>
      ) : null}
      {p.reply ? (
        // The message being answered, as WhatsApp shows it over the field: a coloured edge, who wrote it, one line of it, and a round close.
        <div key={p.reply.id} className="-mx-2 -mt-1.5 mb-1.5 flex items-center gap-2 overflow-hidden border-b border-black/5 bg-[#f6f5f3] py-1.5 pl-2 pr-2.5" style={{ animation: 'wa-rise 200ms cubic-bezier(0.2, 0.85, 0.25, 1) both' }}>
          <span className={cn('w-[3px] shrink-0 self-stretch rounded-full', p.reply.from === 'me' ? 'bg-[#1c7ed6]' : 'bg-[#d48a3c]')} />
          <span className="min-w-0 flex-1">
            <span className={cn('block truncate text-[13.5px] font-semibold leading-tight', p.reply.from === 'me' ? 'text-[#1c7ed6]' : 'text-[#b9722a]')}>{p.names(p.reply.from)}</span>
            <span className="block truncate text-[13.5px] leading-snug text-[var(--wa-meta)]">{p.reply.text}</span>
          </span>
          <button type="button" onClick={p.onCancelReply} className="flex size-[22px] shrink-0 items-center justify-center rounded-full border-[1.5px] border-[#54656f] text-[#54656f]" aria-label="Cancel reply">
            <X className="size-3" strokeWidth={3} />
          </button>
        </div>
      ) : null}
      {p.ios ? (
        // WhatsApp on an iPhone: "+", a slim field with the emoji button inside it, the camera, and the mic.
        <div className="flex items-end gap-1.5">
          {recording ? null : (
            <>
              <button type="button" onClick={() => (setAttach((a) => !a), setEmoji(false))} className="flex size-10 shrink-0 items-center justify-center text-[#111b21]" aria-label="Attach" aria-expanded={attach}>
                <Plus className="size-7" strokeWidth={1.75} />
              </button>
              <div className="flex min-h-9 min-w-0 flex-1 items-end rounded-[1.15rem] border border-black/10 bg-white">
                {messageField}
                <button type="button" onClick={() => (setEmoji((e) => !e), setAttach(false))} className="flex size-9 shrink-0 items-center justify-center text-[#111b21]" aria-label={emoji ? 'Keyboard' : 'Emoji'} aria-expanded={emoji}>
                  {emoji ? <Keyboard className="size-[22px]" /> : <Smile className="size-[22px]" />}
                </button>
              </div>
              {text.trim() ? null : (
                <button type="button" onClick={() => pick(camera.current)} className="flex size-10 shrink-0 items-center justify-center text-[#111b21]" aria-label="Camera">
                  <Camera className="size-[25px]" strokeWidth={1.75} />
                </button>
              )}
            </>
          )}
          <div className={cn('relative flex pb-0.5', recording ? 'flex-1' : '')}>
            {text.trim() && !recording ? (
              <button ref={hapticTap} type="button" onMouseDown={(e) => e.preventDefault()} onClick={send} className="flex size-9 shrink-0 items-center justify-center rounded-full bg-[var(--wa-green)] text-white" aria-label="Send">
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
            <div className="flex min-h-12 flex-1 items-end rounded-[1.6rem] bg-white shadow-[0_1px_0.5px_rgb(11_20_26/0.13)]">
              <button type="button" onClick={() => (setEmoji((e) => !e), setAttach(false))} className="flex size-12 shrink-0 items-center justify-center text-[var(--wa-meta)]" aria-label={emoji ? 'Keyboard' : 'Emoji'} aria-expanded={emoji}>
                {emoji ? <Keyboard className="size-6" /> : <Smile className="size-6" />}
              </button>
              <textarea
                ref={field}
                value={text}
                rows={1}
                onChange={(e) => setText(e.target.value)}
                onFocus={() => coarse && setEmoji(false)}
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
                className="max-h-36 min-w-0 flex-1 resize-none bg-transparent py-3 text-[16px] leading-6 outline-none placeholder:text-[var(--wa-meta)] sm:text-[15px]"
              />
              <button type="button" onClick={() => (setAttach((a) => !a), setEmoji(false))} className="flex size-12 shrink-0 items-center justify-center text-[var(--wa-meta)]" aria-label="Attach" aria-expanded={attach}>
                <Paperclip className="size-[22px] -rotate-45" />
              </button>
              {text.trim() ? null : (
                <button type="button" onClick={() => pick(camera.current)} className="-ml-2 flex size-12 shrink-0 items-center justify-center text-[var(--wa-meta)]" aria-label="Camera">
                  <Camera className="size-6" />
                </button>
              )}
            </div>
          )}
          <div className={cn('relative flex', recording ? 'flex-1' : '')}>
            {text.trim() && !recording ? (
              <button ref={hapticTap} type="button" onMouseDown={(e) => e.preventDefault()} onClick={send} className="flex size-12 shrink-0 items-center justify-center rounded-full bg-[var(--wa-green)] text-white" aria-label="Send">
                <SendHorizontal className="size-5" />
              </button>
            ) : (
              <Recorder onDone={p.onVoice} onState={setRecording} />
            )}
          </div>
        </div>
      )}
      {emoji ? (
        <div className="mt-2 grid max-h-56 grid-cols-8 gap-1 overflow-y-auto rounded-xl bg-white p-2 sm:grid-cols-12" role="listbox" aria-label="Emoji">
          {EMOJI.map((e) => (
            <button
              key={e}
              type="button"
              role="option"
              aria-selected={false}
              className="flex aspect-square items-center justify-center rounded-lg text-2xl hover:bg-black/5"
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
    </div>
  )
}
