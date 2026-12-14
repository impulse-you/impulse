# How to work on Impulse

Rules for anyone changing this code, people and coding agents alike. The README has the layout and setup.
`docs/requirements.md` says what Impulse must do.

## The product

- **Impulse copies Instinct and must be at par or better in every way.** There are no open product questions:
  when Instinct does something, do it as well or better.
- **Hosted Impulse is used from messaging apps:** WhatsApp, iMessage, Telegram, SMS and email. The chat on the web
  is secondary. Flows on the web lead people to say hi on their app, never into the web chat.
- **The app in `mobile/` is Impulse on the phone alone:** install it and it works, with no server, account or keys,
  on Android and the iPhone. It is the stated exception to being at par with Instinct only where a server or another
  party is needed (calls, groups, Impulse's own number and address), and it says so.
- **Intelligence is the UX.** Use what Impulse knows (memory, mail, calendar, past orders) to ask less and choose
  better. State what was assumed, and follow up without being asked.
- **Nothing is spent, sent in the person's name, booked or deleted without their recorded yes.** The yes is checked
  in code, not only in the prompt.
- **Limits are per person, per group or per network, never on totals.** Restrict fraud and abuse, not growth.
- **Impulse keeps a floor on decency whatever the person's own language, and is discreet in what it starts
  itself.** Every prompt that speaks carries the rules (`tests/decency-prompts.test.ts`). A message it starts must
  be fit for a locked screen, and a file or photo of theirs reaches anyone else only with their recorded yes, both
  checked in code (`src/agent/discreet.ts`, `tests/decency.test.ts`).

## Architecture

- **The simplest rule that cannot break beats clever detection, heuristics or remembered state (KISS).**
- **One reason to change per module (SOLID).** Keep providers behind one small interface, so switching one is one
  file (`src/voice/tts.ts` and the channel adapters are examples). Depend on these interfaces, not on vendors.
- **One place for each fact (DRY).** Copy that two surfaces share, a label the client and the server both show, a
  limit, a storage key: define it once and import it.
- Keep modules free of side effects at import, so tests and scripts can load them.
- Schema changes go only through versioned migrations: edit `src/db/schema.ts`, `npm run db:generate`, review
  the SQL, `npm run db:migrate`. Never `drizzle-kit push`, and never hand-edit a migration or its snapshot.
  An index on a large table is marked `.concurrently()` and generated in a migration of its own:
  `src/db/migrations.ts` builds it without blocking writes.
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

## Scale and robustness

Impulse is built for millions of people. Every change holds these:

- **Scale with use, both ways, at no fixed cost.** Capacity follows load: the autoscaler (`src/autoscaler.ts`) adds
  copies when work waits and gives them back when quiet, down to one. Nothing added costs money while idle. Prefer
  what Postgres already gives (the jobs queue, `LISTEN/NOTIFY`, `SKIP LOCKED`) over a new paid service, and add one
  only when real usage needs it. A copy can start or stop at any moment without losing work.
- **Every query on a growing table has an index that serves it.** Name it in the PR.
- **No work proportional to all people runs on one copy.** A periodic pass claims a bounded batch (`UPDATE … SKIP
  LOCKED LIMIT n RETURNING`), marks what it took in the same statement, never overlaps itself, and enqueues jobs that
  workers on every copy run.
- **Webhooks verify, store the event as a job, then answer.** Downloads, transcription and model calls run only
  inside jobs, so a deploy or a scale change never loses a message.
- **Every external call has a timeout and a retry budget.** Retries back off with jitter and honour the provider's
  retry-after.
- **Every job is idempotent.** Running it twice never sends twice, and a completion is checked against the worker
  that holds the job.
- **No promise is left unhandled.** Every `void` call carries its own catch.
- **Every growing table has a retention rule or a partition plan** beside its schema.
- **No hot rows.** Nothing updates one shared row per message, turn or model call. Totals are cached or rolled up.
- **State that must hold across copies lives in Postgres.** Memory is only a cache that may be lost.
- **The app never polls for what can be pushed,** and a check that finds nothing new costs one indexed read.
  Google is read by push for people who are really active (`reallyActiveSql` in `src/db/repo.ts`), and Impulse's own
  catching up on Google (daily and safety reads) asks the quota budget first and waits out a slow-down
  (`src/connect/quota.ts`). A person's own work never waits for it.
- **Every new loop, queue or provider gets a metric and an alert** on its age, rate and errors.
- **Impulse's own background work is for people who used it recently;** a dormant account costs nothing. A pass
  takes only people who wrote this month (`recentSql` in `src/db/repo.ts`), moves the rest a week on in the same
  statement, and `users.touch` brings them back the moment they write.

## People's data

- **Every new kind of personal data ships whole, in the same change:** its place in the export (`src/export/`), its
  delete in the account erase, a retention rule, and "Delete imported data" when it came from a connected account.
- **A fact carries how it is known.** A note's `basis` says whether the person said it, Impulse inferred it, or it
  is unconfirmed, and its `source` says which account it was read from. Never state an inference as a fact.
- **What came from Google stays that person's.** It is used for their own Impulse, their export and their deletion,
  and never reaches "Help improve Impulse" (Google's Limited Use rule). No new permissions are asked without the
  owner's decision.
- **Sensitive values never land in notes, summaries, copies or the export.** ID, card and account numbers, codes
  and passwords go to the vault or nowhere, on every path. Health details are never kept from what Impulse notices
  in a connected account, and are kept only when the person tells Impulse themselves (an allergy, a diet).
  `src/memory/sensitive.ts` is the check in code, and every path that stores text a model wrote goes through it.
- **Nothing is read from a connected account ahead of need.** Connecting one reads the last week of mail and the
  coming calendar, once. After that Impulse learns from what arrives (push, or the regular look) and looks the rest
  up at the moment it is needed. Never add a read of an account's past, or a backfill of one.
- **A phone's contacts are the one list read whole, and only after the person agrees on the screen that explains
  it.** Only names and numbers, kept for three uses (who they know on Impulse, inviting the rest, looking a name up
  when asked), replaced at each sync and deleted when they disconnect (`src/people/phonebook.ts`). Nobody else is
  ever shown them, and someone who turned connecting off or is in a block is never shown as being on Impulse.
- **Google is read by push.** Work that nobody is waiting on (daily reads, safety resyncs) takes from the shared
  bulk budget and pauses when Google says slow down. What a person is waiting for is never paused.
- **A model call nobody is waiting on goes through `decideLater`,** at the batch price.
- **A job kind added in a change is queued through `queueOrRun`** (`src/runnow.ts`), so a preview that shares the
  database never hands it to workers that do not know it yet.

## Interface

- **Keep Impulse's own look:** warm paper, a soft brown-black ink (the Umber palette of `shared/tokens.ts`), serif
  headings, white cards with a hairline ring, pill controls. Neutral throughout: no accent colour, and green and red
  only where they say something (saved, failed, delete).
  Another product's screen is a reference for how much to show, not for how it looks.
- **Every corner, size, spacing, shadow and duration comes from the design system's scales** (`shared/tokens.ts`,
  `docs/design.md`): their classes on the web, `@shared/tokens` and the kit in the app. A value that is missing is added
  to a scale, never typed in place. `tests/design.test.ts` counts what is off the scales, and no count may rise.
- **Each platform keeps its own habits** (`web/src/lib/habits.ts`): iPhone, Android and a computer place
  controls and gestures as people there expect.
- **Back and swipe previews always work.** Back, the iPhone edge swipe and Android's back gesture close the newest
  thing first, then go to the page beneath. The page beneath is shown as a preview during the gesture. A page
  opened over another must be fully drawn before the new one is pushed, with no view transition and no `replace`,
  and Back is intercepted only where the browser cannot do it itself. `web/src/lib/back.ts` explains how.
  - Open a page with a plain `<Link>` or `navigate()` from the person's tap, while the current page is on screen
    and still. Something over a page (a menu, a sheet) is a step of its own through `useBackClose`.
  - The iPhone shows its picture only for a step marked `auto` or one at the same scroll place. `keepSwipePictures`
    marks a step `auto` when a page whose window scrolls is on either side, and keeps `manual` inside the chat.
    A new page whose window scrolls needs nothing more. One with its own scroll frame belongs in the shell's
    `chatty` pages and in `framed()` in back.ts, both together.
  - Android shows its picture only for a Back that Chrome takes itself. The close watcher is open only on a chat
    with nothing beneath it (the app opened straight onto it). Add no other close watcher or Back handler.
  - On an iPhone the page slides a chat in or out only for a step it asked for itself (a row tapped, its Back
    arrow through `backByArrow`). Any other step there is the phone's own swipe, which has already moved the screen.
    Never decide it from what the page saw of the finger: a finger that stops a moving scroll is not shown to it.
  - Never push in the same moment as a step back (use `handOff` or `afterHistory`). Never push on Android from
    code with no tap behind it (Chrome then skips the step beneath on Back). Never push before the page beneath
    has drawn (the launch waits for the list, its fonts and two frames).
  - A chat opened at launch (a notification, a link) has the server's current list beneath it (it comes in the page),
    so the iPhone's picture of it matches the list shown after the swipe. The start itself may be drawn from the copy
    kept on the phone (`web/public/sw.js`); then a first tap on a row waits for the server's list
    (`web/src/lib/phonecopy.ts`), for the same reason.
  - The checks are `scripts/chat-checks/settings-menus.mjs`, `iphone-swipe-back.mjs`, `launch-order.mjs`,
    `android-back.mjs`, `list-back-no-flash.mjs`, `reload-in-chat.mjs`, `start-from-phone.mjs` and
    `swipe-back-while-scrolling.mjs`.
- **One width decides the layout** (`web/src/lib/width.ts`): under 900 pixels the web app shows one screen at a time,
  as on a phone, and from 900 the list sits beside the conversation. A tablet held upright is under it. Never name a
  width of its own in code or in a media query: use `PHONE`, `WIDE` or the `sm:` classes, which follow that number.
- **Keep the main pages uncluttered.** What people use often stays on top. The rest goes in sub-pages with
  their own addresses, opened from rows that show a short live summary.

## The phone app

- **The app is in `mobile/`: React Native with Expo, for Android and the iPhone, and it runs on the phone alone.**
  No server, account or keys: the model, the data, the browser it works in and its background work are all on the
  phone. Its own rules are in `mobile/AGENTS.md`, and how to run and release it is in `docs/android.md` and
  `docs/ios.md`. The server and the web app stay for the hosted product; nothing in the app may depend on them.
- **What the server, the web client and the app all know lives in `shared/`** (the conversation's shapes, labels,
  the palette, the sensitive-data check, the decency floor, the purchase rule, the Instinct reader). Never write a
  second copy. Where a fact must also be written in a stylesheet or in markup, a test holds the two equal
  (`tests/tokens.test.ts`, `tests/vaultforms.test.ts`).
- **The app's chat follows Instinct's Android app, in Impulse's own look and words.** It does not copy WhatsApp.
  The web chat keeps WhatsApp's habits (where controls sit, what gestures do), and its colours and message shapes
  are Impulse's own, as the app's are: no green, no wallpaper, no tails on messages.
- **A card in the chat stores only its kind.** The app draws its state from what is true when it is looked at.
- **Expo Go must keep working, with the model on the developer's computer** (`npm run model` in `mobile/`). What
  needs the app's own build (the model on the phone, speech, background work) is said plainly when it is missing.

## Words

- **Copy shown to people has no colons, semicolons or em dashes.** Use full stops and plain joining words.
- **Write complete, plain sentences.** A line must never read as clipped.
- **Impulse is global.** Examples in copy shown to everyone are global (a store's own wallet, a gift card balance), never
  regional brands. Amounts follow the person's own currency.
- **Comments say why, in plain sentences,** not what the next line does.

## Git

- **Work in your own git worktree and branch,** never on `main`. Changes reach `main` only through a pull request.
- **Never use `git stash`.** Every worktree of the repo shares one stash list, so one worktree's pop can take
  another's changes. Set work aside with a temporary commit on your own branch.
- **Keep everything per worktree:** its own `node_modules` (`npm ci`, not a link to another checkout), its own test
  database and its own server port, so parallel work never collides.
- **Commit one logical unit at a time:** an imperative subject under 72 characters, and a body that says why.
- **No AI attribution** in commits or PRs: no Co-Authored-By, no session links or trailers.
