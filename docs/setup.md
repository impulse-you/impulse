# Setting up the keys

Every key goes in `impulse-app/.env` (git-ignored), which you fill in yourself from
`.env.example`. Never paste a key into a chat, an issue or a commit. Sign up for
vendor accounts with `ops@impulse.you`, so they belong to the company, not a
person.

## Phase 1: needed now

| Key | Where | Time | Cost | Needs the company? |
|---|---|---|---|---|
| `E2B_API_KEY` | [e2b.dev/dashboard](https://e2b.dev/dashboard) → sign up → **API Keys** | 2 min | Free credits to start; Pro plan later for long sessions | No |
| `ANTHROPIC_API_KEY` | [console.anthropic.com](https://console.anthropic.com) → create the "Impulse" organisation → **API Keys**; add credits under **Billing** | 5 min | Pay as you go | No |
| `DATABASE_URL` | Local Postgres for development (see below) | 2 min | Free | No |
| `WHATSAPP_*` | [developers.facebook.com](https://developers.facebook.com) → **Create app** → type **Business** → add **WhatsApp**. The API Setup page gives a free **test number**, its phone number ID and a temporary access token; add your own phone as a test recipient. App secret: **App settings → Basic**. | 15 min | Free for the test number | No (business verification only for a real number) |
| `TWILIO_*` | [twilio.com](https://www.twilio.com) → sign up → buy one US number. Upgrade with a prepaid balance and turn on **auto-recharge**: a negative balance (10DLC fees are charged as they come) suspends the account. For texts to +91, allow India under Messaging → Settings → Geo permissions. | 10 min | About $1.15 a month per number plus per-message and 10DLC fees | No for trial; 10DLC registration needs the EIN |
| `TELEGRAM_BOT_TOKEN` | Telegram → **@BotFather** → `/newbot` → name "Impulse", username e.g. `impulse_you_bot` | 2 min | Free | No |
| `R2_*` | Cloudflare dashboard → **R2** → create bucket `impulse-dev` → **Manage R2 API tokens** → create a token with Object Read & Write on that bucket | 5 min | Free tier covers development | No |
| `TURNSTILE_*` | Cloudflare dashboard → **Turnstile** → add site `impulse.you` (and `localhost`) | 2 min | Free | No |

### E2B command line (for building the sandbox templates)

```bash
npm i -g @e2b/cli
e2b auth login      # opens the browser
```

### Local Postgres

```bash
docker run -d --name impulse-pg -p 5432:5432 \
  -e POSTGRES_USER=impulse -e POSTGRES_PASSWORD=impulse -e POSTGRES_DB=impulse \
  postgres:17
# DATABASE_URL=postgresql://impulse:impulse@localhost:5432/impulse
```

## iMessage: Linq

The sign-up code went to `ops@impulse.you`. Run it yourself, so the code and the
key never pass through chat:

```bash
linq signup --email ops@impulse.you --code <the 6-digit code> --name "<your name>"
# or, if the code expired:  linq login
```

Then put the API key the CLI prints into `LINQ_API_KEY`. The free tier gives a
shared line and up to 20 contacts who must text first, enough to build against.
Production lines need the Business plan and a Linq rep (see the plan, Phase 0).

The webhook subscription must include `location.sharing.started` (someone sharing
their location with the line is read once as where they are). To add an event to
a live subscription, update it in place: that keeps its signing secret, so
`LINQ_WEBHOOK_SECRET` stays as it is. A PUT replaces the whole list, so send the
events it has now plus the new one:

```bash
API=https://api.linqapp.com/api/partner/v3
curl -s -H "Authorization: Bearer $LINQ_API_KEY" $API/webhook-subscriptions   # note the id and its subscribed_events
curl -s -X PUT -H "Authorization: Bearer $LINQ_API_KEY" -H 'content-type: application/json' \
  $API/webhook-subscriptions/<id> \
  -d '{"subscribed_events":["message.received","reaction.added","participant.added","participant.removed","message.failed","location.sharing.started"]}'
```

## Phase 2: when the build gets there

| Key | Where | Needs the company? |
|---|---|---|
| `STRIPE_*` | [dashboard.stripe.com](https://dashboard.stripe.com) → test mode keys are available immediately; join the Link agent-wallet waitlist | Test mode: no. Live: yes |
| `GOOGLE_*` | Google Cloud console → new project "Impulse" → OAuth consent screen (external, testing; up to 100 test users) → OAuth client ID (web) | No for testing; verification and CASA before launch |
| `GITHUB_*` | Done: GitHub App **Impulse You** (https://github.com/apps/impulse-you), owned by the impulse-you org, created with GitHub's app-manifest flow. Permissions: contents, issues and pull requests (write), administration (to create repos), metadata. Users install it on the repos they choose. Settings: https://github.com/organizations/impulse-you/settings/apps/impulse-you | No |
| `MICROSOFT_*` | Microsoft Entra admin centre → App registrations → new registration, multi-tenant + personal accounts | No for testing; publisher verification before launch |
| `GCP_KMS_KEY`, `GCP_SERVICE_ACCOUNT_KEY` | Done: Cloud KMS key `vault-kek` (key ring `impulse-vault`, us-east1, rotates every 90 days) in project `impulse-you-app`; only the `impulse-vault` service account may use it. See "Vault key credentials" below | No |
| `EGRESS_PROXY_URL` | A residential/ISP SOCKS5 proxy provider with US and India exits | Usually KYC, takes days |

## Vault key credentials

`GCP_SERVICE_ACCOUNT_KEY` is the `impulse-vault` service account's key file,
base64-encoded, so the app needs nothing but `.env` on any machine. The account
can only encrypt and decrypt with `vault-kek`; it cannot list or read anything
else. Key files are forbidden organisation-wide (Google's default) and allowed
for the `impulse-you-app` project only.

Rotate it (and paste the new value into `.env`):

```bash
gcloud iam service-accounts keys create /tmp/k.json --iam-account=impulse-vault@impulse-you-app.iam.gserviceaccount.com
base64 -w0 /tmp/k.json; shred -u /tmp/k.json
gcloud iam service-accounts keys list --iam-account=impulse-vault@impulse-you-app.iam.gserviceaccount.com
gcloud iam service-accounts keys delete <old key id> --iam-account=impulse-vault@impulse-you-app.iam.gserviceaccount.com
```

## Phase 3 and 4 keys

| Key | Where | Needs the company? |
|---|---|---|
| `OPENAI_API_KEY`, `OPENAI_PROJECT_ID` | platform.openai.com: project **impulse-app** → API keys; project ID under Settings → Project → General. Used for voice notes and live calls (WhatsApp calls and the Twilio number route over SIP to the realtime voice model) | No |
| WhatsApp calling | Done: calling enabled on the WhatsApp number through the Graph API (`POST /{phone-number-id}/settings`, `calling.status: ENABLED`) | No |
| `RESEND_API_KEY` | Done: `mail.impulse.you` verified in Resend (us-east-1) with sending **and catch-all receiving**; DNS (DKIM, return path, receiving MX, DMARC `p=none`) added in Cloudflare. App key `impulse-app-server` (full access, needed to read received mail) | No |
| `SESSION_SECRET`, `TELEGRAM_WEBHOOK_SECRET` | random strings, already generated in `.env`. `RESEND_WEBHOOK_SECRET` is issued when the `email.received` webhook is created | No |
| `WHATSAPP_SIGNIN_*` | the separate "Impulse Sign-in" WhatsApp number and its approved authentication template | Meta business verification |
| `SLACK_*` | api.slack.com/apps → Create New App → OAuth & Permissions; Basic Information has the signing secret | No |
| `NOTION_*` | notion.so/my-integrations → New integration → Public | No |
| `LINEAR_*` | linear.app → Settings → API → OAuth applications | No |
| `GRANOLA_*` | developer access to be confirmed | — |
| `PLAID_*` | dashboard.plaid.com (sandbox keys instantly; production after review) | Production: yes |

## Later: partner programmes

Plaid, Shopify, OpenTable, Zocdoc, 1Password, Sierra and Decagon each need an
application and approval first (plan, Phase 0 item 8). Their keys are added when
they are granted.

## Checking what is set

```bash
npm run check:env   # lists each key as set or missing, never the values
```
