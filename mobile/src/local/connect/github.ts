// GitHub, connected from the phone by its device flow: the Impulse GitHub App's client ID and nothing else. The app
// shows a short code (copied for the person) and opens github.com/login/device, where they enter it and say yes; the
// app hears the answer by asking GitHub every few seconds until then. Tokens from the device flow refresh with the
// client ID alone. Works in Expo Go too.
import { Alert } from 'react-native'
import * as Clipboard from 'expo-clipboard'
import * as WebBrowser from 'expo-web-browser'
import { CLIENTS } from './clients'
import { addProvider, connected, tokenFor, type Tokens } from './accounts'

const post = async (url: string, body: Record<string, string>) => {
  const r = await fetch(url, { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify(body) })
  return (await r.json()) as Record<string, unknown>
}
const tokensOf = (d: Record<string, unknown>, old?: Tokens): Tokens => ({
  access: String(d.access_token),
  refresh: typeof d.refresh_token === 'string' ? d.refresh_token : old?.refresh,
  ...(typeof d.expires_in === 'number' ? { expiresAt: Date.now() + d.expires_in * 1000 } : {}),
})
const pause = (s: number) => new Promise((r) => setTimeout(r, s * 1000))

addProvider({
  id: 'github',
  name: 'GitHub',
  description: 'Issues, pull requests and notifications',
  available: () => !!CLIENTS.github,
  async connect() {
    const d = await post('https://github.com/login/device/code', { client_id: CLIENTS.github })
    if (typeof d.user_code !== 'string') throw new Error('GitHub did not give a code. Please try again.')
    const code = d.user_code
    await Clipboard.setStringAsync(code).catch(() => undefined)
    await new Promise<void>((resolve) =>
      Alert.alert('Connect GitHub', `Your code is ${code}, and it is copied. Enter it on the GitHub page that opens, then come back here.`, [
        { text: 'Open GitHub', onPress: () => void WebBrowser.openBrowserAsync(String(d.verification_uri)).finally(resolve) },
      ]),
    )
    let wait = Number(d.interval ?? 5)
    const until = Date.now() + Number(d.expires_in ?? 900) * 1000
    while (Date.now() < until) {
      await pause(wait)
      const t = await post('https://github.com/login/oauth/access_token', { client_id: CLIENTS.github, device_code: String(d.device_code), grant_type: 'urn:ietf:params:oauth:grant-type:device_code' })
      if (typeof t.access_token === 'string') {
        const me = (await (await fetch('https://api.github.com/user', { headers: { authorization: `Bearer ${t.access_token}`, accept: 'application/vnd.github+json' } })).json()) as { login?: string }
        return { label: me.login ?? 'GitHub account', tokens: tokensOf(t) }
      }
      if (t.error === 'slow_down') wait += 5
      else if (t.error !== 'authorization_pending') throw new Error(t.error === 'access_denied' ? 'GitHub was not connected.' : 'The code ran out. Please connect again.')
    }
    throw new Error('The code ran out. Please connect again.')
  },
  async refresh(old) {
    const t = await post('https://github.com/login/oauth/access_token', { client_id: CLIENTS.github, grant_type: 'refresh_token', refresh_token: old.refresh! })
    if (typeof t.access_token !== 'string') throw new Error('GitHub refused to refresh.')
    return tokensOf(t, old)
  },
})

/** A GitHub API call for the first working GitHub account. */
export async function github<T>(path: string): Promise<T | undefined> {
  const [a] = await connected('github')
  if (!a) return undefined
  const token = await tokenFor(a)
  if (!token) return undefined
  const r = await fetch(`https://api.github.com${path}`, { headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' } })
  if (!r.ok) throw new Error(`GitHub answered ${r.status}.`)
  return (await r.json()) as T
}

/** What waits for the person on GitHub: unread notifications, reviews asked of them, issues on them. */
export async function onMyPlate(): Promise<string[]> {
  const lines: string[] = []
  const notes = (await github<Array<{ reason: string; subject: { title: string; type: string }; repository: { full_name: string } }>>('/notifications?per_page=15')) ?? []
  for (const n of notes) lines.push(`${n.subject.type} in ${n.repository.full_name}: ${n.subject.title} (${n.reason.replace(/_/g, ' ')})`)
  const me = await github<{ login: string }>('/user')
  if (me) {
    const reviews = await github<{ items: Array<{ title: string; html_url: string }> }>(`/search/issues?q=${encodeURIComponent(`is:open is:pr review-requested:${me.login}`)}&per_page=10`)
    for (const p of reviews?.items ?? []) lines.push(`Review asked of you: ${p.title} ${p.html_url}`)
    const mine = await github<{ items: Array<{ title: string; html_url: string }> }>(`/search/issues?q=${encodeURIComponent(`is:open assignee:${me.login}`)}&per_page=10`)
    for (const i of mine?.items ?? []) lines.push(`Assigned to you: ${i.title} ${i.html_url}`)
  }
  return lines
}
