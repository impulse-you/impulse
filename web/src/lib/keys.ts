// Every name Chat keeps something under in the browser's storage, spelled once. Signing out (clearCaches in
// lib/chat-cache.ts) wipes what is the person's own, found by the prefixes in PERSONAL; what belongs to the device
// (light or dark, the keyboard's height, whether notifications or a passkey were offered) stays with their modules
// and is kept. The strings must never change: what people already have on their phones is kept under them.

const CACHE = 'impulse:chat-cache:'
const DRAFT = 'impulse:draft:'
const READ = 'impulse:chat-read:'
const REPLY = 'impulse:chat-reply:'
const SHAPE = 'impulse:shape:'
const UNSENT = 'impulse:unsent:'

/** Each chat's newest messages, and the chat list under `~list` (lib/chat-cache.ts). localStorage. */
export const CACHE_PREFIX = CACHE
/** A message half written in a chat (components/chat/composer.tsx), also shown on its row in the list. localStorage. */
export const draftKey = (thread: string) => DRAFT + thread
/** When the newest message seen in a chat was sent, for its "new messages" line next time. localStorage. */
export const readKey = (thread: string) => READ + thread
/** A voice note's bars, worked out on the phone from its sound and kept by message (lib/real-shape.ts). localStorage. */
export const shapeKey = (id: string) => SHAPE + id
/** Messages written in a chat that the server has not stored yet, sent again with their ids when it opens (lib/use-chat.ts). localStorage. */
export const unsentKey = (thread: string) => UNSENT + thread
/** The message a reply is being written to, kept with the draft for this visit. sessionStorage. */
export const replyKey = (thread: string) => REPLY + thread
/** A search result or a starred message, for the chat it opens to go to (routes/chat.tsx). sessionStorage. */
export const FIND_KEY = 'impulse:find'
/** The window event that tells a chat already open to go to a starred or found message in it (not a storage key). */
export const FIND_EVENT = 'impulse:find'
/** A chat to open straight on its info screen (the list's "Contact info" and "Group info"). sessionStorage. */
export const OPEN_INFO_KEY = 'impulse:open-info'
/** The chat to open again over the Chats list once the app has loaded its new build (lib/back.ts reloadOverList). sessionStorage. */
export const REOPEN_KEY = 'impulse:reopen'

/** What is the person's own, by prefix in each storage: wiped on signing out, so the next person never sees it. */
export const PERSONAL: { local: readonly string[]; session: readonly string[] } = { local: [CACHE, DRAFT, READ, SHAPE, UNSENT], session: [REPLY] }
