import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRootRoute, createRoute, createRouter, Outlet, redirect, RouterProvider } from '@tanstack/react-router'
import './styles.css'
import { startFromPage } from './lib/boot'
import { SignIn } from './routes/signin'
import { Profile } from './routes/profile'
import { GetStarted } from './routes/get-started'
import { Invite } from './routes/invite'
import { Settings } from './routes/settings'
import { Vault } from './routes/vault'
import { Connections } from './routes/connections'
import { Secure } from './routes/secure'
import { ConnectLink } from './routes/connect-link'
import { ConnectWhatsApp } from './routes/connect-whatsapp'
import { Shortcut } from './routes/shortcut'
import { WorkspaceShell } from './components/shell'

const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 15_000, refetchOnWindowFocus: false } } })
// The server sends a signed-in page with its data in it; the app starts from that.
startFromPage(queryClient)

import { Admin } from './routes/admin'
import { NotFound } from './routes/not-found'
import { pageChanged } from './lib/analytics'
const root = createRootRoute({ component: Outlet, notFoundComponent: NotFound })
const signin = createRoute({ getParentRoute: () => root, path: '/signin', component: () => <SignIn mode="signin" /> })
const start = createRoute({ getParentRoute: () => root, path: '/start', component: () => <SignIn mode="start" /> })
const profile = createRoute({ getParentRoute: () => root, path: '/profile', component: Profile })
const getStarted = createRoute({ getParentRoute: () => root, path: '/get-started', component: GetStarted })
const secure = createRoute({ getParentRoute: () => root, path: '/s/$token', component: Secure })
const connectLinkRoute = createRoute({ getParentRoute: () => root, path: '/c/$token', component: ConnectLink })
const connectWa = createRoute({ getParentRoute: () => root, path: '/connect/whatsapp', component: ConnectWhatsApp })
const shortcut = createRoute({ getParentRoute: () => root, path: '/shortcut', component: Shortcut })
const invite = createRoute({ getParentRoute: () => root, path: '/invite/$code', component: Invite })
const workspace = createRoute({
  getParentRoute: () => root,
  id: 'workspace',
  component: () => (
    <WorkspaceShell>
      <Outlet />
    </WorkspaceShell>
  ),
})
const index = createRoute({ getParentRoute: () => root, path: '/', beforeLoad: () => { throw redirect({ to: '/settings' }) } })
const settings = createRoute({ getParentRoute: () => workspace, path: '/settings', component: Settings })
const vault = createRoute({ getParentRoute: () => workspace, path: '/vault', component: Vault })
const connections = createRoute({ getParentRoute: () => workspace, path: '/connections', component: Connections })
const admin = createRoute({ getParentRoute: () => workspace, path: '/admin', component: Admin })

const routeTree = root.addChildren([signin, start, secure, connectLinkRoute, connectWa, shortcut, profile, getStarted, invite, index, workspace.addChildren([settings, vault, connections, admin])])
export const router = createRouter({ routeTree, defaultPreload: 'intent' })

// Analytics on public pages only (see lib/analytics.ts).
pageChanged(location.pathname)
router.subscribe('onResolved', ({ toLocation }) => pageChanged(toLocation.pathname))

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
)
