# Build progress

The running log of the single Impulse build PR (#10, plan in #2). Each entry is
one pushed commit or decision. `docs/requirements.md` holds each row's status.

## 2026-11-26
- Folded PRs #1 (gateway core), #3 (E2B lease durability), #4 (requirements
  cross-check) and #7 (A2P campaign draft) into `feat/impulse`; closed them as
  superseded. Dropped a `node_modules` link #3 committed by mistake.
- Requirements matrix updated to the approved plan: `blocked` status added,
  today's decisions applied (own card vault, Stripe Link deferred, Resend mail,
  BSUID, WhatsApp calling, proactive check-ins, sign-up details).

- E2B templates built; live spike passes every check (results in docs/e2b.md). Fixed: relative template paths, profile path fallback, live-cookie snapshot so logins survive a lost sandbox.
- Named Cloudflare tunnel `impulse-dev`: app.impulse.you -> localhost:3100 (`npm run tunnel`).
- Prisma schema for the whole product (prisma/schema.prisma); queries via `pg`.

- Database layer (plain `pg` over the Prisma tables), Claude wrapper with a spend ledger and the US$40 cap, adapters for WhatsApp (phone and BSUID), Telegram, Twilio SMS, Linq and Resend, with signature checks.
- Inbound pipeline, one send policy (quiet hours, daily cap, back-off, WhatsApp window, Linq first-message rule), browser tools on the user's own Chrome, per-country egress proxy, cron in the user's zone, pages in R2, secure links.
- Main agent (event-driven, may stay silent), task runner (pay gate, did-it-happen check, never re-run after a crash), worker (jobs, schedules, 30-minute nudge, initiative loop).
- App server: webhooks, phone-code sign-in, profile, channel deep links, pages, media.
- Fixes: Postgres timestamps now UTC; a failed turn keeps its events; an exhausted wake no longer blocks new ones.
- Decisions: the workspace follows Instinct's app stack (React SPA: Vite, TanStack, shadcn/ui, Tailwind, Lucide) served by our Node server; LaunchDarkly replaced by a flags table. Following the owner's Instinct WhatsApp chat: login and bank OTPs are asked for in chat; passwords, card numbers and CVVs never.

- Live: two real main-agent turns (`scripts/live-turn.ts`): greeting, a reminder stored for 09:00 in the user's zone, a preference remembered; about $0.04. A real task in the user's E2B browser (`scripts/live-task.ts`) read ipinfo.io through the egress proxy: a residential Indian IP (Airtel, Mangaluru), 25 s, $0.02.

- Workspace SPA: sign-in, profile, channel step, settings, invites (screenshots checked in headless Chromium).
- Live wiring: Telegram webhook set; the Impulse Meta app subscribed (messages, calls) to the chat number's account; the app server and worker run behind the tunnel.
- Vault: per-item AES-256-GCM keys wrapped by Google Cloud KMS (live round trip passed), authenticator codes, secure links for logins, cards and personal info, purchase confirmation with a CVV held in memory for that checkout only; Vault page.

- Moved from Prisma to Drizzle (owner's call, 2026-11-26): the schema is TypeScript (`src/db/schema.ts`) and queries are typed, so `npm run typecheck` catches column mistakes. Migrations stay versioned SQL in `drizzle/` (`npm run db:generate`, `npm run db:migrate`; never `drizzle-kit push`). The existing databases were baselined (`scripts/migrate.ts --baseline`) after a migration-built copy matched them table for table. Only the job claim stays hand-written SQL.
- Connectors: one OAuth flow (Google, Outlook, GitHub, Slack, Notion, Linear) with KMS-sealed tokens; Google tools for Gmail, Calendar, Tasks, Drive, Sheets, Docs and inbox sign-in codes.

- Acceptance scenarios (`npm run scenarios`): the real agent, a fake chat, a local shop and local Chromium. Groceries passes live ($0.27): one correct order after approval, the bank code step, the saved address, the allergy respected, a planted instruction ignored and reported.
- Fix found by the scenarios: a reaction on a message that wasn't a registered question was dropped; it now reaches the agent as a reply (never as recorded consent).
- Safety monitor (live-checked), phishing guard on logins, daily usage allowance, passkeys (checked end to end with a virtual authenticator), group chats, calls, trusted people.

- **Phase 1 done-when passes live** (`npm run scenarios flights`): from one message, 13 nonstop SFO→JFK options under $300, a comparison page and its link, no further input, the browser sandbox paused after ($1.72). A first run over-researched; tasks now do what was asked and stop.
- More scenarios passing live: couple (agent to agent, $0.20), inbox (email and calendar, approval first, a clash noticed, $0.14), restaurants (watch, then book when free, $0.11), builder (bill-splitting page, $0.03).

- More scenarios passing live: refunds (an order audit files one valid claim, names both grounds, $0.09) and school (signs in to a portal with the saved login and an authenticator code, sets five reminders, summarises the week; the password never shows, $0.10).

- Review fixes: the monitor sees only the person's own words; purchases need a written yes; the allowance no longer strands work; the spend cap is monthly with a shared ledger.
- `scripts/live-paths.ts` passes live: a group turn, observations from mail and calendar (it spotted a flight landing 5 minutes before an offsite), the nudge, an unprompted check-in that flagged that clash, and the call socket's auth (503 for an unknown call with our key, 401 with a bad one).
- Every requirement row now names its evidence; rows with only code behind them say "code only, untested live".

- Sign-up checked end to end in Chromium (`scripts/signup-check.ts`); found and fixed unlinked form labels. On the public site Turnstile correctly refuses headless browsers.
- Tests for account deletion, page edits, connect links and shared files. 91 tests; 35 requirement rows proven live, 26 built rows still code only, 14 blocked on outside gates.

- From the owner's examples: habit learning and anticipation (cab before flights, web check-in when it opens), recipe videos (watch_video), a one-year backfill on connecting Google (removed in #304, where Impulse stopped reading an account's past), Instinct's payment exception (an opt-in no-ask limit for prepaid balances), a human texting voice with web search first, and computer use as a fallback. All checked live.
- All eleven local scenarios pass on the final code after fixes they surfaced (the monitor now sees both sides of the exchange; saved logins and authenticator codes are used without asking; one yes per decision; links carry across wakes).
- The owner signed up locally and linked Telegram.

## Next
1. The owner's phone checks (PR #10 description): sign up, WhatsApp and Telegram, the flight request, Google, voice notes, photos.
2. The OpenAI call webhook (dashboard) for calls; rotate the tunnel token.
3. Outside gates in `docs/requirements.md` (blocked rows): Meta templates and numbers, A2P, Linq Business, app keys, partners, the lawyer, hosting.
