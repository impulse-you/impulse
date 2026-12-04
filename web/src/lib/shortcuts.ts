// A computer's keyboard in Chat, as WhatsApp Web's (issue #242): its shortcuts where Impulse has the same thing,
// Ctrl+Alt on Windows and Linux and Cmd+Ctrl on a Mac as WhatsApp's own help lists them; Esc to close; and a letter
// typed anywhere in a chat starts a message.
import { useEffect, useRef } from 'react'

const mac = () => typeof navigator !== 'undefined' && /Mac/.test(navigator.platform)

/** A shortcut pressed, as "N" or "shift+U", or nothing. Read from the key's place, which Alt does not change. */
export function shortcutOf(e: Pick<KeyboardEvent, 'ctrlKey' | 'altKey' | 'metaKey' | 'shiftKey' | 'code'> & { key?: string; getModifierState?: (key: string) => boolean }, onMac = mac()): string | undefined {
  // AltGr reports Ctrl and Alt both on Windows and Linux, and Windows reports Ctrl+Alt as AltGr on keyboards that have
  // one. So AltGr alone says nothing: what matters is whether the key types a sign (€, @) or a Latin letter other than
  // its own (ę, ń), which is typing. Ctrl+Alt+N that still gives "n" is the shortcut, and so is one that gives the
  // layout's own letter in another script (Г on a Russian keyboard, review of PR #243).
  if (e.getModifierState?.('AltGraph') && e.key && [...e.key].length === 1 && (!/[\p{L}\p{M}]/u.test(e.key) || (/\p{Script=Latin}/u.test(e.key) && e.key.toLowerCase() !== e.code.slice(3).toLowerCase()))) return undefined
  const held = onMac ? e.metaKey && e.ctrlKey : e.ctrlKey && e.altKey
  if (!held || !e.code.startsWith('Key')) return undefined
  return (e.shiftKey ? 'shift+' : '') + e.code.slice(3)
}

/** Listens for `map`'s shortcuts while `on`. */
export function useShortcuts(on: boolean, map: Record<string, () => void>): void {
  const ref = useRef(map)
  ref.current = map
  useEffect(() => {
    if (!on) return
    const k = (e: KeyboardEvent) => {
      const s = shortcutOf(e)
      const f = s ? ref.current[s] : undefined
      if (f) {
        e.preventDefault()
        f()
      }
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [on])
}

/** A plain letter typed outside any field, menu or dialog: the start of a message. */
export function startsTyping(e: Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'altKey' | 'key' | 'target'>): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1 || e.key === ' ') return false
  const t = e.target as Element | null
  return !t?.closest?.('input, textarea, select, button, a, [contenteditable=true], [role=dialog], [role=menu], [role=listbox]')
}
