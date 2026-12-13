import { StrictMode } from 'react'
import { PHONE, WIDE } from './lib/width'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRootRoute, createRoute, createRouter, lazyRouteComponent, Outlet, redirect, RouterProvider } from '@tanstack/react-router'
import './styles.css'
import { startFromPage, visitor } from './lib/boot'
import { dropPhoneCopy, keepStartOnPhone, watchKeptList } from './lib/phonecopy'
import { canChat, platform, runningAsApp, watchInstall } from './lib/install'
import { keepFresh } from './lib/fresh'
import { ApiError } from './lib/api'
import { focusHeading } from './lib/page'
import { keepSwipePictures, navTypes, noteNav, reloadOverList, watchAndroidBack, watchEdgeSwipes, watchSteps } from './lib/back'
import { REOPEN_KEY } from './lib/keys'
import { habits } from './lib/habits'
import { Toaster } from './components/ui/toast'
import { startTheme } from './lib/theme'
import { Button } from './components/ui/button'
import { WorkspaceShell } from './components/shell'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      refetchOnWindowFocus: false,
      // An answer of "no" (not signed in, not found, not allowed) is final: asking three more times, with a
      // growing pause between, only kept the page blank for seven seconds. Only a failure to reach the
      // server is tried again, once.
      retry: (failures, err) => !(err instanceof ApiError && err.status < 500) && failures < 1,
    },
  },
})
// The browser's offer to install the app comes once, early: listen for it before anything else is shown.
startTheme()
watchInstall()
// The server sends a signed-in page with its data in it; the app starts from that.
startFromPage(queryClient)
// A page left open, or the app on a home screen, moves itself to a new build when it comes back into view. A start
// drawn from the copy kept on the phone (web/public/sw.js) may be of the build before: it is not reloaded under the
// person's eyes, since the worker keeps the server's new page for the next start.
keepFresh(() => reloadOverList(!backToListByItself()))
// The start is kept on the phone for someone signed in, so the next start draws without waiting for the server.
if (!visitor.signedOut) keepStartOnPhone({ app: runningAsApp(), iphone: platform() === 'ios' })
// Drawn from that copy, a first tap on a row waits for the server's list (lib/phonecopy.ts).
watchKeptList(queryClient, (window as { __bootAt?: number }).__bootAt ?? Date.now())

import { NotFound } from './routes/not-found'
import { pageChanged } from './lib/analytics'
// Each page's code is fetched when that page is opened, not all of it up front: the sign-in page does not
// carry the dashboard's charts, and Settings does not carry the country list. The server sends a page with
// its own code already on the way, and the pages of the workspace are fetched in the background once it is up.
const SignInPage = lazyRouteComponent(() => import('./routes/signin'), 'SignIn')
const SignIn = (p: { mode: 'signin' | 'start' }) => <SignInPage {...p} />
const Profile = lazyRouteComponent(() => import('./routes/profile'), 'Profile')
const Invite = lazyRouteComponent(() => import('./routes/invite'), 'Invite')
const Settings = lazyRouteComponent(() => import('./routes/settings'), 'Settings')
const Vault = lazyRouteComponent(() => import('./routes/vault'), 'Vault')
const Connections = lazyRouteComponent(() => import('./routes/connections'), 'Connections')
const Secure = lazyRouteComponent(() => import('./routes/secure'), 'Secure')
const ConnectLink = lazyRouteComponent(() => import('./routes/connect-link'), 'ConnectLink')
const ConnectWhatsApp = lazyRouteComponent(() => import('./routes/connect-whatsapp'), 'ConnectWhatsApp')
const LinkICloud = lazyRouteComponent(() => import('./routes/link-icloud'), 'LinkICloud')
const Shortcut = lazyRouteComponent(() => import('./routes/shortcut'), 'Shortcut')
const Admin = lazyRouteComponent(() => import('./routes/admin'), 'Admin')
const Design = lazyRouteComponent(() => import('./routes/design'), 'Design')
const PageShare = lazyRouteComponent(() => import('./routes/page-share'), 'PageShare')
const ImpulseChat = lazyRouteComponent(() => import('./routes/chats'), 'ImpulseChatPage')
const GroupChat = lazyRouteComponent(() => import('./routes/chats'), 'GroupChatPage')
const TopicChat = lazyRouteComponent(() => import('./routes/chats'), 'TopicChatPage')
const Chats = lazyRouteComponent(() => import('./routes/chats'), 'ChatsPage')
const JoinGroup = lazyRouteComponent(() => import('./routes/chats'), 'JoinGroupPage')

const root = createRootRoute({ component: Outlet, notFoundComponent: NotFound })
const signin = createRoute({ getParentRoute: () => root, path: '/signin', component: () => <SignIn mode="signin" /> })
const start = createRoute({ getParentRoute: () => root, path: '/start', component: () => <SignIn mode="start" /> })
const profile = createRoute({ getParentRoute: () => root, path: '/profile', component: Profile })
// The step after the profile, in the same frame as sign-in and the profile (not the workspace's bars).
const getStarted = createRoute({ getParentRoute: () => root, path: '/get-started', beforeLoad: () => { throw redirect({ to: '/settings' }) } })
// The step that offered Google after the profile is gone too (the server sends its address on, src/web/boot.ts).
const retiredStep = createRoute({ getParentRoute: () => root, path: '/connect-google', beforeLoad: () => { throw redirect({ to: '/settings' }) } })
const secure = createRoute({ getParentRoute: () => root, path: '/s/$token', component: Secure })
const connectLinkRoute = createRoute({ getParentRoute: () => root, path: '/c/$token', component: ConnectLink })
const connectWa = createRoute({ getParentRoute: () => root, path: '/connect/whatsapp', component: ConnectWhatsApp })
const linkICloud = createRoute({ getParentRoute: () => root, path: '/link-icloud', component: LinkICloud })
const shortcut = createRoute({ getParentRoute: () => root, path: '/shortcut', component: Shortcut })
const invite = createRoute({ getParentRoute: () => root, path: '/invite/$code', component: Invite })
const pageShare = createRoute({ getParentRoute: () => root, path: '/p/$id/share', component: PageShare })
const workspace = createRoute({
  getParentRoute: () => root,
  id: 'workspace',
  component: () => (
    <WorkspaceShell>
      <Outlet />
    </WorkspaceShell>
  ),
})
// One rule: opened from its own icon, the app starts on Chats; opened in a browser, on Settings. On a phone it
// stays on the Chats list, as WhatsApp does, and one tap opens a chat (owner, 2026-12-08: the list showing for a
// moment and then the chat jumping in over it made the start feel slower than WhatsApp's). This replaces opening
// straight on the chat, on iPhone and Android alike. A computer, which shows the list and the chat side by side,
// still starts on the chat.
/*
 * Where to go once the Chats list beneath has been drawn, when the app was opened straight onto a chat (a
 * notification, a link, a new build loaded over a chat; below). An iPhone's swipe back shows a picture of the page
 * underneath taken as it was left: a list never drawn shows white (owner's recording, 2026-12-03), so the
 * list is drawn first and the chat opened over it a frame later.
 */
let launchTo: string | undefined
/*
 * Android, opened straight onto a chat (a notification, a link), opens on it with no list drawn first (owner,
 * 2026-12-05: the list showing for a moment before the chat). Its Back has no picture to take, and is answered by our own watcher (lib/back.ts
 * watchAndroidBack), which goes to the list when none is under the chat. Where that watcher cannot be made (a
 * Chrome before CloseWatcher), the list is still put beneath, or Back would close the app.
 */
const backToListByItself = () => habits() === 'android' && 'CloseWatcher' in window
const index = createRoute({
  getParentRoute: () => root,
  path: '/',
  beforeLoad: () => {
    const app = matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true
    if (app && matchMedia(PHONE).matches) throw redirect({ to: '/chats', replace: true })
    throw redirect({ to: app ? '/chat' : '/settings', replace: true })
  },
})
// Chat only where it can alert the person (lib/install.ts): elsewhere it is Settings, which offers the install.
const chatOnly = () => {
  if (!canChat()) {
    // A phone's browser tab may still hold notifications from an app removed since: they stop here.
    void import('./lib/push').then((p) => p.dropHere())
    throw redirect({ to: '/settings', replace: true })
  }
}
/**
 * A hotel guide's Book button opens /chat?draft=<words> for someone who talks to Impulse in the app: the words go
 * into the box as a draft, for them to send, as WhatsApp types them in that app. The address is then made plain.
 */
const takeDraft = ({ search }: { search: Record<string, unknown> }) => {
  chatOnly()
  if (typeof search.draft !== 'string' || !search.draft.trim()) return
  try {
    localStorage.setItem('impulse:draft:impulse', search.draft.slice(0, 2000))
  } catch {
    /* storage refused: the chat opens with an empty box */
  }
  throw redirect({ to: '/chat', replace: true })
}
const chat = createRoute({ getParentRoute: () => workspace, path: '/chat', beforeLoad: takeDraft, component: ImpulseChat })
const groupChat = createRoute({ getParentRoute: () => workspace, path: '/chat/$id', beforeLoad: chatOnly, component: GroupChat })
// A thread of the person's chat with Impulse (issue #374), opened over the chat from a tap.
const topicChat = createRoute({ getParentRoute: () => workspace, path: '/chat/topic/$id', beforeLoad: chatOnly, component: TopicChat })
// A group's invite link is opened wherever the phone opens links (an iPhone never opens one in the Home Screen app),
// so joining works in any browser; the page then says where the chat is.
const joinGroup = createRoute({ getParentRoute: () => workspace, path: '/chat/join/$code', component: JoinGroup })
// The list is a screen of its own on a phone; on a computer it is always beside the conversation.
const chats = createRoute({ getParentRoute: () => workspace, path: '/chats', beforeLoad: () => { chatOnly(); if (matchMedia(WIDE).matches) throw redirect({ to: '/chat', replace: true }) }, component: Chats })
const settings = createRoute({ getParentRoute: () => workspace, path: '/settings', component: Settings })
// Settings' own pages, a row on Settings each (routes/settings-pages.tsx). They come in Settings' own file of code, so
// a row opens its page at once. A new page is one line here and one row there.
const settingsPage = <P extends `/settings/${string}`>(path: P, page: Exclude<keyof typeof import('./routes/settings'), 'Settings'>) => createRoute({ getParentRoute: () => workspace, path, component: lazyRouteComponent(() => import('./routes/settings'), page) })
const settingsPages = [
  settingsPage('/settings/general', 'GeneralPage'),
  settingsPage('/settings/privacy', 'PrivacyPage'),
  settingsPage('/settings/export', 'ExportPage'),
  settingsPage('/settings/account-management', 'AccountManagementPage'),
] as const
// What Impulse knows had a page here until it went (as Instinct has none). Its address may sit in a message already
// sent, so it lands on Account management, where deleting imported data (External data) now is, as in Instinct. The server answers the same (boot.ts).
const retiredMemory = createRoute({ getParentRoute: () => workspace, path: '/settings/memory', beforeLoad: () => { throw redirect({ to: '/settings/account-management', replace: true }) } })
// Reminders and routines had a page too, gone for the same reason: reminders are listed and cancelled by asking
// Impulse. Its address lands on Settings.
const retiredReminders = createRoute({ getParentRoute: () => workspace, path: '/settings/reminders', beforeLoad: () => { throw redirect({ to: '/settings', replace: true }) } })
const vault = createRoute({ getParentRoute: () => workspace, path: '/vault', component: Vault })
// What Impulse is doing and suggests (R2.22), and each task's own page, which a link in a message opens.
const tasksList = createRoute({ getParentRoute: () => workspace, path: '/tasks', component: lazyRouteComponent(() => import('./routes/tasks'), 'TasksPage') })
const TaskPage = lazyRouteComponent(() => import('./routes/tasks'), 'TaskPage')
const task = createRoute({ getParentRoute: () => workspace, path: '/t/$id', component: function Task() {
  const { id } = task.useParams()
  return <TaskPage id={id} />
} })
const connections = createRoute({ getParentRoute: () => workspace, path: '/connections', component: Connections })
const admin = createRoute({ getParentRoute: () => workspace, path: '/admin', component: Admin })
// The design system's catalog, for the owner (issue #394, docs/design.md).
const design = createRoute({ getParentRoute: () => workspace, path: '/design', component: Design })

const routeTree = root.addChildren([signin, start, secure, connectLinkRoute, connectWa, linkICloud, shortcut, profile, getStarted, retiredStep, invite, pageShare, index, workspace.addChildren([chat, joinGroup, topicChat, groupChat, chats, settings, ...settingsPages, retiredMemory, retiredReminders, vault, tasksList, task, connections, admin, design])])
/** Something in a page broke while drawing. Say so plainly and offer the way out, not a blank screen. */
function Broken({ reset }: { reset: () => void }) {
  return (
    <main id="main" role="alert" className="mx-auto flex min-h-dvh max-w-sm flex-col items-center justify-center px-5 text-center">
      <h1 className="font-serif text-title">Something went wrong</h1>
      <p className="mt-2 text-ink-soft">This page hit a problem. Your account is fine. Try again, or reload.</p>
      <div className="mt-6 flex gap-2">
        <Button onClick={reset}>Try again</Button>
        <Button variant="outline" onClick={() => window.location.reload()}>Reload</Button>
      </div>
    </main>
  )
}

/*
 * Opened straight onto a chat on a phone (Android reopening the app where it was left, a notification, a link):
 * the Chats list is put beneath it first, so the phone's Back goes to the list as it does after a normal start,
 * instead of closing the app (owner, 2026-12-03). Once per tab, so a reload does not stack another list.
 */
try {
  const p = location.pathname
  // The new build, loaded on the list from a chat over it (lib/back.ts reloadOverList): the chat goes back over the list.
  const again = sessionStorage.getItem(REOPEN_KEY)
  sessionStorage.removeItem(REOPEN_KEY)
  if (again && /^\/chat(\/(?!join\/)|$|\?|#)/.test(again) && p === '/chats' && matchMedia(PHONE).matches && !backToListByItself()) launchTo = again
  else if (/^\/chat(\/(?!join\/)|$)/.test(p) && matchMedia(PHONE).matches && !backToListByItself() && !sessionStorage.getItem('impulse:list-beneath')) {
    sessionStorage.setItem('impulse:list-beneath', '1')
    launchTo = p + location.search + location.hash
    history.replaceState(null, '', '/chats')
  }
} catch {
  /* Back closes the app from here, as before */
}

// Scroll places are kept per history step, as the router does by default, except that a step a closable panel adds
// for the same page (lib/back.ts, marked `overlay`) shares the place of the step it was opened from. Kept apart,
// closing the panel restored the place from before it opened, so the conversation jumped up by the panel's height
// and hid the last message (the owner's recording, 2026-12-04); kept per page instead, a page opened from a link
// landed where it was last scrolled rather than at the top.
const stepOf = new Map<string, string>()
const scrollKey = (location: { pathname: string; href: string; state: unknown }) => {
  const state = (location.state ?? {}) as { __TSR_key?: string; overlay?: boolean }
  if (state.overlay) return stepOf.get(location.pathname) ?? location.pathname
  const own = state.__TSR_key || location.href
  stepOf.set(location.pathname, own)
  return own
}
export const router = createRouter({ routeTree, defaultPreload: 'intent', scrollRestoration: true, getScrollRestorationKey: scrollKey, defaultErrorComponent: Broken, defaultViewTransition: { types: navTypes } })
keepSwipePictures(router as never)
watchEdgeSwipes()
watchSteps(router as never, habits() === 'ios')
watchAndroidBack(router as never, habits() === 'android')

// After a deploy, a tab left open may ask for a piece of the app that no longer exists. Load the new app
// once, rather than fail.
window.addEventListener('vite:preloadError', () => {
  if (sessionStorage.getItem('impulse-reloaded')) return
  sessionStorage.setItem('impulse-reloaded', '1')
  // The start kept on the phone names the files that are gone: dropped first, so the reload is the server's build.
  void dropPhoneCopy().then(() => window.location.reload())
})

// Whether the page was reached through the history (Back, Forward, the iPhone's edge swipe) rather than as a new
// step: then it is put back as it was left, not started again from its top (lib/page.ts focusHeading).
let throughHistory = false
router.history.subscribe(({ action }) => void (throughHistory = action.type === 'BACK' || action.type === 'FORWARD' || action.type === 'GO'))

// Analytics on public pages only (see lib/analytics.ts).
pageChanged(location.pathname)
router.subscribe('onResolved', ({ toLocation, fromLocation }) => {
  pageChanged(toLocation.pathname)
  noteNav(fromLocation?.pathname, toLocation.pathname)
  if (launchTo && toLocation.pathname === '/chats') {
    const to = launchTo
    launchTo = undefined
    // Once its chats are drawn (at once from the phone's copy; the first time, when the server answers, at most
    // a second), the chat goes over it. The iPhone's picture of the list, shown under a swipe back, is taken as
    // the chat opens, of what has reached the screen by then: at a cold start two frames were sometimes too few
    // and the picture came out blank (owner, 2026-12-03). So: its fonts in, two frames, and a tenth of a second.
    const since = performance.now()
    const go = () => void router.navigate({ href: to, viewTransition: false })
    const settled = () => requestAnimationFrame(() => requestAnimationFrame(() => window.setTimeout(go, 100)))
    // Its pictures too (Impulse's face, a group's): on the first open after a deploy they are fetched again, and the
    // picture taken without them showed the list flashing as the first swipe back ended (owner, 2026-12-05). Two
    // seconds at most, so a picture that never comes does not hold the chat back.
    const pictures = () => [...document.querySelectorAll<HTMLImageElement>('ul[data-ready] img')].map((i) => i.decode().catch(() => {}))
    const pause = (ms: number) => new Promise((r) => window.setTimeout(r, ms))
    const drawn = () => void Promise.all([Promise.race([document.fonts?.ready ?? Promise.resolve(), pause(300)]), Promise.race([Promise.all(pictures()), pause(2000)])]).then(settled)
    const wait = () => (document.querySelector('ul[data-ready]') || performance.now() - since > 1000 ? drawn() : requestAnimationFrame(wait))
    wait()
  }
  // Moving between pages inside the app: start the keyboard and the screen reader at the new page's heading.
  if (fromLocation && fromLocation.pathname !== toLocation.pathname) focusHeading(throughHistory ? { from: fromLocation.pathname } : undefined)
})

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}
declare module '@tanstack/history' {
  interface HistoryState {
    /** A page of Settings opened from its row, so Settings is the step beneath it (routes/settings-pages.tsx). */
    fromSettings?: boolean
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
      <Toaster />
    </QueryClientProvider>
  </StrictMode>,
)
