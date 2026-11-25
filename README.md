# Impulse

A personal agent you text or call. It has its own phone number, email address
and cloud computer, and it gets things done for you: bookings, orders,
refunds, forms, follow-ups, and coordination with the agents of people you
trust.

- **What it must do:** [docs/requirements.md](docs/requirements.md)
- **How it runs on E2B:** [docs/e2b.md](docs/e2b.md)

## Layout

```
e2b/        the two sandbox templates and their build script
src/        the service
  computer/ a user's machines on E2B: computer, browser, forks, DevTools
  gateway/  one shape for every channel; what an inbound event means; a fake channel for tests
scripts/    one-off tools (e2b-spike.ts)
docs/       requirements and design notes
```

## Setup

```sh
npm install
cp .env.example .env      # then set E2B_API_KEY yourself
npm run e2b:templates     # build impulse-browser and impulse-computer
npm run e2b:spike         # prove the platform assumptions, with timings
npm test
```
