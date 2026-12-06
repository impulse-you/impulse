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

### A connection pooler (later, when copies run short of connections)

Each copy of the app holds up to 13 connections to Postgres: 10 pooled for queries and 3 kept for what holds state
on its connection (`src/config.ts` counts them). Postgres allows 100 by default, so about 7 copies fit. A pooler
in transaction mode (PgBouncer) lets the pooled ones share a small set of server connections, and turning it on is
only configuration:

1. **Give the database role Impulse's session settings.** Through a pooler the app cannot send them when it
   connects (PgBouncer refuses them), so the role carries them. Run once, as the role the app uses, with the values
   of `IMPULSE_DB_STATEMENT_MS` and `IMPULSE_DB_LOCK_MS` if you set them (which then no longer apply to pooled
   queries):

   ```sql
   ALTER ROLE CURRENT_USER SET timezone = 'UTC';
   ALTER ROLE CURRENT_USER SET statement_timeout = '30s';
   ALTER ROLE CURRENT_USER SET lock_timeout = '5s';
   ALTER ROLE CURRENT_USER SET idle_in_transaction_session_timeout = '60s';
   ```

   The direct connections still send their own (the migrations' have no time limit), which take precedence.
2. **Run PgBouncer in transaction mode** in front of the database, in the same region: `pool_mode = transaction`,
   `max_client_conn` above 10 per copy, and `default_pool_size` well under Postgres's `max_connections` less 4 per
   copy. Railway's PgBouncer template, or the `edoburu/pgbouncer` image, will do.
3. **Point the app at it.** Set `DATABASE_URL_DIRECT` to the database's own address (what `DATABASE_URL` is now),
   then `DATABASE_URL` to the pooler's. The leader's lock, the passes' locks, LISTEN and the migrations use the
   direct address; everything else uses the pooler. The app sends no named prepared statements, which a pooler would
   lose between transactions.
4. **Check.** At start a copy behind a pooler reads its session's settings, and logs
   `the pooled sessions lack Impulse's settings` when step 1 is missing.

To turn it off, unset `DATABASE_URL_DIRECT` and set `DATABASE_URL` back to the database.

To run the tests through a pooler, start one in front of the test database's server and name it in
`TEST_POOLER_URL` (only its host and port are used, the database stays each test's own). Locally, with
`pgbouncer.ini` saying `* = host=127.0.0.1 port=5432`, `pool_mode = transaction`, `listen_port = 6433`,
`auth_type = plain` and `auth_file` a `userlist.txt` holding `"impulse" "impulse"`. Each test process has a
database of its own, so keep each one's server pool small and close it soon, or the run's databases take every
connection Postgres has: `default_pool_size = 3`, `max_db_connections = 3`, `server_idle_timeout = 2` and
`server_lifetime = 30`.

```bash
docker run -d --name impulse-bouncer --network host -v "$PWD":/etc/pgbouncer:ro edoburu/pgbouncer:latest
TEST_POOLER_URL=postgresql://impulse:impulse@127.0.0.1:6433/ npm test
```

### Previews and the database

A preview runs a branch against the live database, beside the live copies on the code before it. It is a copy
started with `IMPULSE_RUN_INLINE=1` and `IMPULSE_WORKER=0`, so it runs no workers and runs the branch's new job
kinds in place instead of queueing them (`src/runnow.ts`). Like every copy, it migrates before it serves
(`scripts/migrate.ts`). What it may do to the database:

1. **It may only add.** It applies a new table, a new nullable column (or one with a default) and an index built
   concurrently. It refuses a migration that drops, renames, changes a column's type, sets a column not null, adds a
   not-null column without a default, truncates, deletes or updates, and says that a preview shares the live
   database (`NOT_ADDITIVE` in `src/db/migrations.ts`). The live code still reads and writes what such a change
   would take away. It also refuses a unique index or a constraint (unique, check, foreign key, primary key) on a
   table that already exists: rows already there may break it, and the live code's writes may then fail. On a
   table the same migration creates, these are only additions, and are applied.
2. **No migration is skipped.** Every migration in the journal that is not recorded is applied, in the journal's
   order, even when a later one is recorded already (a preview applied its own first). The log names each such
   migration. Each recorded migration answers for one migration only, matched by its name, so a later migration
   with the same contents as an earlier one (an index dropped and added back) is applied too.
3. **It can be kept off the schema.** With `IMPULSE_SKIP_MIGRATE=1`, `scripts/migrate.ts` does nothing and says so.

**A migration a preview applied is frozen.** It is in the live database's record under its name. Editing it or
making it again stops the next migration run with an error that names it. A later fix to the schema is a new
migration.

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

## Google push and Google's quotas

Google accounts are read by push for people who are really active (#304, `src/connect/push.ts`). Each part is
off until its settings are set; until then, and for any account without a live watch, accounts are read the old
way (the six-hourly read). Nothing else changes when they are unset.

**Calendar push.** `GOOGLE_CALENDAR_PUSH=1`. Each account gets a channel (`events.watch`) that notifies
`PUBLIC_URL/api/webhooks/google/calendar`, which must be HTTPS with a valid certificate. Nothing is created in
Google Cloud for it.

**Gmail push.** Gmail publishes each mailbox change to a Pub/Sub topic, and a push subscription delivers it to
`PUBLIC_URL/api/webhooks/google/gmail` with a token Google signs as a service account. Settings:

| Key | What |
|---|---|
| `GOOGLE_PUSH_TOPIC` | `projects/<project>/topics/<name>`, in the project of the OAuth client (for example `projects/impulse-you-app/topics/gmail-push`) |
| `GOOGLE_PUSH_SERVICE_ACCOUNT` | the service account the subscription signs its token as (a new one with no roles of its own is enough, for example `gmail-push@impulse-you-app.iam.gserviceaccount.com`) |
| `GOOGLE_PUSH_AUDIENCE` | the audience in that token. Use the webhook's own address, `https://app.impulse.you/api/webhooks/google/gmail` |

Then, once, make the topic, let Gmail publish to it and make the subscription:

```bash
node --env-file=.env scripts/google-push-setup.ts --dry-run   # prints what it would do
node --env-file=.env scripts/google-push-setup.ts             # does it; safe to run again
```

The script uses `GCP_SERVICE_ACCOUNT_KEY`. The `impulse-vault` account may only use the vault key, so it will
most likely be refused, and it then prints the three `gcloud` commands to run as the project owner instead:
create the topic, give `gmail-api-push@system.gserviceaccount.com` the Pub/Sub Publisher role on it, and create
the push subscription with `--push-auth-service-account` and `--push-auth-token-audience`. Whoever runs the last
one needs the Service Account User role on the push service account. A project made before April 2021 also needs
its Pub/Sub service agent (`service-<project number>@gcp-sa-pubsub.iam.gserviceaccount.com`) given the Service
Account Token Creator role.

To try push for one person (a preview's address, say) and read their calendar and mail once:

```bash
node --env-file=.env scripts/google-watch-person.ts <userId|phone> --base https://<preview address>
node --env-file=.env scripts/google-watch-person.ts <userId|phone> --stop
```

**Google's quotas.** Every Gmail and Calendar call is counted and compared with these, which warn at 60% on the
dashboard. The per-minute figures were read from the project's own Quotas on 2026-12-07 and match Google's published
defaults (Gmail 1,200,000 quota units and Calendar 10,000 queries a minute for the project). Calendar has no daily
limit. Each person's own limits (600 Calendar queries and 6,000 Gmail units a minute) are enforced by Google with a
slow-down answer, which pauses Impulse's own catching up for 15 minutes. If the project is ever given more, set the
new figure here.

| Key | Default |
|---|---|
| `IMPULSE_GOOGLE_GMAIL_UNITS_PER_MINUTE` | 1,200,000 Gmail quota units a minute |
| `IMPULSE_GOOGLE_CALENDAR_PER_MINUTE` | 10,000 Calendar requests a minute |
| `IMPULSE_GOOGLE_BULK_SHARE` | 0.3: the share of each per-minute figure Impulse's own catching up may use, across every copy |
| `IMPULSE_ALERT_WATCHES_OVERDUE` | 50 push watches the renewal pass missed before it alerts |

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
