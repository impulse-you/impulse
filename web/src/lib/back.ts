// Back, as a phone means it (issue #197). In WhatsApp the Back button (Android) and the swipe from the left
// edge (iPhone) first close whatever is open on top of the chat (a menu, the photo viewer, a sheet) and only
// then leave the chat. A web app gets that by making each of those an entry in the browser's history: Back
// pops the entry, and the thing closes.
//
// Also here: which way the screen should move between the chat list and a chat, for the slide between them.
import { useEffect, useRef } from 'react'
import { useRouter } from '@tanstack/react-router'

/**
 * While `open`, Back closes it (calls `onClose`) and goes no further. Closing it any other way takes its
 * entry back out of the history, so Back never has to be pressed twice.
 */
export function useBackClose(open: boolean, onClose: () => void): void {
  const router = useRouter()
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    if (!open) return
    let popped = false
    const here = router.history.location
    router.history.push(here.href, { ...here.state, overlay: true } as never)
    const onPop = () => {
      popped = true
      close.current()
    }
    window.addEventListener('popstate', onPop)
    return () => {
      window.removeEventListener('popstate', onPop)
      if (!popped) router.history.back()
    }
  }, [open, router])
}

const chatPath = (p: string) => /^\/chat(\/|$)/.test(p)

let edgeTouchAt = 0
/** Notes touches that start at the screen's left edge: iOS's own swipe back, which animates the screen itself. */
export function watchEdgeSwipes(): void {
  window.addEventListener('touchstart', (e) => {
    const t = e.touches[0]
    if (t && t.clientX < 30) edgeTouchAt = Date.now()
  }, { passive: true })
}

/**
 * How the screen should move for a change of page: a chat slides in over the list and back out. Anything else
 * changes at once. When iOS has just moved the screen itself for an edge swipe, ours is skipped: it would
 * play a second time.
 */
export function navTypes(i: { fromLocation?: { pathname: string }; toLocation: { pathname: string }; pathChanged: boolean }): string[] | false {
  const from = i.fromLocation?.pathname
  const to = i.toLocation.pathname
  if (!i.pathChanged || !from || typeof matchMedia === 'undefined' || !matchMedia('(max-width: 639px)').matches) return false
  if (Date.now() - edgeTouchAt < 900) return false
  if (from === '/chats' && chatPath(to)) return ['chat-in']
  if (chatPath(from) && to === '/chats') return ['chat-out']
  return false
}

let beneath = false
/** Whether the chat list is the entry under the chat that is open: then Back is simply "go back". */
export const listBeneath = () => beneath
export function noteNav(from: string | undefined, to: string): void {
  if (chatPath(to)) beneath = from === '/chats' ? true : from && chatPath(from) ? beneath : false
  else beneath = false
}
