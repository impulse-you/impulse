// The workspace's calls to the app server. Errors carry the server's message.
export class ApiError extends Error {
  status: number
  data: Record<string, unknown>
  constructor(message: string, status: number, data: Record<string, unknown>) {
    super(message)
    this.status = status
    this.data = data
  }
}

export async function api<T = Record<string, unknown>>(path: string, body?: unknown, method?: string): Promise<T> {
  const r = await fetch(`/api${path}`, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    credentials: 'same-origin',
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const data = (await r.json().catch(() => ({}))) as Record<string, unknown>
  if (!r.ok) throw new ApiError(String(data.error ?? 'Something went wrong.'), r.status, data)
  return data as T
}

export interface Me {
  /** Present for the owner: shows the dashboard link. */
  admin?: boolean
  user: {
    id: string
    phone: string
    name: string | null
    email: string | null
    status: 'waitlist' | 'active' | 'deleted'
    agentEmail: string | null
    timeZone: string
    country: string | null
    homeChannel: string | null
    /** Has written to Impulse at least once. */
    chatted?: boolean
    /** Has installed Impulse on a phone (recorded once, for the admin dashboard). */
    appInstalled?: boolean
    trainingOptIn: boolean
    connectionsOn: boolean
    autopayLimit: number
    /** The currency the no-ask limit is in, with its symbol, its name in words and the highest limit; null where it is not offered. */
    currency: { code: string; symbol: string; name: string; max: number } | null
  }
  channels: Array<{ channel: string; address: string }>
  numbers: { whatsapp?: string; telegram?: string; imessage?: string; call?: string }
}
