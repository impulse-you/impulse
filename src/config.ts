// Every setting the app reads, in one place. Values come from the
// environment (.env in development). A missing optional key turns its
// feature off rather than crashing the process; `need()` is for keys a code
// path cannot run without.
const env = process.env

function opt(name: string): string | undefined {
  const v = env[name]
  return v && v !== 'REPLACE_ME' ? v : undefined
}

export function need(name: string): string {
  const v = opt(name)
  if (!v) throw new Error(`${name} is not set (see .env.example and docs/setup.md)`)
  return v
}

/**
 * The database's two addresses. `DATABASE_URL` is the one ordinary queries use, and may be a connection pooler in
 * transaction mode (PgBouncer), which hands each transaction whatever server connection is free.
 * `DATABASE_URL_DIRECT` is the database itself, for what keeps state on its connection and so must keep its own:
 * session advisory locks (the leader's, the passes', the migrations'), LISTEN, and `SET` that outlives one
 * transaction. Unset, it is `DATABASE_URL`, as when no pooler is in front. docs/setup.md says how to turn one on.
 *
 * The connections each copy of the app holds, the one place they are counted:
 *  - pooled: up to IMPULSE_DB_POOL (10) for queries and transactions (db/pool.ts);
 *  - direct: 3 held for as long as the copy runs: the leader's lock (leader.ts), the passes' locks (passes.ts) and
 *    LISTEN (db/listen.ts); and 1 more while the copy starts, for the migrations (scripts/migrate.ts).
 * So n copies hold up to 10n pooled and 3n (briefly 4n) direct. Without a pooler both are on the database, 13n in
 * all, and Postgres's max_connections (100 by default) is reached at about 7 copies. With one, the database sees 3n
 * direct plus the pooler's own pool, whatever n is, so about 30 copies fit in the same 100.
 */
export function databaseUrls(): { pooled: string; direct: string; pooler: boolean } {
  const pooled = need('DATABASE_URL')
  const direct = opt('DATABASE_URL_DIRECT') ?? pooled
  return { pooled, direct, pooler: direct !== pooled }
}

export const config = {
  siteUrl: opt('SITE_URL') ?? 'https://impulse.you',
  appUrl: opt('APP_URL') ?? 'http://localhost:3100',
  /** The public base URL webhooks and links use (the tunnel in development). */
  publicUrl: opt('PUBLIC_URL') ?? 'https://app.impulse.you',
  port: Number(opt('PORT') ?? 3100),
  sessionSecret: opt('SESSION_SECRET'),
  databaseUrl: opt('DATABASE_URL'),
  devCodes: env.IMPULSE_DEV_CODES === '1',

  anthropicKey: opt('ANTHROPIC_API_KEY'),
  e2bKey: opt('E2B_API_KEY'),
  openaiKey: opt('OPENAI_API_KEY'),
  openaiProject: opt('OPENAI_PROJECT_ID'),

  whatsapp: {
    token: opt('WHATSAPP_ACCESS_TOKEN'),
    phoneNumberId: opt('WHATSAPP_PHONE_NUMBER_ID'),
    appSecret: opt('WHATSAPP_APP_SECRET'),
    verifyToken: opt('WHATSAPP_VERIFY_TOKEN'),
    signinPhoneNumberId: opt('WHATSAPP_SIGNIN_PHONE_NUMBER_ID'),
    signinTemplate: opt('WHATSAPP_SIGNIN_TEMPLATE'),
  },
  twilio: {
    sid: opt('TWILIO_ACCOUNT_SID'),
    token: opt('TWILIO_AUTH_TOKEN'),
    from: opt('TWILIO_FROM_NUMBER'),
  },
  telegram: {
    token: opt('TELEGRAM_BOT_TOKEN'),
    secret: opt('TELEGRAM_WEBHOOK_SECRET'),
  },
  /** Notifications from the Impulse app (issue #172). Without the keys they are off: messages go to other apps. */
  push: {
    publicKey: opt('VAPID_PUBLIC_KEY'),
    privateKey: opt('VAPID_PRIVATE_KEY'),
    subject: opt('VAPID_SUBJECT') ?? 'mailto:ops@impulse.you',
  },
  linq: {
    key: opt('LINQ_API_KEY'),
    secret: opt('LINQ_WEBHOOK_SECRET'),
  },
  resend: {
    key: opt('RESEND_API_KEY'),
    secret: opt('RESEND_WEBHOOK_SECRET'),
    mailDomain: opt('MAIL_DOMAIN') ?? 'mail.impulse.you',
  },
  r2: {
    accountId: opt('R2_ACCOUNT_ID'),
    accessKeyId: opt('R2_ACCESS_KEY_ID'),
    secretAccessKey: opt('R2_SECRET_ACCESS_KEY'),
    bucket: opt('R2_BUCKET') ?? 'impulse-dev',
  },
  turnstile: {
    siteKey: opt('TURNSTILE_SITE_KEY'),
    secret: opt('TURNSTILE_SECRET_KEY'),
  },
  /**
   * Notifications to the Android app, through Firebase Cloud Messaging (web/fcm.ts). A service account that may
   * send in the Firebase project, as JSON or base64 of it. When the Firebase project is the one the other Google
   * keys belong to, GCP_SERVICE_ACCOUNT_KEY serves and this is left unset. The project is the key's own unless
   * FCM_PROJECT_ID names another. Neither key set: no notifications are sent to phones.
   */
  fcm: {
    serviceAccountKey: opt('FCM_SERVICE_ACCOUNT_KEY') ?? (opt('FCM_PROJECT_ID') ? opt('GCP_SERVICE_ACCOUNT_KEY') : undefined),
    projectId: opt('FCM_PROJECT_ID'),
  },
  /**
   * The Android app (issue #348). Its package and the fingerprints of the keys it is signed with tell Android that
   * the app and this site are one (/.well-known/assetlinks.json), so Impulse links open in the app. `minBuild` is
   * the oldest build still served: an older one is told to update.
   */
  android: {
    appId: opt('ANDROID_APP_ID') ?? 'you.impulse.app',
    certs: (opt('ANDROID_CERT_SHA256') ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    minBuild: Number(opt('ANDROID_MIN_BUILD') ?? 1) || 1,
  },
  /**
   * Notifications to the iPhone app, through Apple's push service (web/apns.ts, issue #392): the push key Apple gives
   * the team (the .p8 file's text, or base64 of it), its id and the team's id. The topic is the app's bundle id.
   * Not all three set: no notifications are sent to iPhones, and the app says they are unavailable. `host` and
   * `sandboxHost` stand in for Apple's two addresses in tests only.
   */
  apns: {
    key: opt('APNS_KEY') as string | undefined,
    keyId: opt('APNS_KEY_ID') as string | undefined,
    teamId: opt('APPLE_TEAM_ID') as string | undefined,
    topic: opt('IOS_APP_ID') ?? 'you.impulse.app',
    host: undefined as string | undefined,
    sandboxHost: undefined as string | undefined,
  },
  /** The iPhone app: its bundle id and the team that signs it tell Apple that the app and this site are one (/.well-known/apple-app-site-association), so Impulse links open in the app. */
  ios: {
    appId: opt('IOS_APP_ID') ?? 'you.impulse.app',
    teamId: opt('APPLE_TEAM_ID') as string | undefined,
  },
  kms: {
    key: opt('GCP_KMS_KEY'),
    serviceAccountKey: opt('GCP_SERVICE_ACCOUNT_KEY'),
  },
  egressProxy: opt('EGRESS_PROXY_URL'),
  google: {
    clientId: opt('GOOGLE_CLIENT_ID'),
    clientSecret: opt('GOOGLE_CLIENT_SECRET'),
    /**
     * Google push (#304, connect/push.ts). Each part is off until its settings are set, and accounts are then read
     * the old way (the six-hourly read): docs/setup.md says how to turn each on.
     */
    push: {
      /** "1" turns Calendar push on: a watch per account of each really active person, notifying PUBLIC_URL. */
      calendar: env.GOOGLE_CALENDAR_PUSH === '1',
      /** The Pub/Sub topic Gmail publishes to, "projects/<project>/topics/<name>" (scripts/google-push-setup.ts). */
      topic: opt('GOOGLE_PUSH_TOPIC'),
      /** The audience the push subscription's signed token carries: the webhook's own address unless set otherwise. */
      audience: opt('GOOGLE_PUSH_AUDIENCE'),
      /** The service account the push subscription signs its token as. Only its tokens are taken. */
      serviceAccount: opt('GOOGLE_PUSH_SERVICE_ACCOUNT'),
    },
  },
  github: {
    appId: opt('GITHUB_APP_ID'),
    slug: opt('GITHUB_APP_SLUG'),
    clientId: opt('GITHUB_CLIENT_ID'),
    clientSecret: opt('GITHUB_CLIENT_SECRET'),
    privateKey: opt('GITHUB_APP_PRIVATE_KEY'),
  },
  microsoft: { clientId: opt('MICROSOFT_CLIENT_ID'), clientSecret: opt('MICROSOFT_CLIENT_SECRET') },
  slack: { clientId: opt('SLACK_CLIENT_ID'), clientSecret: opt('SLACK_CLIENT_SECRET'), signingSecret: opt('SLACK_SIGNING_SECRET') },
  notion: { clientId: opt('NOTION_CLIENT_ID'), clientSecret: opt('NOTION_CLIENT_SECRET') },
  linear: { clientId: opt('LINEAR_CLIENT_ID'), clientSecret: opt('LINEAR_CLIENT_SECRET') },
  granola: { clientId: opt('GRANOLA_CLIENT_ID'), clientSecret: opt('GRANOLA_CLIENT_SECRET') },
  plaid: { clientId: opt('PLAID_CLIENT_ID'), secret: opt('PLAID_SECRET'), env: opt('PLAID_ENV') ?? 'sandbox' },
  stripe: { key: opt('STRIPE_SECRET_KEY') },

  models: {
    /** The main agent and task agents. */
    main: env.IMPULSE_MODEL ?? 'claude-opus-5-5',
    /** Monitors, classification and cheap checks. */
    fast: env.IMPULSE_FAST_MODEL ?? 'claude-haiku-5-5',
    /** Task steps in the browser that neither pay nor book (finding, filling a cart): faster per step. */
    clicks: env.IMPULSE_TASK_MODEL ?? 'claude-sonnet-5-5',
  },
}

export type Config = typeof config
