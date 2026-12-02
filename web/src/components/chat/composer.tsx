// The bar at the bottom of the chat, as WhatsApp has it: emoji, the message field, the paperclip (document,
// photos and videos, camera, location), the camera, and the round button that is a mic while the field is
// empty and Send once something is written. A reply shows above it as a quoted strip.
import { useEffect, useRef, useState } from 'react'
import { Camera, FileText, Image as ImageIcon, Keyboard, MapPin, Paperclip, Plus, SendHorizontal, Smile, X } from 'lucide-react'
import { Recorder, type Recording } from '@/components/chat/voice'
import { cn } from '@/lib/utils'

const EMOJI = '😀 😃 😄 😁 😆 😅 😂 🤣 😊 😇 🙂 😉 😍 🥰 😘 😋 😜 🤪 🤗 🤭 🤔 🤨 😐 😑 😶 🙄 😏 😬 😌 😔 😪 😴 😷 🤒 🥵 🥶 😵 🤯 🥳 😎 🤓 😕 😟 🙁 😮 😲 😳 🥺 😢 😭 😱 😖 😣 😞 😓 😩 😫 😤 😡 😠 🤬 👍 👎 👌 ✌️ 🤞 🤟 🤘 🤙 👋 👏 🙌 🙏 🤝 💪 👀 🧠 ❤️ 🧡 💛 💚 💙 💜 🖤 🤍 💔 💯 ✨ 🔥 🎉 🎂 🎁 ✅ ❌ ⚠️ ❓ ❗ ⭐ 🌟 ☀️ 🌧️ ⛅ 🌙 ☕ 🍕 🍔 🍣 🍜 🥗 🍰 🍷 🍺 ✈️ 🚗 🚕 🚆 🏠 🏥 🏦 🛒 💳 💰 📅 ⏰ 📞 📧 📎 📄 📍 🎵 ⚽ 🏏'.split(' ')

export interface ReplyTo { id: string; text: string; from: string }

export function Composer(p: {
  reply?: ReplyTo
  names: (from: string) => string
  onCancelReply: () => void
  onSend: (text: string) => void
  onFiles: (files: File[], camera?: boolean) => void
  onLocation: () => void
  onVoice: (r: Recording) => void
  draftKey: string
  /** WhatsApp's iPhone layout. */
  ios?: boolean
  /** The keyboard is open. */
  keyboard?: boolean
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
  useEffect(() => {
    if (p.reply) field.current?.focus()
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
  const chosen = (e: React.ChangeEvent<HTMLInputElement>, cam?: boolean) => {
    const files = [...(e.target.files ?? [])]
    e.target.value = ''
    if (files.length) p.onFiles(files, cam)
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
      <input ref={docs} type="file" multiple hidden onChange={chosen} aria-hidden tabIndex={-1} />
      <input ref={media} type="file" multiple accept="image/*,video/*" hidden onChange={chosen} aria-hidden tabIndex={-1} />
      <input ref={camera} type="file" accept="image/*,video/*" capture="environment" hidden onChange={(e) => chosen(e, true)} aria-hidden tabIndex={-1} />
      {attach ? (
        <div className="absolute bottom-full left-2 mb-2 grid grid-cols-3 gap-4 rounded-2xl bg-white p-4 shadow-lg sm:left-12" role="menu" aria-label="Attach">
          {[
            { label: 'Document', icon: FileText, bg: 'bg-[#7f66ff]', on: () => pick(docs.current) },
            { label: 'Photos & videos', icon: ImageIcon, bg: 'bg-[#007bfc]', on: () => pick(media.current) },
            { label: 'Camera', icon: Camera, bg: 'bg-[#ff2e74]', on: () => pick(camera.current) },
            { label: 'Location', icon: MapPin, bg: 'bg-[#1daa61]', on: () => (setAttach(false), p.onLocation()) },
          ].map((a) => (
            <button key={a.label} type="button" role="menuitem" onClick={a.on} className="flex w-20 flex-col items-center gap-1.5 text-xs text-ink-soft">
              <span className={cn('flex size-13 items-center justify-center rounded-full text-white', a.bg)}>
                <a.icon className="size-6" aria-hidden />
              </span>
              {a.label}
            </button>
          ))}
        </div>
      ) : null}
      {p.reply ? (
        <div className="mx-1 mb-1 flex overflow-hidden rounded-t-xl bg-white/90 p-1.5">
          <div className="flex min-w-0 flex-1 overflow-hidden rounded-md bg-black/5">
            <span className={cn('w-1 shrink-0', p.reply.from === 'me' ? 'bg-[#06cf9c]' : 'bg-[#53bdeb]')} />
            <span className="min-w-0 px-2 py-1.5">
              <span className={cn('block text-[12.5px] font-medium', p.reply.from === 'me' ? 'text-[#06a77d]' : 'text-[#3a97c9]')}>{p.names(p.reply.from)}</span>
              <span className="line-clamp-2 block text-[13px] text-[var(--wa-meta)]">{p.reply.text}</span>
            </span>
          </div>
          <button type="button" onClick={p.onCancelReply} className="ml-1 flex size-8 items-center justify-center self-start rounded-full text-[var(--wa-meta)] hover:bg-black/5" aria-label="Cancel reply">
            <X className="size-4" />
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
              <button type="button" onClick={send} className="flex size-9 shrink-0 items-center justify-center rounded-full bg-[var(--wa-green)] text-white" aria-label="Send">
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
              <button type="button" onClick={send} className="flex size-12 shrink-0 items-center justify-center rounded-full bg-[var(--wa-green)] text-white" aria-label="Send">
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
