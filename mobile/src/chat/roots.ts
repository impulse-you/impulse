// The message a new thread is started on, kept for the thread's screen to show until the server has made the thread
// (the person swiped it, and nothing has been sent in the thread yet). Memory only: it is shown again from the server
// once the thread exists.
import type { ChatItem } from '@shared/chat'

const roots = new Map<string, ChatItem>()
export const keepRoot = (item: ChatItem) => void roots.set(item.id, item)
export const rootOf = (id: string | undefined): ChatItem | undefined => (id ? roots.get(id) : undefined)
