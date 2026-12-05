# Impulse

A personal agent you text or call. It has its own phone number, email address
and cloud computer, and it gets things done for you: bookings, orders,
refunds, forms, follow-ups, and coordination with the agents of people you
trust.

- **What it must do:** [docs/requirements.md](docs/requirements.md)
- **How it runs on E2B:** [docs/e2b.md](docs/e2b.md)
- **How to work on it (architecture, tests, interface, words):** [AGENTS.md](AGENTS.md)

## Layout

```
src/
  server.ts   the app server: channel webhooks, the workspace API, pages, media
  worker.ts   jobs, schedules, the 30-minute nudge, the initiative loop
  agent/      the main agent (one wake per event batch) and tasks; tools, prompts, send policy
  gateway/    one shape for every channel, adapters (WhatsApp, Telegram, Twilio, Linq, Resend), inbound pipeline
  computer/   a person's machines on E2B: computer, browser, forks, DevTools, egress proxy
  vault/      KMS envelope encryption, secure links, authenticator codes
  connect/    OAuth connectors, Google and work-app tools, observations
  people/     trusted people, grants, agent-to-agent messages
  groups/     the group-chat agent
  voice/      voice notes, calls (OpenAI realtime), Concierge
  safety/     the monitor and the phishing guard
  db/         Drizzle schema and data access
web/          the workspace (React SPA: Vite, TanStack, Radix/shadcn, Tailwind)
drizzle/      versioned SQL migrations
e2b/          the two sandbox templates and their build script
tests/        database-backed tests and the acceptance scenarios
scripts/      live checks and one-off tools
docs/         requirements (with status), progress, design notes
```

## Setup

```sh
npm install
cp .env.example .env       # then fill in the keys yourself (docs/setup.md)
npm run db:migrate         # apply drizzle/ migrations (never drizzle-kit push)
npm run e2b:templates      # build impulse-browser and impulse-computer
npm run web:build          # build the workspace
npm start                  # app server + worker on :3100
npm run tunnel             # app.impulse.you → :3100 (Cloudflare tunnel)
```

## Checks

```sh
npm run typecheck          # server and workspace
npm test                   # unit and database tests (TEST_DATABASE_URL)
npm run test:live          # live provider checks (costs a little)
npm run scenarios          # acceptance scenarios with the real agent (costs model calls)
node --env-file=.env scripts/live-turn.ts "message"   # one real agent turn against a fake chat
```

Schema changes: edit `src/db/schema.ts`, `npm run db:generate`, review the SQL in
`drizzle/`, then `npm run db:migrate`.

Let someone in from the waitlist: `node --env-file=.env scripts/admit.ts +15551234567`.
