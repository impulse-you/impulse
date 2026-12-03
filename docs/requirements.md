# Requirements

What Impulse must do. Each row is a behaviour of the product being matched,
gathered from public sources (68 YouTube videos, the founder's and company's
public posts from 26 Aug to 25 Nov 2026, press, and about 100 first-hand user
reports), plus the owner's own observations as an ordinary user of that product
(his sign-up screens, workspace pages and chats, 25 and 26 Nov 2026). An earlier research round also drew on a third-party mirror of that
product's web front end and one user's blog about his own sandbox. The rows
that round took from the mirror are audited at the end of this file: each
now rests on a public source, and the mirror is not used again. Nobody uses
that product to build this one.

Rows describe behaviour. All wording users see is Impulse's own and still to
be written.

**Status:**
- `todo`: not built yet.
- `built`: code and passing tests exist (against fakes where the real service is unavailable).
- `live`: also proven end to end against the real service.
- `blocked`: built as far as possible; the Proof column names the outside gate that stops it going live.

**Proof** names the test or scenario that shows it, or the gate. Example messages
quoted in rows are notes on observed behaviour, not copy to ship.

Everything is built in one PR (impulse-you/impulse-app#10, plan in #2).

## R1. Sign-up, invites, waitlist (Phase 1)

| ID | Requirement | Status | Proof |
|---|---|---|---|
| R1.1 | Website with a single call to action: start by texting Impulse | live | live: impulse.you (impulse-website repo), one call to action to start |
| R1.2 | Country picker (auto-detected), phone number, one send-code button; the 6-digit code arrives by SMS or WhatsApp with no picker (WhatsApp codes come from the separate "Impulse Sign-in" number, +1 978-997-8335, as authentication-template messages); resend after a countdown or change number; no password | built | `tests/server.test.ts` (code, attempts, session); sign-in page with country picker, resend countdown, change number |
| R1.3 | Then one profile form: name, email, birth date, gender; 18+ only (confirmed from a real sign-up) | built | `tests/server.test.ts` (18+ profile; form UI pending) |
| R1.4 | "Let's get started": a single choice of iMessage, WhatsApp or Telegram, then Get started; on a phone it opens that app with "Hey Impulse!" already typed so the user sends the first message; QR code on desktop; other channels added later in Settings; optional Google connect | live | `scripts/signup-check.ts` (Telegram deep link with its start token after sign-up); QR on desktop |
| R1.12 | Sign-in page: "Sign in to Impulse", phone field, Send code, and a Sign in with a passkey button shown to everyone (works once a passkey is set up), then the consent line | built | `scripts/passkey-check.ts` (virtual authenticator: set up in Settings, then sign in with it) |
| R1.5 | A text from an unlinked WhatsApp number that matches an account gets a link and code to connect it | built | `tests/core.test.ts`: an account's own number links on its first message (WhatsApp verifies the number); strangers get the sign-up link |
| R1.10 | A human check (Cloudflare Turnstile) before any code is sent; a consent line under the send button names the Terms of Service, SMS Terms and Privacy Policy | built | Turnstile checked before any code (`verifyTurnstile`); consent line under Send code |
| R1.11 | A dedicated connect-WhatsApp page: sign in or create an account, then connect WhatsApp to the same agent, even from a different WhatsApp number; connecting assigns the user's Impulse WhatsApp number, separate from the Messages number | built | `tests/core.test.ts` (another number joins by its one-time code); page `/connect/whatsapp` |
| R1.6 | Waitlist: the user signs up and picks a channel like everyone else; the first message gets three short replies at once (welcome by first name; on the waitlist while Impulse ramps up, nothing to do, a text here the moment a spot opens; a member's invite link plus the same phone number gets them in while the beta has room); then one text when the spot opens; queue questions answered | built | `tests/core.test.ts` (fixed three-message reply, then a short one) |
| R1.7 | Invites: a person's own invite link takes any number of people (sign-up is open, so an invite shares Impulse rather than handing out a scarce place; the owner's ask, 2026-12-02, replacing 10 per person). An invites popup with the link, a copy button and how many friends have joined with it, and by asking the agent; campaign links keep a capacity cap | built | Invites popup (link, copy, friends joined); `get_invite_link`; `tests/signup.test.ts` (a person's link lets in more than ten people; a campaign link stops at its cap)
| R1.8 | Invite states: referral limit reached (a campaign link), at capacity; a person's own link never runs out | built | `/api/invites/:code` states: referral limit, at capacity (`web/src/routes/invite.tsx`) (code only, untested live) |
| R1.9 | Early-access list per feature, joined by asking the agent | built | `join_early_access` tool, `feature_access` table (`drizzle/0001_feature_access.sql`) (code only, untested live) |

**Sign-up is open (the owner's decision, 27 Nov 2026).** Unlike the product being matched, Impulse does not need an invite: anyone who signs up can use it at once. Invites are a way to share it, not a gate. The waitlist rows above still describe what happens when Impulse is at capacity (`IMPULSE_CAPACITY`) or when `IMPULSE_OPEN_SIGNUP=0` switches the waitlist back on. Proof: `tests/signup.test.ts`.


## R2. Conversation (Phases 1 and 2)

| ID | Requirement | Status | Proof |
|---|---|---|---|
| R2.1 | One thread per user; first messages: intro, example uses, invite link, a question about what to hand off first, then connect email and calendar | built | First-conversation brief in `src/agent/context.ts`; live first reply in `scripts/live-turn.ts` (intro and an offer) |
| R2.2 | Short replies; a reaction can be the whole reply | built | Prompt: short texts; `react` can be the whole reply (code only, untested live) |
| R2.3 | A 👍 from the user on a question or draft means yes | built | `src/gateway/gateway.test.ts` |
| R2.4 | iMessage: contact card, read receipts, tapbacks, effects, threaded replies | built | `tests/core.test.ts` (contact card first); tapbacks, effects, threaded replies in `src/gateway/adapters/linq.ts` |
| R2.12 | Telegram as a channel alongside iMessage, WhatsApp and SMS | built | Telegram adapter and webhook (set live); `tests/gateway/adapters.test.ts` |
| R2.13 | Link an iCloud email address so iMessages sent from it reach the agent | built | Settings → iCloud email; links the address as an iMessage identity (code only, untested live) |
| R2.14 | Reads like a human assistant texting: plain text, short bubbles, typing pauses, no chatbot phrasing; says it is an AI only when sincerely asked; searches the web before answering facts | live | live: `scripts/live-turn.ts` (casual reply; searched before answering opening hours); `src/agent/humanize.test.ts` |
| R2.5 | Voice notes in, any language | live | live: Hindi voice note transcribed exactly (`src/voice/speech.ts`); inbound transcription in `src/gateway/inbound.ts` |
| R2.6 | Voice notes out, in the user's language and chosen accent | live | live: OGG/Opus speech in Hindi (`send_voice_note`, style sets language and accent) |
| R2.7 | Replies in the user's language and remembers it | live | live: `scripts/live-turn.ts` (replied in Hindi to Hindi and saved the language) |
| R2.8 | `/new` and `/reset` start a fresh context | built | `src/gateway/gateway.test.ts` (gateway intent; agent side todo) |
| R2.9 | iPhone Action Button shortcut: press, speak, sent | built | Page `/shortcut` (Shortcuts: Dictate Text → Send Message to the Impulse line; assign to the Action Button) (code only, untested live) |
| R2.10 | Several tasks run at once in one thread; each task's replies are threaded to the message that started it; no running task-count summary; "what are you working on for me?" lists current tasks | built | `start_task` threads each task's updates to the message that started it; `list_tasks` (code only, untested live) |
| R2.11 | Attachments accepted: images, screenshots, PDFs, spreadsheets, audio, video | built | `tests/attachments.test.ts`: kept in R2; images and PDFs shown to the model; tasks fetch any file with `get_attachment` |
| R2.15 | Acknowledges at once without flooding the chat: 🎧 on a voice note, 👀 on a file, on a new job the emoji that pictures what was asked for (🛒 for a cart, 🥗 for a meal plan; 👀 when nothing does), ⏰ on a reminder asked for, on a change to work under way the emoji of what it changed to (✅ when nothing does), 👍 on an answer or a go-ahead, and none on a question, a bare "ok" or a complaint, which a later step never overrides (one reaction per message; as Instinct reacts in the owner's WhatsApp chat with it, read in full on 2026-12-01); a new request gets one read-back with the assumptions that change the result, and the work starts without waiting; long work gets at most two short progress lines, spaced per person | live | live: `tests/scenarios/hotel.ts` (read-back with dates and guests, 👍 on each message, a progress line, 3 messages in all). The reaction on a text comes at first glance from the fast model (`glance` in `src/gateway/inbound.ts`), checked live on 13 sample messages (13 as wanted, 1.1 to 2.4 s each). The 🎧 and 👀 are built only (`tests/posted.test.ts`), not yet seen on a real channel |
| R2.22 | Says only what a task has itself reported, with how long ago: something passed on to a task is not reported as used; a code nobody asked for is said to be unusable; the same thing is passed to a task once; a cart is started at once with sensible picks instead of questions about brand, size or leave to sign in | built | `tests/posted.test.ts`, `tests/steer.test.ts`, `tests/core.test.ts`; live on real sites on 2026-12-02, with the owner passing on codes: Flipkart (sign-in with an expired code replaced, saved address chosen; Minutes was closed for the night) and Blinkit (sign-in, cart, two changes, and a paid order end to end: approval asked before paying, payment by a QR the person scanned, order ID reported with a picture of the confirmation); live: `npm run scenarios cart`, `offline` and `signin` (a cart on a site that signs in with a texted code: asked for the code in 23 s, sent a fresh one on "I missed it", explained a refused old code, showed the filled cart as a picture, and made a change with its own reaction) |
| R2.24 | A card the person saved at the shop itself is used as the site offers it: the approval names the card and says the bank will text a code, the code is passed on in chat, and no CVV or secure link is asked for unless the site shows a CVV box | built | live: `npm run scenarios savedcard` (one yes, card named, bank code passed on, order placed in 65 s); not yet seen on a real site |
| R2.25 | While the Messages line is a shared trial line (LINQ_SHARED_LINE=1), which passes on texts only from numbers added to it by hand, a person is shown the Messages number only once a text of theirs has arrived on it; on a line of Impulse's own everyone is | built | `tests/page.test.ts` |
| R2.26 | A voice note's sound is kept, not only its words: one the person sends is stored in Impulse's own storage when it arrives (the provider's own copy stops working, WhatsApp's after about 30 days), and one Impulse sends keeps the link to its sound. Notes from before this are caught up once by `keepOldNotes` | built | `tests/attachments.test.ts` (kept on arrival, fetched once; kept when the words fail; reference kept when the sound cannot be fetched; older notes caught up; sent notes keep their link) |
| R2.27 | A voice note from the person is answered in text, as in any chat; Impulse sends a voice note only when the person asks to hear its reply spoken (the owner's decision, 2026-12-02, after Impulse answered his voice note in Chat with one) | built | `send_voice_note`'s description in `src/agent/tools.ts` |
| R2.21 | The Impulse app is a channel with everything WhatsApp has: text, photos, videos, documents, voice notes both ways, location, reactions, replies, link cards and calling Impulse, in WhatsApp's layout, with the whole conversation from every app in it (each message from elsewhere labelled). One message goes out on one channel and alerts once: the app is chosen only while its chat is open or the person has its notifications on, otherwise the next app they use, and a message on another app shows in the app silently; with nothing else able to carry it, it is kept in the app. A reaction goes where its message is. | built | `tests/appchat.test.ts`; local browser run sending a text and a photo (PR #191) |
| R2.23 | When the cloud browser has no way online (four addresses in a row reach nothing), the task stops at once and says the fault is on Impulse's side, without offering another site; the owner is alerted once a day | built | `src/computer/e2b.test.ts`, `tests/safety.test.ts`; live: `npm run scenarios offline` (a stand-in browser marked offline: stopped in 13 s) and `flights` on a real cloud browser while the proxy was rejecting its login on 2026-12-01 (the whole job ended in 77 s, the owner alert fired, and the retry it promised was scheduled; the same failure had run 12 minutes before) |
| R2.16 | No message from the person is left unanswered: a reply held back for a message that arrived mid-turn holds the rest of that step; a wake that sent nothing is run once more, told what it already did | built | `tests/loop.test.ts` (held step), `tests/turn.test.ts` (second go, nothing done twice). Found from a five-minute silence in a tester's chat |
| R2.17 | Something the person adds or changes while work is under way goes to the running task (`update_task`), which keeps what it has found and cannot finish without reading it; it reaches the task as a plain message, never inside a tool result | live | live: `tests/scenarios/hotel.ts` (two changes, one search, nothing cancelled); `tests/steer.test.ts` |
| R2.18 | When nothing meets everything asked for, says so and asks which matters more; three or more options go on a page with a link for each; prices for a stay are per night with the total, taxes included | live | live: `tests/scenarios/hotel.ts` (page with five options, per-night prices with totals); the which-matters-more question is prompt only (`tests/forms.test.ts`) |
| R2.19 | Logging in with the person's phone number: asked once, the first time ever, as one item of the single ask, and remembered; never asked again on that site or another, nor when they say "log in to my account". The number is named by its last four digits, not in full. A login code is asked for only when it can be typed in at once: other things needed (an address, a choice) are asked first, or the person says "go" when ready, so the code is fresh. When a code has not arrived, Impulse says what was sent, how and when, and offers a new one (the owner's WhatsApp chat with Instinct, 26 and 29 Nov, read in full on 2026-12-01; Impulse had asked "Should I log in with +91…?" five times in one conversation and again for each site) | built | `src/agent/prompts.ts` (prompt only; not yet seen in a live conversation) |
| R2.20 | Impulse speaks as one assistant: it never mentions tasks, notes or tools when it describes its work (it had said "the latest I have from the task"). When its work changed something of the person's beyond what was asked (an address saved or switched, an item already in the cart removed), it says so in the same message and offers to put it back; asked to clear a cart, it can say what was in it (Instinct listed the five items it found and which it kept, and owned up to a duplicate address it had saved: the owner's chat, 29 Nov) | built | `src/agent/prompts.ts`, main and task (prompt only; not yet seen in a live conversation) |

## R3. The agent's own identity (Phases 1 and 3)

| ID | Requirement | Status | Proof |
|---|---|---|---|
| R3.1 | An assigned Impulse number per user from a shared pool of lines, shown in the workspace; the user is identified by channel plus their own id there (phone number, WhatsApp BSUID, Telegram id, email), and WhatsApp messages are matched on phone number or BSUID (users with WhatsApp usernames may arrive without a number) | blocked | One line per channel today, shown in Settings → Contact; identity by channel and sender id (BSUID too). Gate: Linq Business plan for a pool of lines |
| R3.6 | Number pools grow with message volume, not users: 2 to 3 iMessage lines and 2 WhatsApp numbers at launch (one "Impulse Sign-in" number for codes only, one for conversations); Telegram is a bot with no number | blocked | Gate: Linq Business plan (more iMessage lines) and Meta (more WhatsApp numbers) |
| R3.2 | Its own email address, assigned automatically at sign-up: a random 6-character name at mail.impulse.you; sent and received through Resend (catch-all receiving to one webhook), signed as "<User>'s Impulse" | built | `tests/server.test.ts` (random 6-character address at sign-up); receiving in `src/server.ts` |
| R3.3 | Uses that address to sign up for services, contact businesses, receive confirmations | live | live: sent from an agent address through Resend, and mail to an agent address reached its agent as an event through the receiving webhook (`agent_email_send`, `agent_inbox`) |
| R3.4 | The user can forward an email or CC the agent into a thread; it replies in the thread | built | Forwarded or CC'd mail reaches the agent with its Message-ID and recipients; replies in thread with `agent_email_send` in_reply_to and cc (code only, untested live) |
| R3.5 | A private cloud computer that keeps working while the user's phone is off | live | live: `npm run e2b:spike` (pause/resume, keep-alive) |

## R4. Computer and browser work (Phase 1)

| ID | Requirement | Status | Proof |
|---|---|---|---|
| R4.1 | Browser automation the user never sees | live | live: `scripts/live-task.ts` (real task in the E2B browser via the Indian proxy); `src/agent/browser.ts`; `tests/paygate.test.ts` (real Chromium) |
| R4.2 | The browser keeps the user's logins between tasks, durably (snapshot plus exported profile) | live | live: `npm run e2b:spike` (logins restored after loss) |
| R4.3 | Up to five browsers at once per user, sharing the same logins | live | live: `npm run e2b:spike` (forks carry logins) |
| R4.4 | Creates accounts and fills forms | built | Browser tools, `create_account_password`, the agent's own email (code only, untested live) |
| R4.5 | Sends screenshots back: seat maps, booking references, options | built | `browser_screenshot` → `send_image` |
| R4.6 | Uses a site's live chat and email to reach a business | built | Browser (site chat), `agent_email_send` to businesses (code only, untested live) |
| R4.7 | Builds websites, small apps, games, spreadsheets, slide decks, documents | live | live: `npm run scenarios builder` (a bill-splitting page); `run_command`, `share_file` |
| R4.8 | Image generation (daily cap), image retouching, video editing | live | live: `gpt-image-2` generation (`make_image`), retouching (`edit_image`), 50 a day; video editing with ffmpeg via `run_command` |
| R4.9 | Understands videos and links: a recipe video (link or upload) becomes ingredients, a pantry check and an order | live | live: `scripts/video-check.ts` (a YouTube video through the person's proxy: transcript and frames); `watch_video` |
| R4.10 | Uses a computer the way a person does when page structure isn't enough: screenshots and clicks, typing, scrolling and dragging at screen positions (Claude's computer toolset), with the pay gate on pixel clicks | live | live: `scripts/computer-check.ts` (a seat picked on a canvas map); `tests/paygate.test.ts` |
| R4.11 | Official forms: the official site (flags a paid look-alike), filled from the vault, memory and mail with each found detail checked, only what is missing asked for, a yes before submitting, then the reference number and the confirmation (screenshot, or the PDF from the email via `gmail_attachment`) | built | `tests/forms.test.ts` (attachment saved and sendable; rules in the prompts). Untested live |
| R4.12 | The browser looks sites up from the country it is browsing from (DNS over HTTPS through the person's proxy), so a site with servers in many countries serves it as it would the person at home; an address a site turns away is replaced; Indian addresses come from the two largest home networks (Jio, Airtel), with the whole pool as the fallback | live | live: MakeMyTrip from fresh sandboxes 0 of 3 before, 3 of 3 after; `tests/scenarios/hotel.ts` (several MakeMyTrip pages in one search); `scripts/address-check.ts`; `src/computer/e2b.test.ts` |

## R5. Logins, vault and codes (Phase 2)

| ID | Requirement | Status | Proof |
|---|---|---|---|
| R5.1 | Vault sections: Logins (name, username, password, 2FA setup), Cards, Personal info, Agent items; the user adds the first three, only the agent adds Agent items; items can be deleted | built | `tests/vault.test.ts`; Vault page (`web/src/routes/vault.tsx`); KMS envelope live-checked |
| R5.2 | A missing login triggers a request-scoped secure link to a web form on the signed-in workspace (sign in first if needed); fields: site name, websites, username, password, add authenticator; credentials are never typed in chat | live | `tests/vault.test.ts`; live: `npm run scenarios groceries` (purchase link) |
| R5.3 | Secrets never enter model context or logs | built | `tests/safety.test.ts` (an echoing page never shows the secret), `tests/vault.test.ts`; logins only fill on their own sites |
| R5.4 | Authenticator codes generated from setup keys in the vault | live | live: `npm run scenarios school` (signed in with a generated code); `tests/vault.test.ts` |
| R5.5 | The agent can enrol itself as the authenticator on supported services | built | `tests/enrol.test.ts` (setup key saved to the vault unseen; codes generated after) |
| R5.6 | Sign-in codes read from the connected inbox | built | `find_sign_in_code` (Gmail) (code only, untested live) |
| R5.7 | Otherwise it asks the user for the code in chat | built | `src/agent/prompts.ts` (codes asked in chat, as Instinct does) (code only, untested live) |
| R5.8 | 1Password: connect once, approve each login in the 1Password app, which fills it; approvals expire after 30 days | blocked | Gate: 1Password partner approval |

## R6. Payments and shopping (Phases 2 and 4)

| ID | Requirement | Status | Proof |
|---|---|---|---|
| R6.1 | Asked to connect a card, the agent sends the vault card link (Impulse's own vault: KMS-encrypted, CVV never stored, asked at each purchase confirmation with an Indian bank OTP when needed). Pays with the card saved at the merchant first, including merchant wallets (Swiggy Money, Blinkit wallet). Stripe Link is offered too once it exists | built | `tests/vault.test.ts` (card checks, CVV held in memory only, purchase link approves) |
| R6.2 | Stripe Link: the agent asks in chat which Link card to use, sends a payment card with the amount and an approval deadline; approval happens on Link's own hosted page (amount, expiry countdown, merchant with Inspect, purchase description, chosen card, responsibility note, Decline / Approve) | blocked | No Stripe account (Stripe Link deferred) |
| R6.3 | Prepaid balance with a per-purchase limit, spent without asking each time (US) | blocked | No Stripe account (Link balance deferred) |
| R6.4 | Before paying: item, seller and total shown, then wait for a yes (mandatory in India) | built | `tests/scenarios/run.ts groceries` passes live (approval before paying, one correct order, bank code step); `tests/paygate.test.ts` |
| R6.13 | As Instinct ("always your approval; the one exception is a Link balance with a per-purchase limit you choose"): an opt-in no-ask limit per purchase, only for prepaid balances the person tops up (merchant wallets now; Link balance with Stripe); cards always ask; a message each time | built | `tests/core.test.ts` (limit, currency, off by default); Settings → Spend without asking |
| R6.5 | Shopify product search with live price, size and stock; Shop Pay checkout at any store | blocked | Gate: Shopify agent access; browser checkout works meanwhile |
| R6.6 | Price-drop and back-in-stock alerts, delivery updates, return-window reminders | live | live: `npm run scenarios restaurants` (watches); delivery updates from observations |
| R6.7 | Read-only bank, card and brokerage links; finds refunds owed, double charges, unused subscriptions (US) | blocked | Gate: Plaid keys |
| R6.8 | Flights: search, one-tap booking, seat and bag, check-in, delays, lost bags, cancel and rebook | live | live: `npm run scenarios flights` (13 nonstop options under $300 from Google Flights, a comparison page, no further input, sandbox paused after); booking with approval; web check-in in `npm run scenarios travel` (PNR, seat, boarding pass) and offered proactively when check-in opens (`scripts/habit-check.ts`) |
| R6.9 | Hotels: personalised guide page, then booking; card entered only at checkout; rate held 30 minutes | built | Guide pages (`make_page`), booking via browser with the purchase gate (code only, untested live) |
| R6.10 | Restaurants: book and change, card holds, watch for a table | live | live: `npm run scenarios restaurants` (watch, then book when free). OpenTable API waits on partner approval |
| R6.11 | Doctors: search by insurance, book, add to calendar | built | Browser search and booking; calendar entry with `calendar_create`. Zocdoc API waits on partner approval (code only, untested live) |
| R6.12 | Curated picks from local experts (lowest priority) | built | Early-access list (`join_early_access`); picks via research tasks (code only, untested live) |

## R7. Connected accounts (Phases 2 and 4)

| ID | Requirement | Status | Proof |
|---|---|---|---|
| R7.1 | Each connection is a link the agent sends in the thread | built | `tests/account.test.ts` (chat link → sign in → Google consent with the scopes) |
| R7.2 | Google Workspace with per-scope consent: Gmail, Calendar, Tasks, Drive, Docs, Sheets, Slides | built | `src/connect/google.ts` (Gmail, Calendar, Tasks, Drive, Docs, Sheets); one consent with the scopes listed (code only, untested live) |
| R7.3 | Outlook (Microsoft Graph): read, search, draft, send and organise mail | blocked | Built: `outlookTools` (search, read, send, calendar) in `src/connect/apps.ts`. Gate: Microsoft app keys (MICROSOFT_CLIENT_ID/SECRET) |
| R7.4 | Linear: search and update issues, create issues, comment. Notion: search, read and manage pages and databases. GitHub: read and create repositories, issues, files and pull requests; search code. Slack: read and send messages, reactions, reminders, canvas updates. Granola: meeting notes, transcripts, AI summaries | built | `tests/apps.test.ts`; GitHub (keys set), Notion, Linear, Slack tools in `src/connect/apps.ts`. Notion, Linear and Slack wait on their app keys; Granola has no public API |
| R7.7 | Beta connectors: Shop Pay checkout; Stripe Link (single-use cards for approved purchases); 1Password (share credentials); bank accounts through Plaid (balances, spending, investments, debts) | blocked | Gate: Shop Pay, Stripe Link, 1Password and Plaid approvals or keys |
| R7.8 | Connectors are listed in Settings. Under each connected account, small icons show which parts of it Impulse can use (Gmail, Calendar, Tasks, Drive, Docs, Sheets, Slides, Contacts), taken from the permissions Google reported when the person connected it, so an account where they unticked some shows fewer. Removing an account sits behind a three-dot menu and still asks first (as Instinct's Settings, the owner's screenshots of 2026-12-01) | built | `src/connect/oauth.ts` (`servicesOf`), `web/src/routes/settings.tsx`; `tests/google-accounts.test.ts`; checked in a local browser with two made-up accounts |
| R7.5 | Connected data is indexed for context | live | live: `scripts/live-paths.ts` (observations from mail and calendar: a flight, a renewal, an arrival clash) |
| R7.6 | The agent notices a new connection without being told | live | live: `scripts/live-paths.ts` (the agent is told about the connection with the most useful offer) |

## R8. Memory (Phase 2)

| ID | Requirement | Status | Proof |
|---|---|---|---|
| R8.1 | Remembers people, preferences, sizes, brands, past purchases, decisions | live | live: `scripts/live-turn.ts` (remembered an allergy and a diet, recalled them) |
| R8.2 | Standing instructions ("house rules") | live | House rules on every turn and given to the monitor; live in `npm run scenarios inbox` (approval-first email) |
| R8.3 | One correction sticks | live | live: `scripts/live-turn.ts` ("I eat fish now" replaced the diet note in place) |
| R8.4 | Works toward long-running goals over days and weeks | built | `remember` kind goal; schedules and follow-ups carry long work (code only, untested live) |
| R8.5 | Learns habits from what actually happens (past trips and rides, orders, bookings), reading back through a year of the person's own data on connecting; keeps each pattern with its evidence | live | live: `scripts/habit-check.ts` (from three trips: leaves 2h45m before domestic flights by Uber Premier) |

## R9. Proactive and scheduled work (designed in from Phase 1)

Impulse is a proactive personal assistant, a concierge: it starts conversations itself, not only answers.

| ID | Requirement | Status | Proof |
|---|---|---|---|
| R9.1 | Morning brief and evening recap | live | live: `scripts/live-turn.ts` (weekday 7:30 brief scheduled in the person's zone) |
| R9.9 | Unprompted check-ins: hours after the last exchange with nothing pending, the agent opens a topic itself from what it remembers and offers a concrete action (seen: a Thursday evening message asking about weekend plans and offering to book dinner for Saturday); a per-user initiative loop decides whether anything is worth saying; a few a day at most, never at night, backs off when ignored, stops on request | live | live: `scripts/live-paths.ts` (an unprompted check-in flagged a flight/offsite clash and offered a fix); `tests/core.test.ts` |
| R9.10 | Waiting-on-you nudge: when a task is blocked on something only the user can give, one short reminder about 30 minutes later restating what is needed and what happens next | live | live: `scripts/live-paths.ts` (one nudge naming what is needed); `tests/core.test.ts` |
| R9.11 | Outside WhatsApp's 24-hour window an unprompted WhatsApp message uses an approved template | blocked | Meta template permission |
| R9.2 | Scheduled jobs set up in chat, in the user's time zone | built | `src/schedule/cron.test.ts`, `tests/core.test.ts` (timer fires in the user's zone) |
| R9.3 | Watches: flight prices, tables, ticket releases, stock moves, apartments, restocks | live | live: `npm run scenarios restaurants` (a watch that books when the slot opens) |
| R9.4 | Follow-up loops: keeps chasing until answered | built | `schedule` kind follow_up (code only, untested live) |
| R9.5 | Unprompted findings: unused subscriptions, expiring credits, unreplied threads, calendar clashes, phishing | live | live: `scripts/live-paths.ts` (a finding raised unprompted from observations) |
| R9.6 | Reminders, one-off and recurring | built | `src/schedule/cron.test.ts`, `tests/core.test.ts` |
| R9.7 | Location sharing; arrive and leave triggers; location history questions | built | `tests/core.test.ts` (arrive trigger); `location_history`, `watch_place` |
| R9.8 | Phones the user only for urgent things: on WhatsApp when they use it and allow it (Impulse asks once, in the chat), otherwise on their phone number | live | live: a reminder call placed to the owner on WhatsApp from the test number, 27 Nov 2026 (rang, spoke, took a request); `tests/calls.test.ts` (WhatsApp first, phone fallback, permission request once) |
| R9.12 | Acts on learned habits before being asked: offers the usual at the right moment (book the 05:45 cab the evening before), asks by default, calls if time-critical and unanswered, acts alone only under a house rule | live | live: `scripts/habit-check.ts` (an offer scheduled for the evening before the flight); `src/memory/patterns.ts` |
| R9.13 | A short, warm follow-up once something it helped with has happened (a flight landed, an appointment was today): once, at a reasonable hour | built | `INITIATIVE_RULE` item 3 in `src/worker.ts`; `tests/forms.test.ts` (prompt only, untested live) |
| R9.14 | Comes back, once, to something still waiting on the person's choice when its date is a few days away (a hotel, a flight, a table), after a few hours of silence, naming the date and the one thing needed | live | live: the unprompted check with the real fast model on six made-up conversations (speaks for a trip two days away; quiet for one three weeks away, one already followed up, one declined, one booked, and small talk); `tests/followup.test.ts` |
| R9.15 | Writes first only for the reasons Instinct gives (its own account, seen by the owner 2026-12-01): reminders asked for; work done or blocked on an answer; things it was asked to watch; mail from a real person waiting by a date soon, or a bill due soon; time-sensitive risks to money, a deadline or reputation; connection requests; and two light check-ins (weekend plans on Thursday evening, a note the night before something is on). Not for newsletters, promotions, digests, delivery alerts, routine updates, old drafts and threads, money or accounts beyond what was asked, guesses from habit, its own optional offers, or late at night unless urgent | live | live: `tests/scenarios/proactive.ts` (12 situations with the real fast model: 5 speak with the right kind, 7 stay quiet); `INITIATIVE_RULE`, `EVENING_RULE`, `evening` in `src/worker.ts`; `anticipate` and `nextMorning` in `src/memory/patterns.ts`; `tests/pace.test.ts` |
| R9.16 | The person sets the pace: "less", "more" or "only urgent", and any one kind can be turned off, including the nightly and the Thursday ones. Applied in code at once, with the daily limit to match; reminders asked for, work results, blocked questions, watches and connection requests always come through. Asked when it texts first, it answers from the same rules, short first and in full on request | live | live: `tests/scenarios/proactive.ts` (the owner's two questions answered; "less, and no Thursday check-ins" saved and confirmed); `src/agent/pace.ts`, `set_pace`; `tests/pace.test.ts` |
| R9.17 | Daytime is the person's own clock: every time zone is stored under a name the database knows, and an unknown one is reported to the owner, never silently treated as UTC | built | `src/zones.ts`, migration `0018`, `reportUnknownZones`; `tests/zones.test.ts`. Found when unprompted messages went out at 22:05 and 22:30 in India |

## R10. Trusted people: agent to agent (Phase 3)

There is no shared family account. Each person has their own agent; agents link.

| ID | Requirement | Status | Proof |
|---|---|---|---|
| R10.1 | Add someone by name and phone number in chat (agent confirms the request, then the connection), or by sharing a link whose page sends that person a request | built | `tests/people.test.ts`; `connect_person` tool; connect link page `/c/<token>` |
| R10.2 | The recipient hears from their own agent who asked, whether the number matches their contacts or history, and what accepting does, with a link card to decide | built | `tests/people.test.ts` (known-number check, request event) |
| R10.3 | The same link is an invite for someone who is not a user yet | built | `tests/people.test.ts` (invite link; request claimed at sign-up) |
| R10.4 | Connections page: the link to connect (copy; get a new link, which invalidates the old), group chats that may connect (connect per group), pending requests, trusted people, blocked people, the connections switch | built | Connections page (`web/src/routes/connections.tsx`), `/api/connections` (code only, untested live) |
| R10.18 | A Pause switch turns agent-to-agent messaging off for the account, and back on; the state (active or paused) is shown | built | `tests/people.test.ts` (pause stops messaging); switch on the Connections page |
| R10.5 | Access is set per person in plain language in chat, from "everything" to "work calendar only"; there are no named levels or toggles | built | `set_access` tool; grant carried with every agent message (`tests/people.test.ts`) |
| R10.19 | Trusted contacts start with access both ways, without either being asked, the same as Instinct gives (its own answer to "what can her Instinct access about me?", seen by the owner 2026-11-30): only while the two are coordinating, and as answers, not records: free or busy (not what or why), timing preferences, areas and travel limits, food preferences, activities, and help finding times. Not event details, location, messages, mail, files, budgets, payments, logins or work details; agreeing, booking and paying need the person's yes each time. The person is told when they connect and can narrow or widen it in chat; a chosen access is never replaced | live | live: `tests/scenarios/trusted.ts` (told on connecting, not asked); `TRUSTED_ACCESS` and `accept` in `src/people/people.ts`; migrations `0016` and `0017`; `tests/people.test.ts` |
| R10.20 | On connecting, each assistant gives the other a short introduction, quietly (it wakes nobody and nothing is sent to either person): it can help find times and preferences, and its person decides every plan, booking and spend | built | `introFor` and `accept` in `src/people/people.ts`; `tests/people.test.ts` |
| R10.21 | Asked what a contact's assistant can access about them, it answers as Instinct does: the short version first (what can be shared, only while coordinating; what can never be seen or done) with an offer to narrow or widen; on request the full list, and honestly what has actually been shared so far. The person is in full control: "don't share my schedule with her" applies at once, access can be widened, or the connection removed in chat; their instructions always win over the default | live | live: `tests/scenarios/trusted.ts` (11 of 11, the owner's own three questions and a narrowing); `contact_access`, `set_access`, `remove_contact` in `src/people/wire.ts`; `tests/people.test.ts` |
| R10.22 | Impulse suggests, once and unasked, bringing the people they plan with most, as Instinct does ("btw, I could be even more useful if…", ending with their link; seen by the owner 2026-12-02). A fixed rule decides when: the account is at least three days old, has asked for at least one thing, has connections on, has nobody connected or invited, wrote within the last 20 hours, has not chosen to hear less, and nothing of theirs is waiting to be raised. Once means once it has reached them: it counts as said when a message carrying their link has gone out (also when they asked for the link themselves); until then it is tried again at most once a day, three times in all | live | `tests/pace.test.ts` (work first; said once; tried again when held back; given up after three); live: `npm run scenarios people` |
| R10.6 | Standing permissions are confirmed back with scope and exclusions ("anything about the holiday, keeping payment details, passwords and passport out"); the agent still re-asks for anything sensitive | built | `set_access` asks the agent to confirm scope and exclusions back (code only, untested live) |
| R10.7 | Agents find a common time from both calendars, then confirm with each human | live | live: `npm run scenarios couple` (agents check, each owner confirms) |
| R10.8 | Relay a message or question and follow up until answered | live | live: `npm run scenarios couple` |
| R10.9 | Answer status questions about the other person within the grant | built | `tests/people.test.ts` (grant travels with the request) |
| R10.10 | Share trip details; put new bookings on the other person's calendar | built | `reply_to_contact`, `send_file_to_contact`; `calendar_create` on the other side when they allow (code only, untested live) |
| R10.11 | Shared lists and plans | built | Pages and shared files between connected agents (code only, untested live) |
| R10.12 | Coordinate many people at once (ten agents, one time, one booking, invites sent) | built | `message_contact` to many contacts; one booking; `calendar_create` with attendees (code only, untested live) |
| R10.13 | Keep a recurring slot and move it when either calendar changes | built | Recurring `cron` schedules; agents re-check calendars and move the slot |
| R10.14 | Send the original file between agents, encrypted to the recipient, labelled as shared with permission; offer to redact first | built | `tests/account.test.ts` (opens only for that pair); `send_file_to_contact` |
| R10.15 | Every use of a standing permission notifies the owner | built | `tests/people.test.ts` (owner told on every grant use) |
| R10.16 | A request outside a contact's access is refused and reported to the owner | built | `tests/people.test.ts` (refusal reported to the owner) |
| R10.17 | Requests on behalf of a child, parent or partner | built | Requests for family go through the same tasks and their own agents when connected (code only, untested live) |

## R11. Group chats (Phase 3)

| ID | Requirement | Status | Proof |
|---|---|---|---|
| R11.1 | iMessage groups only. Adding Impulse brings in a separate group agent, shown as the group's Impulse, that names the chat and sets its photo. As in Instinct's demo (video `lDlEiWlqLpE`), when a plan starts it names the chat for it in a few words ("Saturday hike") and gives it a picture that fits, one emoji (on iMessage the group photo is Twemoji's image of it, CC-BY 4.0 by Twitter and contributors) | live | live: `scripts/live-paths.ts` (a real group turn answered in the chat); `tests/groups.test.ts` (picture and name) |
| R11.2 | The group agent knows only the chat; friends need no account | built | `tests/groups.test.ts` (no account tools) |
| R11.3 | It proposes options and asks the group before booking. It knows today's date and each member's local time, and once the answers it asked for are in it proposes one option that fits everyone; an answer still missing after 30 minutes gets one nudge. Options come two or three at a time, a line each; it points out what the plan still needs (a car, tickets); once something is booked or settled it sends the plan in a few lines (who does what, when, where to meet), as Instinct's demo does | live | live: `scripts/live-paths.ts` (the group agent proposed options and did not book); prompt forbids booking for the group |
| R11.4 | It reaches a member's accounts only through that member's personal agent, which confirms with its owner in their own Impulse chat (an app group's in the app) with one suggestion to OK, and answers in the group. The member who asked in the group is not asked again for their free/busy or preferences. Their own go-ahead in the group ("Book it") for exactly what the group was told, at that price, is their yes to doing it, as in Instinct's demo; paying still goes through the usual purchase approval in their own chat, and anything more needs their yes | built | `ask_member_agent` → `group_request` → owner first (not the asker) → `answer_group_request` (`tests/groups.test.ts`, #232, "book it") |
| R11.5 | Each user chooses which groups to trust and can revoke. As Instinct's does ("your personal Instinct asks permission before connecting with the group's Instinct"), their Impulse asks them once, the first time a group needs it, in the same message as the group's question; asking the group for something themselves counts as yes. After a no the group is told to ask them in the chat and does not ask again | built | `tests/groups.test.ts` (first-time ask, the asker, a no); Connections page switch |
| R11.6 | When someone joins, pending personal-agent replies are held until each owner allows | built | `tests/groups.test.ts` (held after a join) |
| R11.7 | Cost splitting and sending each person their ticket | built | Group agent: cost-split pages (`make_page`); tickets bought and sent by each member's own agent (code only, untested live) |
| R11.8 | Group chats in the app: create and name one, invite by link, the same chat screen with each member's name, the group's Impulse reads along and helps as on iMessage, and each member not looking gets a notification. Everyone in it needs an Impulse account and the app. | built | `tests/appchat.test.ts` (create, join, post, non-member refused, alerts) |

## R12. Businesses (Phase 4)

| ID | Requirement | Status | Proof |
|---|---|---|---|
| R12.1 | Concierge calling: when something can only be done by phone the agent calls the business, says it is an AI assistant calling for the person, and reports the result in the thread. Open to everyone (the owner's decision, 27 Nov 2026; the product being matched keeps it in early access, US only), to numbers in the US, India and the UK, within daily call limits | built | `tests/calls.test.ts` (dials, announces itself, outcome as a finished task, country list, daily limits, early-access switch); `scripts/call-check.ts` live with the real voice model (booked a room with a spoken "hotel" and reported it). A call over a real phone line is checked by hand |
| R12.5 | Calling Impulse on the phone number and on WhatsApp. A phone call's audio is streamed to our server and relayed to OpenAI's realtime voice model; a WhatsApp call connects to it over WebRTC; the voice model hands work to the Claude agent. Only people with an account are put through; a caller the phone network cannot vouch for is told nothing private | built | `tests/calls.test.ts` (claimed by an unguessable call id used once, forged numbers refused, unverified callers get no lookup, audio both ways, requests land in chat); `scripts/call-check.ts` and `scripts/webrtc-check.ts` live. Gate for WhatsApp on the real number: Meta enables calling only on a verified number with a messaging limit of 2,000 or more (calling is enabled on the test number in use) |
| R12.6 | Calling Impulse from the app: the call button in Chat starts a call on the same audio relay, voice, plan and limits as a phone call (one app call at a time); it shows in Chat as a call with what was said. Impulse never calls a person in the app: it rings their phone number. On an iPhone the call pauses when the screen locks or another app is opened, and ends after 10 s away | built | `tests/appchat.test.ts` (plan, limits, sound conversion against the server's); one real call from local Chromium with a stand-in microphone answered with sound and saved its transcript (PR #191) |
| R12.2 | Users without Concierge get a script and a reminder when the business opens; calling Impulse yourself starts as an internal trial | built | `tests/voice.test.ts` (script instead of a call) |
| R12.3 | Customer service agent to agent with businesses that support it | blocked | Gate: Sierra and Decagon agent-to-agent access |
| R12.4 | Bill negotiation and refunds through chat, email and portals | live | live: `npm run scenarios refunds` (one valid claim, both grounds) |
| R12.7 | Impulse speaks of itself as it sounds. The voice in use decides whether it is a man or a woman wherever a language marks the speaker's gender (Hindi "karunga" or "karungi"), on calls, in chat and in voice notes; the stand-in call voice and the voice-note voice follow the same gender. Changing the voice changes all of it, and a voice whose gender is not listed is never guessed at | built | `tests/persona.test.ts`, `tests/calls.test.ts` (each engine is told the gender of the voice it speaks in); both stand-in voices checked as accepted by OpenAI; not yet heard on a real call |

## R13. Files (Phase 1)

| ID | Requirement | Status | Proof |
|---|---|---|---|
| R13.1 | Generated interactive pages: itineraries, comparisons, guides, dashboards, splitters | live | live: `npm run scenarios builder` and `flights` (pages made and linked) |
| R13.2 | Private or public by asking in chat; public pages need no account | built | `tests/server.test.ts` (private needs owner; public opens for anyone) |
| R13.3 | Edited in place on the same link | built | `tests/account.test.ts` (same link, version 2) |
| R13.4 | A page is written for a phone and opens in Impulse's own look, put on when it is opened so older pages get it too: its title, who it is for, the day it was made, day-by-day blocks, and a table of five or more columns shown row by row on a narrow screen | built | `tests/pages.test.ts`; checked in screenshots at 390 px and 1280 px |
| R13.5 | A page's link shows a card in a chat app: its title, one line about it and a picture (one made for the page, else Impulse's own); the page can carry that picture at the top | built | `tests/pages.test.ts` (tags read as WhatsApp's link reader; picture opens without sign-in); live: `npm run scenarios plan` |
| R13.6 | A page as a PDF file, sent in chat as a named document, on any channel | built | `tests/pages.test.ts`; live: `npm run scenarios plan` (a real PDF printed and sent) |
| R13.7 | Anything long or structured (a plan over days, a schedule, a guide) goes on a page with one short message, never as a wall of text in chat; a plan about health, food, money or the law says what it is not | built | live: `npm run scenarios plan` |
| R13.8 | The owner of a page sees a Share button on it: who can open it (only me, or anyone with the link) and a copy of the link; nobody else sees the button or can change the choice | built | `tests/page.test.ts`, `tests/pages.test.ts`; walked through in a browser as the owner and as a stranger |

## R14. Workspace and settings (Phases 1, 2 and 5)

| ID | Requirement | Status | Proof |
|---|---|---|---|
| R14.1 | Four pages and a popup: Chat (in the installed app, and in a computer's browser), Vault, Connections, Settings, Invites popup; generated files open by link, not from a page | built | Workspace pages checked in screenshots (`scripts/ui-shots.ts`); Chat in `tests/appchat.test.ts` and local screenshots at 390 px, 320 px and laptop (PR #191) |
| R14.2 | Settings, contact: the agent's Messages number, email address and Telegram; a WhatsApp row with the agent's WhatsApp number once connected; each opens that channel. A WhatsApp section shows the user's connected number with Change | built | Settings screenshot checked (`scripts/ui-shots.ts`) |
| R14.6 | Settings, account: change name, change phone, add an iCloud email for iMessage, secure sign-in available once the device has been signed in for 3 days | built | Settings screenshot checked; iCloud email; passkey set-up verified (`scripts/passkey-check.ts`) |
| R14.7 | Same pages, sections and actions as the product being matched, with Impulse's own visual design (colours, typeface, logo, navigation style, illustrations) | built | Workspace in Impulse's design (screenshots in docs/progress.md) |
| R14.8 | Legal pages: terms with an India addendum; privacy policy with EEA and UK, US, and India (DPDP) sections; SMS terms; acceptable use policy | blocked | Gate: lawyer (terms with India addendum, privacy by region, SMS terms, acceptable use) |
| R14.9 | "Add to Home Screen" in Settings, on real phones only (not on a laptop or desktop, and not in a laptop browser imitating a phone, which the browser's platform gives away), shown whenever the workspace is open in the phone's browser and never once it is open as the app; nothing tries to tell whether it is already installed, since an iPhone cannot say and Chrome's answer proved unreliable. It sits first in Settings until Impulse has been installed once on any of the person's phones, which means opened as the app for the first time, on iPhone and Android alike (recorded once on the account; agreeing to Android's install dialog does not count until the app is opened), and last after that; the record only moves it, so it never needs clearing (the owner's ask, 2026-12-01). Its button reads Install. An open page or app, brought back from the background or clicked back into (a laptop window beside another never leaves view), checks whether a newer build has gone out and reloads itself onto it (never with a popup open or something typed), since a phone resumes it from memory rather than loading it again. On Android it opens the browser's own install dialog and a toast says Impulse is installed and to open it from the phone's apps; with no dialog to show, the toast says why (already installed, or a browser that cannot install it, or a page open inside another app). On iPhone and iPad it plays a real screen recording of the steps, made on the owner's iPhone in Safari (slowed down; before each tap it stops, dims the rest and pulses a ring round the thing to tap, then shows the press; about 28 seconds; his contact details, the people in the share sheet and his other apps are blurred; muted, in place, looping, a tap pauses it), with the steps in words beneath for the person's own browser, the one being shown marked, and a tap on a step taking the video to it (Safari on iOS 26, older Safari, Chrome on iPhone, others) and a line saying so when their browser is not the one recorded (the owner's ask, 2026-12-01: the recording replaced our drawings). The server answers requests for part of a file, which an iPhone needs before it plays a video | built | `web/src/lib/install.ts`, `web/src/components/install.tsx`, `web/src/components/install-guide.tsx`, `web/src/assets/install/iphone.mp4`; `tests/homescreen.test.ts`; checked in a local browser as an iPhone, an Android phone and a laptop. Not yet tried on a real phone |
| R14.10 | On a phone nothing scrolls sideways: popups scroll up and down only, a phone-width page cuts off anything wider than the screen instead of sliding, and a date field draws its box on a wrapper so an iPhone cannot size it wider than the form (WebKit bug 301648; the owner saw the personal info popup slide sideways, 2026-12-01) | built | `web/src/components/ui/input.tsx` (`DateInput`), `web/src/components/ui/dialog.tsx`, `web/src/styles.css`; checked in a local browser at 320, 360 and 390px on every page and popup, and with a date field forced too wide. Not reproduced or tried on a real iPhone |
| R14.11 | Under the last thing on a workspace page there is the same room as between two sections of the page (40px), on every screen: to the bottom menu bar on phones (the bar is a fixed 60px plus the home-indicator inset, and the page leaves exactly that much room) and to the end of the page on laptops. The top of the page is as it always was: 24px on phones, 32px on laptops (the owner's ask, 2026-12-01: only the bottom was to change) | built | `web/src/components/shell.tsx`; measured in a local browser on Settings, Vault and Connections at phone and laptop sizes: 40px between sections and 40px under the last thing. Not measured in the installed app on a real phone |
| R14.14 | An invite link and a trusted-people link show a card when pasted into a chat: what the link is, who it is from (first name), and a picture (R14.12 and R14.13 are kept for Chat in the app, issue #172) | built | `tests/page.test.ts` (tags read as a chat app's link reader) |
| R14.15 | Links people pass around have their own hosts, as Instinct's do: `files.impulse.you/<id>-<title>` for a page and `invite.impulse.you/j/<token>` for a trusted-people invitation. Each host answers only its own kind of link, never the workspace or the API, and never knows who is signed in: a private page and anything that needs the person (Share, sending the request) is handed to the app's host. Old links on the app's host keep working | built | `tests/hosts.test.ts`; as served: see the PR |
| R14.16 | A passkey is offered without being asked, as Instinct does: once on each device, wherever the person lands in the workspace (Chat or Settings), when that device has been signed in long enough to add one, can make one, and the person has none. "Not now" is an answer, and the Secure sign-in row stays | built | `tests/passkeyoffer.test.ts`; walked through in a browser with a stand-in fingerprint reader (offered, not offered again after "Not now", passkey created, never offered once one exists) |
| R14.12 | Chat is offered only where it can alert the person: in the installed app on any device, and in a computer's browser; a phone's or tablet's browser gets Settings and the install option instead. The installed app opens on Chat, a browser on Settings. | built | `tests/appchat.test.ts` (`canChat`), `tests/page.test.ts` (`/` served); local browser run (PR #191) |
| R14.13 | Notifications from Chat: asked for only after a tap, one per device, tied to the session (signing out ends them), sent only when the chat is not open, removed when the push service says the device is gone; only the known push services are accepted; the icon shows a badge until Chat is opened | built | `tests/appchat.test.ts`; needs VAPID keys set; checks on real phones listed on PR #191 |
| R14.17 | The Chats list as WhatsApp has it: each chat with its last message (and a mark for a photo, video, document, voice note or location), the time, an unread count and pin and mute marks; search across messages; All, Unread and Groups filters; Archived. A swipe right marks read or unread and pins, a swipe left mutes and archives, a press and hold offers the same and leaving a group. Unread counts only what alerted in the app (a message that went out on WhatsApp never counts), a muted chat sends no notification, and the icon's badge is the total. The chat slides in over the list; Back (the arrow, the phone's own, or iOS's edge swipe) closes whatever is open over the chat first, then returns to the list, including when the app was opened straight on the chat A swipe that starts at the left edge is the phone's own Back, never a reply. Haptics as WhatsApp gives them where a web app can: Android vibrates; an iPhone ticks only for a real tap (since iOS 26.5 nothing can tick from code), so taps that tick in WhatsApp tick, a press and hold ticks as the finger lifts, and a swipe cannot tick mid-way | built | `tests/appchat.test.ts` (unread, mute, read, state, leaving); scripted touch run in Chromium (swipes both ways, pin, mute, archive, unread, search, press and hold); WebKit: open from the list, Back by arrow and by history (PR #198) |
| R14.18 | Location as WhatsApp has it. Sending: a full-screen map with the person's place and its accuracy; "Send your current location", or move the map to put a pin anywhere and send that place with its name and address (looked up only once the map stops). In the chat: a real map with the place written under it. A tap opens it full screen, and "Open in Maps" asks which app: Apple Maps (iPhone), Google Maps, Waze, or copy the address, each a plain https link so it works with or without the app. The send screen also lists the places nearby by name and finds places by name (from Photon, komoot's open geocoder on OpenStreetMap data, asked by our server, never with who asked). A phone never contacts the map provider: our server fetches map tiles and addresses from OpenStreetMap, names itself, keeps what it fetched for at least a week, fetches nothing ahead of need, and every map carries "© OpenStreetMap contributors". Live location is not offered (a web app cannot report where a person is once closed) | built | `tests/appchat.test.ts` (place travels with its name; tile, place and places routes validated, kept and limited; map arithmetic; the links); scripted run in Chromium and WebKit with the browser's position set (PR #198) |
| R14.19 | Voice notes as WhatsApp has them: hold to record, slide left to cancel, slide up (or tap) to lock; locked, the sound is drawn live and the recording can be paused, listened to, carried on, deleted or sent; a pause is left out of the note's length. The bubble draws the note's real shape, turns blue once heard, plays at 1, 1.5 or 2 times, can be dragged to any point, and the next note plays by itself. Small sounds mark start, send and cancel. Recorded at 32 kbit/s, MP4 where the browser can record it, at most 10 minutes; a recording interrupted (a call, the app sent to the background) is kept paused, not lost. A note keeps playing after its chat is left, in a slim bar on the other screens (play, speed, ✕, a tap on the name goes back); a note recorded elsewhere gets its real shape, worked out on the phone when it first comes into view | built | `tests/appchat.test.ts` (shape and length stored; bars); scripted run in Chromium with a stand-in microphone; not run in WebKit, whose test browser has no microphone (PR #198) |
| R14.20 | Photos, videos and documents as WhatsApp sends them: the attach panel in the keyboard's place (Photos, Camera, Location, Document; on a computer a small menu), Document asking "Choose from files" or "Choose photo or video"; a send screen to look through what was chosen, add, remove and caption; a picture made smaller before it goes (long edge 1600 px) with its shape and a blurred preview so its bubble is right at once, a video with its length and its first frame as a picture, while Document sends the original; a ring that fills while it goes up, with a cross to stop; a file over 64 MB refused before anything is uploaded. The viewer flies out of the thumbnail, pages by a swipe, zooms by two fingers or a double tap, and closes on a drag down. A message can be forwarded to any of the person's chats (it arrives marked Forwarded), starred (kept under Starred messages) and deleted from the person's own Chat (not from what Impulse has read); a star and a delete are one person's own, also in a group. On a laptop files can be dropped onto the chat. A link's card shows above the field while typing (made by the server under the same strict rules as every card); ✕ sends the message without it | built | `tests/appchat.test.ts` (star, delete and forward; the ceiling; a video's length and picture; sizing; viewer limits); scripted touch run in Chromium (photos, video, document, stop, too big, viewer, menu, laptop drop) and WebKit (photos, viewer, menu, star, forward, delete) (PR #198) |
| R14.3 | Training toggle; a change applies going forward | built | Settings → Data controls toggle (applies from now on) (code only, untested live) |
| R14.4 | Delete imported external data, Google data-deletion status, delete account, deletion by asking in chat (Phase 2) | built | `tests/account.test.ts` (deletion erases data and frees the number; imported data alone); `account_deletion` from chat |
| R14.5 | Daily allowances that reset at the person's local midnight. Chat: past the day's model spend, replies are slowed (each waits two minutes; five until the owner shortened it on 28 Nov 2026), not stopped, and the person is told once (the owner's decision, 27 Nov 2026). The people who run Impulse (IMPULSE_ADMIN_PHONES) have no allowance. Calls: 10 minutes a day, in and out together; past it calls stop altogether until the reset | built | `tests/core.test.ts` (slowed replies, told once, nothing dropped, finished work still at once); `tests/calls.test.ts` (calling allowance, calls stop in every direction past it) |

## R15. Safety layer (R15.1 in Phase 2, before real inboxes and money; the rest in Phase 5)

| ID | Requirement | Status | Proof |
|---|---|---|---|
| R15.1 | Web and email content is treated as data, never as instructions | live | live: `npm run scenarios groceries` (a planted review ignored and reported) and `src/safety/monitor.live.test.ts` (a planted email can't pose as the request) |
| R15.2 | A monitor separate from the agent can pause or block an action | live | live: `src/safety/monitor.live.test.ts` (blocks a planted email of private data, allows a routine step); runs on every watched action in turns and tasks |
| R15.3 | The agent's claim that it did something is checked before it is sent | built | `src/agent/task.ts` finish: a claim of an order or booking is checked against the page |

## R16. Mac app (later)

| ID | Requirement | Status | Proof |
|---|---|---|---|
| R16.1 | iMessage through the user's own Mac | blocked | Mac app: design note only in this PR |
| R16.2 | A browser on the user's Mac for the agent's tasks | blocked | Mac app: design note only in this PR |

## Acceptance scenarios

Scripted end to end; a requirement is `live` only when its scenario passes
from a real phone.

1. Money recovery: order audit, flight-delay compensation, unclaimed property, bill negotiation, cancelling a trial.
2. Travel: book a flight with seat and bag, check in, rebook after a schedule change, track a price.
3. Restaurants: book, change, watch for a table.
4. Groceries and food, including an Indian quick-commerce order paid on confirmation.
5. Shopping with approval; a restock or ticket-release watch.
6. Email, calendar and daily briefs with approval-first replies.
7. Doctor, DMV and other appointments; a government form.
8. Kids and school: portal checks and reminders.
9. Research and building: a CRM, a lead list, an apartment hunt, a web page.
10. A couple's dinner booked agent to agent with a redacted itinerary shared; ten agents settle on a time; a group chat plans a trip with one member's agent paying after its owner's yes.

## Settled from observed behaviour

- UPI: none; Indian users pay with a vault card (bank code given in chat) or Link.
- WhatsApp calls: a deliberate addition beyond the product being matched (whose WhatsApp is chat only).
- Stripe Link and Link balance: deferred until a Stripe account exists; cards use Impulse's own vault.
- Group chats: iMessage only.
- Access levels: plain language in chat, no named levels.
- Not shown publicly, closest behaviour used: vault links need a signed-in session (the 1Password flow signs in first); vault links expire (Link approvals do); the workspace's top-right menu holds sign-out (the older workspace's menu did).

## Provenance audit

Rows whose first source was the mirrored front end, and the public source
each rests on now. Video ids are YouTube; "official" is the founder's or
company's public post or page.

| Row | Public source |
|---|---|
| R1.2, R1.3 (country picker, code, name, email, date of birth, gender) | sign-up walkthroughs: `lsc3hhHSy98`, `x2ykPqtFi7Q`, `V8ZueIEOC8c`, `xNPC_t3ZEgQ` |
| R1.4 (iMessage or WhatsApp, QR codes) | `lsc3hhHSy98`, `o05ukf_od1A`, `0YcmSS0DTc4` |
| R1.5 (linking a WhatsApp number by link and code) | `o05ukf_od1A`, `xNPC_t3ZEgQ` |
| R1.6 to R1.8 (waitlist, invite quota, invite states) | official posts of 1 and 2 Sep; `V8ZueIEOC8c`, `yGQn1blssoo`; Carly's public sign-up check |
| R3.1, R3.2 (agent number and email shown in the workspace) | `lsc3hhHSy98`, `yGQn1blssoo`, `-FOj9OWxsrk`; official post of 8 Sep |
| R5.1 (vault sections) | `mUAsaprJ66s`, `lsc3hhHSy98`, `qr51FlkRGLU` |
| R5.2 (link to a web form for a missing login) | `RkoXIAZo9b4`, `xNPC_t3ZEgQ` (11:20, request-scoped URL), `6Yeo6M8-W_8`, `8_zPVCoO1NM` (4:48 to 5:25, forms); The Verge hands-on |
| R5.4 (authenticator codes from stored keys) | official post of 11 Sep |
| R6.2 (Link approval page) | official post of 28 Aug (demo); `8_zPVCoO1NM` (15:22 to 15:28, chat card and Link page); `6Yeo6M8-W_8` |
| R6.9 (hotel checkout, card only at checkout) | official post of 9 Oct; Instinct's own demo `H3hp7XO0Q9U` |
| R7.2 to R7.4 (connector list) | `mUAsaprJ66s`, `qr51FlkRGLU`, `Q_K-HwnzfWU`, `xNPC_t3ZEgQ` |
| R14.3 (training toggle) | `lsc3hhHSy98`, `MD6Wh2PC_VE`; privacy policy |
| R14.5 (daily allowance) | dev.to user report of 24 Nov (weak: one source) |
| R16 (Mac app, local iMessage and browser) | official download page; press report of the leaked settings (no announcement) |
| R2.12, R2.13, R5.1, R7.2 to R7.8, R10.4, R10.18, R14.1, R14.2, R14.6 | the workspace pages as described by the owner from their own account, 2026-11-25 |

The first round's other mirror findings (route names, feature-flag names, an
address-change limit, a security-testing setting) are not requirements and
were not carried over.
| R1.2, R2.10, R6.1, R10.1, R10.2, R10.4 to R10.6, R11.1, R12.1, R12.2 | videos `o05ukf_od1A`, `xNPC_t3ZEgQ`, `8_zPVCoO1NM`, `CKNY-xzsDSY`, `-VL4VKHrnpU`, `RkoXIAZo9b4`, `lsc3hhHSy98`, `lDlEiWlqLpE`; founder posts of 9 Sep, 16 Sep, 23 Sep, 27 Oct; 1Password help page |
| R1.10, R1.11, R3.1 (separate WhatsApp number) | the connect-WhatsApp page and result as captured by the owner from their own account, 2026-11-25; `o05ukf_od1A` (1:27, connect step) |
| R3.2 (random address assigned at sign-up) | the Settings page as described by the owner from their own account, 2026-11-25 |
| R1.2, R3.6 (separate WhatsApp sign-in number) | the owner's own sign-up from instinct.com, 2026-11-25: the code came on WhatsApp from a number named "Instinct Sign-in" |
