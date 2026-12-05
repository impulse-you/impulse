# How to work on Impulse

Rules for anyone changing this code, people and coding agents alike. The README has the layout and setup.
`docs/requirements.md` says what Impulse must do.

## The product

- **Impulse copies Instinct and must be at par or better in every way.** There are no open product questions:
  when Instinct does something, do it as well or better.
- **Impulse is used from messaging apps first:** WhatsApp, iMessage, Telegram, SMS and email. The in-app chat is
  secondary. Flows lead people to say hi on their app, never into the in-app chat.
- **Intelligence is the UX.** Use what Impulse knows (memory, mail, calendar, past orders) to ask less and choose
  better. State what was assumed, and follow up without being asked.
- **Nothing is spent, sent in the person's name, booked or deleted without their recorded yes.** The yes is checked
  in code, not only in the prompt.
- **Limits are per person, per group or per network, never on totals.** Restrict fraud and abuse, not growth.

## Architecture

- **The simplest rule that cannot break beats clever detection, heuristics or remembered state (KISS).**
- **One reason to change per module (SOLID).** Keep providers behind one small interface, so switching one is one
  file (`src/voice/tts.ts` and the channel adapters are examples). Depend on these interfaces, not on vendors.
- **One place for each fact (DRY).** Copy that two surfaces share, a label the client and the server both show, a
  limit, a storage key: define it once and import it.
- Keep modules free of side effects at import, so tests and scripts can load them.
- Schema changes go only through versioned migrations: edit `src/db/schema.ts`, `npm run db:generate`, review
  the SQL, `npm run db:migrate`. Never `drizzle-kit push`, and never hand-edit a migration or its snapshot.
- **Security by default:**
  - Every value from outside (a file name, a link, a webhook body) is checked or escaped where it is used.
    `src/storage/keys.ts` and `src/computer/shell.ts` show how.
  - Every webhook verifies its signature.
  - Secrets never reach logs, tool arguments or the model.

## Tests

- **Write the test first and watch it fail on the old code.** Then make it pass. A bug fix ships with the test
  that would have caught it.
- **Aim for 100% coverage of the code you add or change:** every branch, every error path, every limit. Cover
  the behaviour a person sees, not the implementation.
- **Never call a real model or provider in `npm test`.** Use the stand-ins the existing tests use.
  `tests/helpers/no-providers.ts` refuses provider hosts. Live checks go under `IMPULSE_LIVE` (`npm run test:live`).
- **Fix a flaky test at its cause** (an ordering assumption, a race), never by retrying.
- **Browser behaviour is checked in real engines**, iPhone (WebKit), Android (Chromium) and a computer, with the
  scripts in `scripts/chat-checks/`. A passing line ends in `true`, so a printed `false` is a failure.
- **Before a PR:** both typechecks, the web build, the full suite, and the browser checks for the surfaces you
  touched.

## Interface

- **Keep Impulse's own look:** warm paper, ink, serif headings, white cards with a hairline ring, pill controls.
  Another product's screen is a reference for how much to show, not for how it looks.
- **Each platform keeps its own habits** (`web/src/lib/habits.ts`): iPhone, Android and a computer place
  controls and gestures as people there expect.
- **Back and swipe previews always work.** Back, the iPhone edge swipe and Android's back gesture close the newest
  thing first, then go to the page beneath. The page beneath is shown as a preview during the gesture. A page
  opened over another must be fully drawn before the new one is pushed, with no view transition and no `replace`,
  and Back is intercepted only where the browser cannot do it itself. `web/src/lib/back.ts` explains how.
- **Keep the main pages uncluttered.** What people use often stays on top. The rest goes in sub-pages with
  their own addresses, opened from rows that show a short live summary.

## Words

- **Copy shown to people has no colons, semicolons or em dashes.** Use full stops and plain joining words.
- **Write complete, plain sentences.** A line must never read as clipped.
- **Comments say why, in plain sentences,** not what the next line does.

## Git

- **Work in your own git worktree and branch,** never on `main`. Changes reach `main` only through a pull request.
- **Commit one logical unit at a time:** an imperative subject under 72 characters, and a body that says why.
- **No AI attribution** in commits or PRs: no Co-Authored-By, no session links or trailers.
