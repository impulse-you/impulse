// Accounts connected from the phone: Google and GitHub, signed in on the phone with no secret (clients.ts). Their
// tokens live in the phone's keystore under a key named in the accounts table, never in the database, the export or
// a prompt. The Connectors screen draws from /connectors, answered here; a provider whose client this build lacks is
// not offered.
import * as SecureStore from 'expo-secure-store'
import { accounts, notes, type Account } from '../db/repo'
import { onErase } from '../erasers'
import { route } from '../routes'

export interface Tokens { access: string; refresh?: string | undefined; expiresAt?: number | undefined }

export interface Provider {
  id: 'google' | 'github'
  name: string
  description: string
  /** This build can sign in to it (it carries a client), here (not Expo Go, where Google cannot return). */
  available(): boolean
  /** Signs in, answering the account's label (its email or login) and its tokens. */
  connect(): Promise<{ label: string; tokens: Tokens }>
  /** A fresh access token from a refresh token, when the provider uses them. */
  refresh?(t: Tokens): Promise<Tokens>
  revoke?(t: Tokens): Promise<void>
}

const providers = new Map<string, Provider>()
export function addProvider(p: Provider) {
  providers.set(p.id, p)
}

const keyFor = (provider: string) => `account.${provider}.${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`

export async function connect(provider: string): Promise<string> {
  const p = providers.get(provider)
  if (!p?.available()) throw new Error('That account cannot be connected from this build.')
  const { label, tokens } = await p.connect()
  const had = (await accounts.list()).find((a) => a.provider === provider && a.label === label)
  const secretKey = had?.secretKey ?? keyFor(provider)
  await SecureStore.setItemAsync(secretKey, JSON.stringify(tokens))
  await accounts.add({ provider, label, secretKey })
  return label
}

/** An access token for the account, refreshed when it has run out. A refused refresh marks the account broken. */
export async function tokenFor(a: Account): Promise<string | undefined> {
  const raw = await SecureStore.getItemAsync(a.secretKey)
  if (!raw) return undefined
  let t = JSON.parse(raw) as Tokens
  if (t.expiresAt && t.expiresAt - 60_000 < Date.now()) {
    const p = providers.get(a.provider)
    if (!p?.refresh || !t.refresh) return undefined
    try {
      t = await p.refresh(t)
      await SecureStore.setItemAsync(a.secretKey, JSON.stringify(t))
    } catch {
      await accounts.broken(a.id)
      return undefined
    }
  }
  return t.access
}

/** The connected, working accounts of a provider. */
export async function connected(provider: string): Promise<Account[]> {
  return (await accounts.list()).filter((a) => a.provider === provider && !a.broken)
}

export async function disconnect(a: Account): Promise<void> {
  const raw = await SecureStore.getItemAsync(a.secretKey)
  const p = providers.get(a.provider)
  if (raw && p?.revoke) await p.revoke(JSON.parse(raw) as Tokens).catch(() => undefined)
  await SecureStore.deleteItemAsync(a.secretKey).catch(() => undefined)
  await accounts.remove(a.id)
}

route('GET', /^\/connectors$/, async () => {
  const all = await accounts.list()
  return {
    status: 200,
    body: {
      connectors: [...providers.values()].map((p) => {
        const mine = all.filter((a) => a.provider === p.id)
        return { id: p.id, name: p.name, description: p.description, connected: mine.length > 0, accounts: mine.map((a) => a.label), broken: mine.filter((a) => a.broken).map((a) => a.label), available: p.available() }
      }),
    },
  }
})

route('POST', /^\/connectors\/(\w+)\/disconnect$/, async ({ params, body }) => {
  const mine = (await accounts.list()).filter((a) => a.provider === params[0] && (typeof body.account !== 'string' || a.label === body.account))
  for (const a of mine) await disconnect(a)
  // What came from the account goes with it.
  if (!(await accounts.list()).some((a) => a.provider === params[0])) await notes.forgetImported()
  return { status: 200, body: {} }
})

onErase(async () => {
  for (const a of await accounts.list()) await disconnect(a).catch(() => undefined)
})
