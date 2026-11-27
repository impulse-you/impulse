// Google Tag Manager, on the public and sign-up pages only. It is never present where secrets are
// typed or shown (the vault, secure links, the workspace, the dashboard): a third-party script has no
// business on a page with a card form. If it was loaded earlier in this visit, entering such a page
// reloads once so the page starts clean. No phone numbers or names are ever sent.
const GTM_ID = 'GTM-TKGTM48V'
const PUBLIC = [/^\/signin$/, /^\/start$/, /^\/invite\//, /^\/profile$/, /^\/get-started$/, /^\/connect\/whatsapp$/, /^\/shortcut$/]

declare global {
  interface Window {
    dataLayer?: unknown[]
  }
}

const allowed = (path: string) => PUBLIC.some((p) => p.test(path))
let loaded = false

function load() {
  if (loaded || location.hostname === 'localhost') return
  loaded = true
  window.dataLayer = window.dataLayer || []
  window.dataLayer.push({ 'gtm.start': Date.now(), event: 'gtm.js' })
  // Fetched once the page has drawn and the browser is idle: counting visits must not slow the visit.
  const add = () => {
    const s = document.createElement('script')
    s.async = true
    s.src = `https://www.googletagmanager.com/gtm.js?id=${GTM_ID}`
    document.head.appendChild(s)
  }
  const idle = (window as { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => number }).requestIdleCallback
  if (idle) idle(add, { timeout: 4000 })
  else setTimeout(add, 2000)
}

/** Call on every page change. */
export function pageChanged(path: string) {
  if (!allowed(path)) {
    if (loaded) location.replace(location.href) // start the private page without the tag
    return
  }
  load()
  window.dataLayer?.push({ event: 'page_view', page_path: path })
}

/** A step in the sign-up funnel (no personal details). */
export function track(event: 'code_requested' | 'signed_in' | 'profile_saved' | 'channel_chosen', detail: Record<string, string | boolean> = {}) {
  if (loaded) window.dataLayer?.push({ event, ...detail })
}
