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
  kms: {
    key: opt('GCP_KMS_KEY'),
    serviceAccountKey: opt('GCP_SERVICE_ACCOUNT_KEY'),
  },
  egressProxy: opt('EGRESS_PROXY_URL'),
  google: { clientId: opt('GOOGLE_CLIENT_ID'), clientSecret: opt('GOOGLE_CLIENT_SECRET') },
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
