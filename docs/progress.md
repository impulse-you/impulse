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

## Next
1. Phase 1 vertical slice.
