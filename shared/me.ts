// The signed-in person, as GET /api/me answers (src/web/boot.ts meData). One copy for the web client and the
// Android app, so a field the server adds is known to both.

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
