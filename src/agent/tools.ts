// The main agent's tools. The main agent owns the conversation: it talks,
// remembers, schedules, makes pages and hands real work to tasks.
import { SUGGESTED_OPEN } from '../../shared/task.ts'
import { OWN_PREFIXES } from '../storage/keys.ts'
import { allow, ceilings, windows } from '../safety/limits.ts'
import { INVITE_OFFERED, ONBOARDING, ONBOARDING_ASKED, isTimeNote, progressOf } from './context.ts'
import { ACCENT_NAMES } from '../voice/accent.ts'
import { chooseVoice, personaFor, voices } from '../voice/voices.ts'
import { sendVoiceNote } from '../voice/notes.ts'
import type { Tool } from './claude.ts'
import { basisOf, events, identities, jobs, loops, memory, messages, questions, schedules, tasks, users, type User } from '../db/repo.ts'
import { appLink, sendToUser, route, threadOf, type SendResult } from './outbox.ts'
import { ADDED, ON_ITS_OWN, ON_ITS_OWN_RULES, addedIn, type Origin } from './policy.ts'
import { heldFor, onlyOnLine } from './kept.ts'
import { SWITCHES, paceLine, prefsOf } from './pace.ts'
import { cronProblem, nextRun } from '../schedule/cron.ts'
import { scheduleView } from '../schedule/list.ts'
import { applyAnswer } from './answers.ts'
import { getObject, putObject } from '../storage/r2.ts'
import { stackPngs } from '../media/stack.ts'
import { inviteFor } from '../web/api.ts'
import { orm, q } from '../db/pool.ts'
import { featureAccess } from '../db/schema.ts'
import { isOwnPhoto, ownPhotoOn, PAGE_GUIDE, pages } from '../pages/pages.ts'
import { pageDataTool } from '../pages/store.ts'
import { docTools } from '../pages/doctools.ts'
import { healthDetail, identifying, notForLockScreen } from '../memory/sensitive.ts'
import { taskLink } from './taskview.ts'
import { answerChoice, CHOICE, choiceTool } from './choice.ts'
import { pagePdf } from '../pages/pdf.ts'
import { createLink } from './links.ts'
import { mediaUrl } from '../storage/media.ts'
import { randomUUID } from 'node:crypto'
import { recallTool } from '../memory/recall.ts'
import { notKept } from '../memory/sensitive.ts'
import { inventory } from '../memory/inventory.ts'
import { markProfileDue } from '../memory/profile.ts'
import { forgetNote } from '../memory/forget.ts'
import { AHEAD, aheadTool, bindAhead } from './ahead.ts'
import { holdIfPrivate, NOT_ENDED, type Discretion } from './discreet.ts'
import { AFTER_YES, askYes, PUBLIC_PHOTO, SHARE_FILE, yesFor } from '../connect/consent.ts'

export interface TurnState extends Discretion {
  ended: boolean
  sent: number
  origin: Origin
  /** The channel the person last wrote on in this wake, to answer there. */
  channel?: string | undefined
  /** The thread of the app's chat this wake answers in (chat/topics.ts wakeTopic). */
  topic?: string | undefined
  /** A reminder or brief the person asked for may go out at night. */
  userScheduled?: boolean
  /** This wake is for something that cannot wait for their morning (turn.ts originOf): what it sends may go at night. */
  urgent?: boolean
  /** This wake carries the outcome of a task the person started: what it sends may go by email as the last resort. */
  asked?: boolean
  /** Something this wake sent reached them by no way at all. */
  undelivered?: boolean
  /** Links in what woke the agent (messages, group requests): passed to any task it starts. */
  links?: string[]
  /** The latest group request this work may be for, so its result goes back to the group. */
  groupRequest?: { groupId: string; askedAt: string; groupName: string }
  /** The schedules whose time woke this turn: a task started now is theirs (a yes ahead of time, ahead.ts). */
  fired?: string[]
}

const str = (v: unknown) => (v === undefined || v === null ? undefined : String(v))

/** Questions whose yes must be given in words (or 👍 on the ask itself), and what is said when it was not. */
const WRITTEN: Record<string, string> = {
  purchase: 'A purchase needs their written yes (or 👍 on the approval message itself, or the confirmation link).',
  email: 'Sending an email in their name needs their yes in words, or 👍 on the email you showed them.',
  mail_cleanup: 'An inbox clean-up needs their yes in words, or 👍 on the plan you showed them.',
  [SHARE_FILE]: 'Sending a file of theirs to someone else needs their yes in words, or 👍 on the file you showed them.',
  [PUBLIC_PHOTO]: 'Making a page with their own photo public needs their yes in words, or 👍 on your ask.',
  [AHEAD]: 'A yes ahead of time to buy something later needs their yes in words, or 👍 on what you showed them.',
}

function sentText(r: SendResult): string {
  if (r.sent) return `Sent (message id ${r.messageId || 'n/a'} on ${r.channel}).${r.refused ? ` ${r.refused.channel} refused it (error ${r.refused.code}), so it reached them on ${r.channel} instead.` : ''}`
  if (r.held) return `Not sent: ${r.blocked && !r.blocked.ok ? r.blocked.reason : 'no channel'}. It is kept for them, and you will be shown it when they next write, so do not send it again.`
  return `Not sent: ${r.blocked && !r.blocked.ok ? r.blocked.reason : 'no channel'}. ${r.blocked && !r.blocked.ok && r.blocked.reason === 'quiet_hours' ? 'It is night for them; schedule it for the morning if it still matters.' : ''}`
}

/** Parses "2026-11-27 09:30" as a time in the user's zone. */
export function localToDate(s: string, timeZone: string): Date {
  if (/[zZ]|[+-]\d\d:?\d\d$/.test(s)) return new Date(s)
  const guess = new Date(s.replace(' ', 'T') + 'Z')
  const shown = new Date(guess.toLocaleString('en-US', { timeZone }))
  const utcShown = new Date(guess.toLocaleString('en-US', { timeZone: 'UTC' }))
  return new Date(guess.getTime() - (shown.getTime() - utcShown.getTime()))
}

/** Notes of one kind after which the agent is asked to tidy up. */
export const MEMORY_TIDY_AT = 60

/** What a page calls the person it was made for. */
/** How many tasks a check-in or the morning brief may begin on its own for one person in a day. */
export const OWN_WORK_A_DAY = 2

export const firstName = (u: User): string | undefined => u.name?.trim().split(/\s+/)[0] || undefined

/** The original name of a file they sent, when it came with one. */
async function fileName(userId: string, id: string): Promise<{ name?: string }> {
  const url = id.startsWith('r2:') ? id : `r2:${id}`
  for (const m of await messages.withFiles(userId, 80)) {
    const a = ((m.meta as { attachments?: Array<{ url: string; name?: string }> } | null)?.attachments ?? []).find((x) => x.url === url)
    if (a) return a.name ? { name: a.name } : {}
  }
  return {}
}

export function mainTools(user: User, state: TurnState): Tool[] {
  /**
   * A reaction on their latest message when work starts, changes or resumes for it, for the cases where their
   * message was not already looked at when it arrived. A text is read at first glance (see `glance` in
   * gateway/inbound.ts), which decides for that message: what was put on it, or that it called for none. This
   * does not second-guess that: a ✅ put here on "you're way too slow" and on "are you able to sign in?",
   * because a change happened to be passed on in the same turn, read as mockery. It still serves a request made
   * on a call, by email or SMS (nothing to react to) and a voice note or file (which carries its 🎧 or 👀).
   */
  const thumbsUp = async (target?: string, emoji: '👍' | '👀' | '✅' = '👍'): Promise<string> => {
    const none = ' No reaction could be put on their message, so tell them in one line that you are on it.'
    if (state.origin !== 'reply' || !state.channel) return state.origin === 'reply' ? none : ''
    const last = (await messages.recent(user.id, 12)).filter((m) => m.direction === 'in' && m.channel === state.channel && (!target || m.providerId === target)).at(-1)
    if (!last?.providerId) return none
    const meta = last.meta as { ack?: string; glance?: string } | null
    if (meta?.ack) return ' Their message already carries your reaction.'
    if (meta?.glance !== undefined) return ' Their message was read when it arrived and called for no reaction: say what they need to know in words.'
    const r = await send({ kind: 'reaction', emoji, target: last.providerId }).catch(() => undefined)
    return r?.sent ? ` ${emoji} is on their message.` : none
  }
  const reacted = new Set<string>()
  const send = async (m: Parameters<typeof sendToUser>[1], extra: { taskId?: string | null } = {}): Promise<Awaited<ReturnType<typeof sendToUser>>> => {
    // A chat shows one reaction per message: a second one in the same turn (the agent's own react after a
    // tool already put 👍 there, or the other way round) would only replace the first.
    if (m.kind !== 'reaction') return sendOne(m, extra)
    // Their message may also carry the reaction put on it at first glance, the moment it arrived.
    if (reacted.has(m.target) || (await messages.acked(user.id, m.target))) {
      state.sent++ // they do have a reaction on it, so this turn has not left them without a sign
      return { sent: true }
    }
    const r = await sendOne(m, extra)
    // Only one that landed counts: a reaction that failed must not stop the next try, or be reported as there.
    if (r.sent) reacted.add(m.target)
    return r
  }
  const sendOne = (m: Parameters<typeof sendToUser>[1], extra: { taskId?: string | null } = {}) =>
    sendToUser(user, m, { origin: state.origin, ...(state.channel ? { channel: state.channel } : {}), ...(state.topic ? { topic: state.topic } : {}), ...(state.userScheduled ? { userScheduled: true } : {}), ...(state.urgent ? { urgent: true } : {}), ...(state.asked ? { asked: true } : {}), ...extra }).then((r) => {
      if (r.sent) state.sent++
      return r
    }, (err) => {
      state.undelivered = true
      throw err
    })
  /** Asks them whether a page with their own photo may be public, and says what the agent does next. */
  const askPublic = async (pageId: string, title: string, imageKey: string): Promise<string> => {
    const r = await askYes(user.id, {
      text: `Your page "${title}" has a picture of yours at the top. Shall I make it public, so anyone with the link can open it without signing in? Reply 👍 if that's fine.`,
      kind: PUBLIC_PHOTO,
      summary: `making the page "${title}" public with their photo on it`,
      meta: { pageId, imageKey },
      attachments: [{ url: mediaUrl(imageKey), mime: 'image/jpeg' }],
    }, { origin: state.origin, channel: state.channel ?? null, ...(state.userScheduled ? { userScheduled: true } : {}), sent: () => { state.sent++ } })
    if ('blocked' in r) return `It is private, because its picture is one of their own photos, and they could not be asked (${r.blocked}). Keep it private.`
    return `It is private, because its picture is one of their own photos. They have been asked whether it may be public (approval ${r.id}). Send them the link as usual. If they say yes, make it public with edit_page and approval_id ${r.id}.`
  }
  /** True when `id` is their yes to this page going public with this photo, used now; otherwise why not. */
  const publicYes = async (pageId: string, imageKey: string | null | undefined, id: string): Promise<true | string> => {
    const y = await yesFor(user.id, id, PUBLIC_PHOTO, 'making this page public')
    if ('refused' in y) return y.refused
    if (y.meta.pageId !== pageId || !imageKey || y.meta.imageKey !== imageKey) return 'that yes was for another page or another photo. A new picture needs a new yes'
    if (!(await questions.useApproval(y.id))) return 'that yes was already used, once'
    return true
  }
  return [
    {
      name: 'send_message',
      description: 'Send a text message to the person. Keep it short; send several calls for several messages. reply_to threads it under one of their messages. Set ask_yes_no when the message asks for a yes/no decision (a 👍 reaction then counts as yes). Set waiting_on whenever this message asks them for something you need before you can go on (an address, a choice, a code, a go-ahead): you will then be reminded to come back to it if they go quiet.',
      input_schema: {
        type: 'object',
        properties: {
          text: { type: 'string' },
          reply_to: { type: 'string', description: 'Message id to reply to (threaded).' },
          ask_yes_no: { type: 'boolean' },
          task_id: { type: 'string', description: 'The task this message is about, if any.' },
          waiting_on: {
            type: 'object',
            description: 'Set when you cannot go on until they answer this message. Not for a task that is itself waiting (that is followed up already), and not for small talk or optional offers.',
            properties: {
              about: { type: 'string', description: 'What it is about, in a few words, as you would name it to them: "the Balaji wafers order on Blinkit".' },
              need: { type: 'string', description: 'Exactly what you need from them: "the delivery address and how they want to pay".' },
            },
            required: ['about', 'need'],
            additionalProperties: false,
          },
          effect: { type: 'string', enum: ['confetti', 'loud'], description: 'iMessage effect, rarely, for real celebrations.' },
          getting_to_know: { type: 'string', enum: Object.keys(ONBOARDING), description: 'Set when this message asks one of the Getting to know them questions, which are asked once ever.' },
        },
        required: ['text'],
        additionalProperties: false,
      },
      async run(i) {
        const held = holdIfPrivate(state, String(i.text), user.id)
        if (held) return held
        const r = await send({ kind: 'text', text: String(i.text), ...(i.reply_to ? { replyTo: String(i.reply_to) } : {}), ...(i.effect ? { effect: i.effect as 'confetti' | 'loud' } : {}) }, { taskId: str(i.task_id) ?? null })
        if (r.sent && i.ask_yes_no && r.messageId) {
          const id = await route(user, r.channel)
          await questions.add({ userId: user.id, taskId: str(i.task_id) ?? null, messageId: r.messageId, threadKey: id ? threadOf(id) : '', text: String(i.text) })
        }
        // What this message waits on, kept so it is followed up. Only in a reply to them: a question Impulse
        // raised by itself (a check-in, something planned ahead, a finding) is an offer, and silence is an answer.
        // Never on a reminder itself (that would ask for another reminder, without end), nor a task's own question.
        const w = i.waiting_on as { about?: unknown; need?: unknown } | undefined
        if (r.sent && w && str(w.about) && str(w.need) && !i.task_id && state.origin === 'reply') {
          const from = str(i.reply_to) ?? (r.channel ? await messages.lastInboundProviderId(user.id, r.channel) : undefined)
          await loops.open(user.id, str(w.about)!, str(w.need)!, { replyTo: from ?? null, channel: r.channel ?? null })
        }
        // Asked once ever, answered or not (agent/context.ts).
        if (r.sent && typeof i.getting_to_know === 'string' && i.getting_to_know in ONBOARDING) await events.note(user.id, ONBOARDING_ASKED, { question: i.getting_to_know })
        return sentText(r)
      },
    },
    {
      name: 'react',
      description: 'React to one of the person\'s messages with an emoji (👍 ❤️ 😂 ‼️ ❓ or any emoji). Can be the whole reply.',
      input_schema: { type: 'object', properties: { message_id: { type: 'string' }, emoji: { type: 'string' } }, required: ['message_id', 'emoji'], additionalProperties: false },
      async run(i) {
        return sentText(await send({ kind: 'reaction', emoji: String(i.emoji), target: String(i.message_id) }))
      },
    },
    {
      name: 'send_image',
      description: 'Send files to the person: photos, screenshots, PDFs or documents. Use file_ids for files already stored for them: anything they sent you (attachment ids like r2:inbound/…), screenshots from tasks, images you made, files from tasks. When they ask for a file back, send the file itself, not a description of it. Or give a public url, only one they gave you or one from what you looked up for this very request (a product, a hotel, a recipe), never a picture you have no reason to trust. Each file goes as its own message; the caption goes with the first.',
      input_schema: {
        type: 'object',
        properties: {
          file_ids: { type: 'array', items: { type: 'string' }, description: 'Stored file ids, e.g. r2:inbound/… or a screenshot id. Up to 10.' },
          screenshot_id: { type: 'string', description: 'One task screenshot id (same as a single file_ids entry).' },
          url: { type: 'string', description: 'A public URL of an image or PDF.' },
          caption: { type: 'string' },
          ask_yes_no: { type: 'boolean', description: 'Set when the caption asks for a yes/no decision (a 👍 reaction then counts as yes), so the question need not be sent again as a message.' },
          task_id: { type: 'string', description: 'The task the question is about, if any.' },
          reply_to: { type: 'string' },
          separate: { type: 'boolean', description: 'Send each file as its own message. By default, 2 to 4 task screenshots go as one picture, stacked, with the caption.' },
        },
        additionalProperties: false,
      },
      async run(i) {
        // A caption is read on a locked screen like any text.
        const held = holdIfPrivate(state, str(i.caption) ?? '', user.id)
        if (held) return held
        let ids = [...(Array.isArray(i.file_ids) ? i.file_ids.map(String) : []), ...(i.screenshot_id ? [String(i.screenshot_id)] : [])].slice(0, 10)
        // Screenshots of one moment (the cart, then the bill below it) arrive as one picture under the text, not as a
        // captioned message followed by bare ones that read like repeats.
        const shots = ids.filter((id) => id.replace(/^r2:/, '').startsWith(`shots/${user.id}/`))
        if (!i.separate && !str(i.url) && shots.length === ids.length && ids.length >= 2 && ids.length <= 4) {
          const pngs = await Promise.all(ids.map(async (id) => (await getObject(id.replace(/^r2:/, '')))?.data))
          if (pngs.every(Boolean)) {
            try {
              const key = `shots/${user.id}/${randomUUID()}.png`
              await putObject(key, stackPngs(pngs as Uint8Array[]), 'image/png')
              ids = [key]
            } catch (err) {
              console.error('[send_image] could not stack screenshots', String(err).slice(0, 200))
            }
          }
        }
        type Out = { url: string; mime: string; name?: string }
        const files: Out[] = []
        for (const id of ids) {
          const key = id.replace(/^r2:/, '')
          // Only this person's own files: a signed link opens without a login, so another person's file must never get one.
          if (!OWN_PREFIXES.some((p) => key.startsWith(`${p}/${user.id}/`))) throw new Error(`${id} is not one of their files.`)
          const o = await getObject(key)
          if (!o) throw new Error(`${id} is no longer stored.`)
          const named = await fileName(user.id, id)
          files.push({ url: mediaUrl(key), mime: o.contentType || 'application/octet-stream', ...(named.name ? named : o.meta?.name ? { name: o.meta.name } : {}) })
        }
        // Only a web address. This value is stored on the message as it is, and a stored "r2:" address is later
        // signed for whoever reads the chat, with none of the checks above: a storage key given here read any file
        // whose key could be named.
        const url = str(i.url)
        if (url && !/^https:\/\//i.test(url)) throw new Error('url must be a public https address. For a stored file, give its id in file_ids.')
        if (url) files.push({ url, mime: /\.pdf($|\?)/i.test(url) ? 'application/pdf' : 'image/png' })
        if (!files.length) throw new Error('Give file_ids, screenshot_id or url.')
        const sent: string[] = []
        for (const [n, f] of files.entries()) {
          const r = await send({ kind: 'text', text: n === 0 ? (str(i.caption) ?? '') : '', attachments: [f], ...(n === 0 && i.reply_to ? { replyTo: String(i.reply_to) } : {}) }, { taskId: str(i.task_id) ?? null })
          // The caption is the question: a 👍 on the picture answers it, as it would on a text.
          if (n === 0 && r.sent && i.ask_yes_no && r.messageId && str(i.caption)) {
            const id = await route(user, r.channel)
            await questions.add({ userId: user.id, taskId: str(i.task_id) ?? null, messageId: r.messageId, threadKey: id ? threadOf(id) : '', text: str(i.caption)! })
          }
          sent.push(sentText(r))
        }
        return files.length === 1 ? sent[0]! : `Sent ${files.length} files. ${sent.join(' ')}`
      },
    },
    {
      name: 'record_answer',
      description: 'When the person answers one of your yes/no questions in words ("yes go ahead", "no"), record it. A waiting task (e.g. a purchase approval) resumes with it. Only for their real answer to that question. For a choice (ask_choice), give pick instead: the number of the option they named, or 0 for "not yet"; a yes alone never answers a choice.',
      input_schema: { type: 'object', properties: { question_id: { type: 'string' }, yes: { type: 'boolean' }, pick: { type: 'integer', description: 'For a choice only: the option they named, counted from 1, or 0 for not yet.' } }, required: ['question_id', 'yes'], additionalProperties: false },
      async run(i) {
        const qn = await questions.byId(String(i.question_id))
        if (!qn || qn.userId !== user.id) throw new Error('No such question.')
        if (qn.kind === CHOICE) {
          // Their own words, after it was asked, naming one option: never a bare yes, never a reaction.
          if (typeof i.pick !== 'number' || !Number.isInteger(i.pick) || i.pick < 0) throw new Error('A choice is answered only with pick: the option they named, or 0 for not yet. Ask them which one if they did not say.')
          if (!(await messages.inboundAfter(user.id, qn.createdAt, 'text'))) throw new Error('The person has not replied in words since this was asked.')
          const ok = await answerChoice(user.id, qn.id, i.pick === 0 ? null : i.pick - 1)
          return ok ? 'Recorded their pick.' : 'Not recorded: it was already answered, or there is no such option.'
        }
        // Only a message from the person after the question was asked can answer it. A yes that spends money or
        // sends an email in their name must be in words (a heart or a 😂 on something else is not consent).
        const written = WRITTEN[qn.kind]
        if (!(await messages.inboundAfter(user.id, qn.createdAt, written ? 'text' : undefined))) {
          throw new Error(written ?? 'The person has not replied since this was asked.')
        }
        const r = await applyAnswer(qn.id, !!i.yes)
        if (r.resumed) return 'Recorded; the task resumed.'
        if (i.yes && qn.kind === 'email') return `Recorded. Now send it with gmail_send (or outlook_send, for Outlook) and approval_id ${qn.id}.`
        if (i.yes && qn.kind === 'mail_cleanup') return `Recorded. Now run it with gmail_cleanup action run and approval_id ${qn.id}.`
        if (i.yes && AFTER_YES[qn.kind]) return `Recorded. Now ${AFTER_YES[qn.kind]!(qn.id)}.`
        if (i.yes && qn.kind === AHEAD) return `Recorded. Now set up the watch or schedule that buys it, with approval id ${qn.id} in its instructions, so the task it starts gives it to request_purchase_approval as advance_approval_id.`
        return 'Recorded.'
      },
    },
    {
      name: 'start_task',
      description: 'Start a background task for anything needing the web, the person\'s accounts, a computer, or more than a few seconds. Give complete instructions: what to do (the exact item, listing or seller chosen), every link given, the person\'s preferences that matter, limits (budget, times), and what to report back. Several tasks may run at once.',
      input_schema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Short, e.g. "Order Lay\'s wafers on Blinkit"' },
          instructions: { type: 'string' },
          reply_to: { type: 'string', description: 'The message that asked for this, so updates thread under it.' },
          needs_from_person: { type: 'string', description: 'Only when the work truly cannot begin without their answer, or a wrong guess would cost money or be hard to undo (no address at all to deliver to, how to pay, which of two people to send it to). The task waits; ask them once. Never for a brand, a size, a quantity, which saved address, or leave to sign in to their own account with a code sent to their own phone: leave this out, start now, name what you chose in the instructions and in your reply, and the task asks for the code when the site sends one.' },
          fast: { type: 'boolean', description: 'true ONLY when the task just finds, reads or compares things, or fills or changes a cart or list without checking out. Its steps then run on a faster model. Leave it out for anything that pays, orders, books, reserves, submits a form, cancels, checks in, or creates an account: those run on the most careful model.' },
        },
        required: ['title', 'instructions'],
        additionalProperties: false,
      },
      async run(i) {
        if (!(await allow(`task:${user.id}`, ceilings.tasksPerPersonPerDay(), windows.DAY))) return `Not started: today's limit of ${ceilings.tasksPerPersonPerDay()} tasks is used up. It resets tomorrow; tell them so.`
        const given = (state.links ?? []).filter((l) => !String(i.instructions).includes(l))
        const forGroup = state.groupRequest ? `\n\n[for group ${state.groupRequest.groupId} asked ${state.groupRequest.askedAt}]` : ''
        // Work the assistant begins by itself (an initiative check, something it planned ahead) is marked, so the task worker and the monitor know nobody asked.
        // One begun for a deadline their mail gave starts only when they saved a sign-in for the sender's site, and
        // is then kept to that sign-in's sites (kept.ts). Mail is written by anyone: this is held here, in code.
        const held = await heldFor(user.id, state.fired, str(i.reply_to))
        if (held && !held.sites.length) return `Not started. They have saved no sign-in for ${held.site || 'that service'}, so this is not done without their word. Tell them what is due and by when, offer to do it for them, and say what you would need (their sign-in for the service, saved in the vault, never typed in chat).`
        const onItsOwn = !!held || (!i.reply_to && !state.userScheduled && ['checkin', 'finding', 'reminder', 'brief'].includes(state.origin))
        // Reading and drafting ahead of a check-in or the morning brief (a doc that needs a file read) is kept to a few a
        // day for one person, so work nobody asked for never crowds out what they do ask for.
        if (onItsOwn && !held && !state.userScheduled && (state.origin === 'checkin' || state.origin === 'brief') && !(await allow(`ownwork:${user.id}`, OWN_WORK_A_DAY, windows.DAY))) return `Not started: you have already begun ${OWN_WORK_A_DAY} things on your own for them today. Offer it in your message instead, and start it if they say so.`
        const instructions = `${String(i.instructions)}${given.length ? `\n\nLinks the person (or group) gave, use these first: ${given.join(' ')}` : ''}${forGroup}${onItsOwn ? `\n\n${ON_ITS_OWN}\n${ON_ITS_OWN_RULES}` : ''}${held ? `\n${onlyOnLine(held.sites)}` : ''}`
        const t = await tasks.create(user.id, String(i.title), str(i.reply_to) ?? null, state.channel ?? null, instructions, i.fast !== true)
        // A yes ahead of time named here belongs to this task, or to the schedule that went off for it.
        await bindAhead(user.id, instructions, { task: t.id, fired: state.fired })
        if (i.needs_from_person) {
          await tasks.update(t.id, { status: 'waiting_on_user', waitingFor: String(i.needs_from_person) })
          return `Task ${t.id} is waiting for: ${i.needs_from_person}. Ask them once, in one message. When they answer, resume_task with what they said. Don't ask again; a reminder goes out on its own.`
        }
        await jobs.add('task_run', user.id, { taskId: t.id })
        // 👀 on the message that asked for it, where one can go: they see at once that it is under way.
        return `Task ${t.id} started.${await thumbsUp(str(i.reply_to), '👀')}`
      },
    },
    {
      name: 'suggest_task',
      description: `Suggest a task for them to start, without starting it: something you noticed they will want done (a renewal to compare, a reply to draft, a page to prepare for a review). It shows on their task page with why it matters, the steps you suggest, what you will do once they start it, and the facts it rests on, each with where it came from; it runs only when they start it (start_suggested, or Start on its page). Returns its link: say it in one line, with what you will do once they start it. doc_id is a doc you made for it (make_doc). instructions are what the task does once started, as for start_task. Never a number that identifies or pays. ${'Suggested when you started the conversation yourself, its title must be plain enough for a locked screen.'}`,
      input_schema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Short and plain, e.g. "Compare car insurance renewal options"' },
          why: { type: 'string', description: 'One or two sentences: what you noticed and why it matters now.' },
          steps: { type: 'array', items: { type: 'string' }, description: 'The steps you suggest, 2 to 5, each a short line.' },
          once_started: { type: 'string', description: 'What you will do once they start it: "I\'ll draft the homepage text and report back."' },
          facts: { type: 'array', items: { type: 'object', properties: { text: { type: 'string' }, label: { type: 'string', description: 'Where it came from: "Gmail, 9 Dec", "Calendar", "Leap\'s mail".' }, kind: { type: 'string', enum: ['said', 'mail', 'calendar', 'drive', 'web', 'inferred'] } }, required: ['text', 'label', 'kind'], additionalProperties: false } },
          instructions: { type: 'string' },
          doc_id: { type: 'string' },
          fast: { type: 'boolean', description: 'As for start_task: true only for finding, reading, comparing or drafting.' },
        },
        required: ['title', 'why', 'steps', 'once_started', 'instructions'],
        additionalProperties: false,
      },
      async run(i) {
        const title = String(i.title ?? '').trim().slice(0, 120)
        const facts = (Array.isArray(i.facts) ? i.facts : []) as Array<{ text: string; label: string; kind: string }>
        const steps = (Array.isArray(i.steps) ? i.steps : []).map(String).filter((x) => x.trim()).slice(0, 8)
        const words = [title, String(i.why ?? ''), String(i.once_started ?? ''), ...steps, ...facts.flatMap((f) => [f.text, f.label])]
        const id = words.map((w) => identifying(w)).find(Boolean)
        if (id) return `Not suggested: it holds ${id}. Leave it out.`
        if (facts.some((f) => ['mail', 'calendar', 'drive'].includes(f.kind) && healthDetail(f.text)) || (state.speaksFirst && words.some((w) => healthDetail(w)))) return 'Not suggested: it holds a health detail they did not tell you themselves. Leave it out.'
        if (state.speaksFirst) {
          const lock = notForLockScreen(title)
          if (lock) return `Not suggested: you started this yourself, so its title may show on their locked screen, and it names ${lock.why}${lock.word ? ` ("${lock.word}")` : ''}. Give it a plain title ("Check a notice that came by mail").`
        }
        const docId = str(i.doc_id)
        if (docId) {
          const d = await pages.byId(docId)
          if (!d || d.userId !== user.id) return `There is no doc ${docId} of theirs.`
        }
        const t = await tasks.suggest(user.id, {
          title,
          why: String(i.why).trim(),
          instructions: String(i.instructions),
          steps: steps.map((text) => ({ text })),
          offer: String(i.once_started).trim(),
          ...(docId ? { docPageId: docId } : {}),
          fromAccount: facts.some((f) => ['mail', 'calendar', 'drive'].includes(f.kind)),
          channel: state.channel ?? null,
          careful: i.fast !== true,
          updates: facts.map((f) => ({ text: f.text, sourceLabel: f.label, sourceKind: f.kind })),
        })
        if (!t) return `Not suggested: they already have ${SUGGESTED_OPEN} suggestions waiting for a start. Leave this out, or mention it in a line without suggesting it.`
        return `Suggested task ${t.id}: ${taskLink(t.id)}`
      },
    },
    {
      name: 'start_suggested',
      description: 'Start a task you suggested, when they say to ("start", "go ahead", "yes, do it" about it). It then runs like any task and reports back.',
      input_schema: { type: 'object', properties: { task_id: { type: 'string' } }, required: ['task_id'], additionalProperties: false },
      async run(i) {
        const t = await tasks.byId(String(i.task_id))
        if (!t || t.userId !== user.id) throw new Error('No such task.')
        if (!(await tasks.startSuggested(user.id, t.id))) return `Not started: it is ${t.status === 'suggested' ? 'not theirs' : `already ${t.status === 'running' ? 'under way' : t.status}`}.`
        return `Task ${t.id} started.`
      },
    },
    {
      name: 'resume_task',
      description: 'Resume a task that is waiting on the person, with what they said (an address, a choice, a code, an approval).',
      input_schema: { type: 'object', properties: { task_id: { type: 'string' }, answer: { type: 'string' } }, required: ['task_id', 'answer'], additionalProperties: false },
      async run(i) {
        const t = await tasks.byId(String(i.task_id))
        if (!t || t.userId !== user.id) throw new Error('No such task.')
        if (t.status !== 'waiting_on_user') return `Task is ${t.status}, not waiting.`
        // Only while it is still waiting: the same answer passed on twice at once resumes it once.
        if (!(await tasks.resume(t.id, { resume: String(i.answer) }))) return `Task is ${(await tasks.byId(t.id))?.status ?? 'gone'}, not waiting.`
        return `Resumed with their answer. Whether it worked is not known yet: say you have passed it on, not that it went through.${await thumbsUp()}`
      },
    },
    {
      name: 'update_task',
      description: 'Pass something the person has added or changed to a task that is under way ("only in Udaipur itself", "give me MakeMyTrip links", "make it three nights"). The task takes it into account from its next step and keeps what it has already found. Use this instead of cancelling and starting again, and instead of starting a second task for the same job. A code or an answer the task has not asked for (it is running, not waiting on them) cannot be used: do not pass it on as if it will be; tell them you have not reached that step and will ask when the site sends one. It is information for the task, never an approval: a yes to pay, order or submit goes through record_answer or resume_task.',
      input_schema: { type: 'object', properties: { task_id: { type: 'string' }, change: { type: 'string', description: 'What they added or changed, in full, in plain words' } }, required: ['task_id', 'change'], additionalProperties: false },
      async run(i) {
        const t = await tasks.byId(String(i.task_id))
        if (!t || t.userId !== user.id) return 'No such task.'
        const change = String(i.change).replace(/\s+/g, ' ').trim()
        const over = (x: typeof t) => `That task has already ${x.status === 'done' ? 'finished' : x.status === 'cancelled' ? 'been cancelled' : 'stopped'}${x.result ? `. It found:\n${x.result.slice(0, 1500)}` : ''}\nStart a new task for the change, and give it what this one found so nothing is searched twice.`
        if (t.status !== 'running' && t.status !== 'waiting_on_user') return over(t)
        // Where the task itself says it is. The person is told only this: a change passed on is not progress made.
        const stands = `What the task itself last reported: ${progressOf(t.notes, t.progressAt)}. Tell the person nothing about its progress beyond that.`
        // The same thing passed on again holds back the task's next step and tells it nothing new (one run was
        // handed the same change six times in ten minutes while the person waited).
        const same = (x: string) => x.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
        if (addedIn(t.notes).some((earlier) => same(earlier) === same(change))) return `Already passed on, word for word: nothing was sent again. ${stands}`
        await tasks.note(t.id, `${ADDED} ${change}`, false)
        await tasks.update(t.id, { instructions: `${t.instructions ?? t.title}\nAdded later by the person: ${change}` })
        if (t.status === 'waiting_on_user') return `Noted for when it resumes. The task is waiting for: ${t.waitingFor}. If what they said answers that, resume_task with it.`
        // It may have finished in the moment this was written: then the change reached nobody.
        const now = await tasks.byId(t.id)
        if (now && now.status !== 'running') return over(now)
        const earlier = addedIn(t.notes)
        return `Passed on to the running task; it reads this before its next step.${earlier.length ? ` It already had ${earlier.length} earlier addition${earlier.length === 1 ? '' : 's'} from them; pass on only what is new, once.` : ''} ${stands}${await thumbsUp(undefined, '✅')}`
      },
    },
    {
      name: 'cancel_task',
      description: 'Cancel a task the person no longer wants, or put away a task you suggested that they do not want ("drop that suggestion").',
      input_schema: { type: 'object', properties: { task_id: { type: 'string' } }, required: ['task_id'], additionalProperties: false },
      async run(i) {
        const id = String(i.task_id)
        if (await tasks.cancel(user.id, id)) return 'Cancelled (a running step finishes, then it stops).'
        // A suggestion is put away as Hide does: off their list, and a link to it sent in a message stops opening it.
        if (await tasks.settle(user.id, id, 'dismissed')) {
          await (await import('../pages/views.ts')).revokeTaskViews(id)
          return 'Put away: it is off their task list and will not run.'
        }
        const t = await tasks.byId(id)
        return !t || t.userId !== user.id ? `There is no task ${id} of theirs.` : `Nothing to cancel: it is already ${t.status === 'dismissed' ? 'put away' : t.status}.`
      },
    },
    {
      name: 'list_tasks',
      description: 'The person\'s tasks: running, waiting on them, and recently finished.',
      input_schema: { type: 'object', properties: {}, additionalProperties: false },
      async run() {
        const all = await tasks.recent(user.id, 15)
        return all.length ? all.map((t) => `${t.id}: "${t.title}" — ${t.status}${t.waitingFor ? ` (waiting for ${t.waitingFor})` : ''}${t.result ? `: ${t.result.slice(0, 200)}` : ['running', 'waiting_on_user'].includes(t.status) ? `; ${progressOf(t.notes, t.progressAt)}` : ''}`).join('\n') : 'No tasks.'
      },
    },
    {
      name: 'remember',
      description: 'Save something worth knowing next time. kind: person (someone in their life), preference, rule (a standing instruction / house rule), goal, fact, procedure (how they like something done), timeline (a dated event). One fact per call. Save what they said or what happened in this conversation, or what you concluded from it (basis inferred), written as a fact about them ("prefers aisle seats"), not as an order to yourself. A one-off request is not a preference. If it replaces something you already remember, use update_memory on that note so the two never contradict.',
      input_schema: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['person', 'preference', 'rule', 'goal', 'fact', 'procedure', 'timeline'] },
          subject: { type: 'string', description: 'Who or what it is about, e.g. "Priya (wife)" or "groceries".' },
          text: { type: 'string' },
          basis: { type: 'string', enum: ['said', 'inferred'], description: 'said when they told you, inferred when you concluded it from what they said or did.' },
        },
        required: ['kind', 'text', 'basis'],
        additionalProperties: false,
      },
      async run(i) {
        const refused = notKept(`${str(i.subject) ?? ''} ${String(i.text)}`)
        if (refused) return refused
        const { id, added } = await memory.keep(user.id, String(i.kind), String(i.text), str(i.subject), i.basis === 'inferred' ? 'inferred' : 'said')
        if (!added) return `Already remembered (id ${id}).`
        // What they want done and where their time goes are what the profile leads with.
        if (i.kind === 'goal' || isTimeNote({ kind: String(i.kind), subject: str(i.subject) })) await markProfileDue(user.id)
        // Memory stays useful when it stays small: past a point, tidy before adding more.
        const n = await memory.count(user.id, String(i.kind))
        return n > MEMORY_TIDY_AT
          ? `Remembered (id ${id}). You now hold ${n} ${i.kind} notes, which is a lot: recall them and merge the ones that overlap or are out of date (update_memory) before saving more.`
          : `Remembered (id ${id}).`
      },
    },
    {
      name: 'update_memory',
      description: 'Correct a memory (one correction sticks) or remove it (forget=true). basis said when they corrected or confirmed it themselves; leave it out to keep how it was known.',
      input_schema: { type: 'object', properties: { id: { type: 'string' }, text: { type: 'string' }, forget: { type: 'boolean' }, basis: { type: 'string', enum: ['said', 'inferred'] } }, required: ['id'], additionalProperties: false },
      async run(i) {
        // Nothing made from it may go on saying it: the profile, and rewrites still out (memory/forget.ts).
        if (i.forget) return (await forgetNote(user.id, String(i.id))) ? 'Done.' : `No note ${i.id}: recall finds the one you mean.`
        const refused = notKept(String(i.text ?? ''))
        if (refused) return refused
        await memory.update(user.id, String(i.id), String(i.text ?? ''), basisOf(i.basis))
        return 'Done.'
      },
    },
    recallTool(user.id),
    {
      name: 'what_i_know',
      description: 'Everything you hold about the person, in groups: what they told you, what came from each connected account (with counts), what you inferred or have not confirmed, what you do not hold, what trusted people\'s Impulses can get, and where they manage it. Call it whenever they ask what you know about them. full: true when they ask for every detail.',
      input_schema: { type: 'object', properties: { full: { type: 'boolean' } }, additionalProperties: false },
      run: (i) => inventory(user, { full: i.full === true }),
    },
    // A yes in advance to buy something later, recorded the way a purchase's yes is (ahead.ts).
    aheadTool(user, { origin: state.origin, channel: state.channel ?? null, ...(state.userScheduled ? { userScheduled: true } : {}), sent: () => { state.sent++ } }),
    {
      name: 'schedule',
      description: 'Schedule something. kind: reminder (tell them something), cron (a recurring job), watch (check something repeatedly, e.g. a price or a table, and tell them when it changes), follow_up (chase someone until they answer), brief (morning brief / evening recap). Give either `at` (local time "YYYY-MM-DD HH:MM", one-off) or `cron` (5-field, in their time zone, e.g. "15 19 * * 1-5"). instructions say what to do each time.',
      input_schema: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['reminder', 'cron', 'watch', 'follow_up', 'brief'] },
          title: { type: 'string' },
          instructions: { type: 'string' },
          at: { type: 'string' },
          cron: { type: 'string' },
        },
        required: ['kind', 'title', 'instructions'],
        additionalProperties: false,
      },
      async run(i) {
        const cron = str(i.cron)
        const problem = cron ? cronProblem(cron) : undefined
        if (problem) throw new Error(problem)
        const next = cron ? nextRun(cron, user.timeZone) : i.at ? localToDate(String(i.at), user.timeZone) : undefined
        if (!next) throw new Error('Give a valid `at` or `cron`.')
        const id = await schedules.add({ userId: user.id, kind: String(i.kind), title: String(i.title), cron: cron ?? null, nextRunAt: next, instructions: String(i.instructions) })
        // A yes ahead of time named here belongs to this watch or schedule, and to the tasks it starts.
        await bindAhead(user.id, String(i.instructions), { schedule: id })
        return `Scheduled (id ${id}); next ${next.toLocaleString('en-GB', { timeZone: user.timeZone })} their time.`
      },
    },
    {
      name: 'cancel_schedule',
      description: 'Stop a schedule (a reminder, recurring job, watch, follow-up or brief).',
      input_schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
      async run(i) {
        return (await schedules.cancel(user.id, String(i.id))) ? 'Stopped.' : `No running schedule ${i.id}: list_schedules shows the ones there are.`
      },
    },
    {
      name: 'list_schedules',
      description: 'Every schedule they have (reminders, routines, watches, follow-ups, briefs, places, offers you planned), with what each does, when it next goes off and how often. Use it to answer "what reminders do I have?" or before changing one: the context shows only the soonest few.',
      input_schema: { type: 'object', properties: {}, additionalProperties: false },
      async run() {
        const all = await schedules.all(user.id)
        if (!all.length) return 'Nothing scheduled.'
        return all.map((s) => {
          const v = scheduleView(s, user.timeZone)
          const what = (s.payload as { instructions?: string } | null)?.instructions
          return `- ${s.id}: ${v.label} "${v.title}". ${v.detail}${what && what !== s.title ? ` Does: ${what.slice(0, 300)}` : ''}`
        }).join('\n')
      },
    },
    {
      name: 'make_page',
      description: `Make a web page (a plan, an itinerary, a comparison, a guide, a dashboard, a list) and get its link. ${PAGE_GUIDE} image is the id of one picture for the top of the page and the link's card: one you made with make_image (1536x1024) or one they sent. public: true when nothing on the page is personal (a meal plan, a guide, things anyone can look up), so the link opens with one tap and shows its card; leave it private (they sign in to open it) when it holds their bookings, addresses, money or accounts. A page whose picture is one of their own photos is made private and they are asked whether it may be public; it becomes public only with their yes (edit_page with approval_id).`,
      input_schema: { type: 'object', properties: { title: { type: 'string' }, html: { type: 'string' }, summary: { type: 'string' }, image: { type: 'string' }, public: { type: 'boolean' } }, required: ['title', 'html'], additionalProperties: false },
      async run(i) {
        // What a page shows on its card is kept like any text a model wrote: never a number that identifies or pays.
        const id = identifying(`${i.title ?? ''} ${i.summary ?? ''}`)
        if (id) return `Not made: its title or summary holds ${id}. Leave it out.`
        // A page made when Impulse speaks first is private, and its title may show on a locked screen.
        const unasked = !!state.speaksFirst
        const lock = unasked ? notForLockScreen(String(i.title ?? '')) : undefined
        if (lock) return `Not made: you started this yourself, so its title may show on their locked screen, and it names ${lock.why}${lock.word ? ` ("${lock.word}")` : ''}. Give it a plain title.`
        // A photo of theirs goes on a page anyone can open only with their yes to that page and that photo.
        const photo = !!i.public && !unasked && !!str(i.image) && (await isOwnPhoto(str(i.image)!))
        const p = await pages.create(user.id, String(i.title), String(i.html), { isPublic: !!i.public && !photo && !unasked, ...(unasked ? { madeUnasked: true } : {}), ...(str(i.summary) ? { summary: str(i.summary)! } : {}), ...(str(i.image) ? { image: str(i.image)! } : {}), ...(firstName(user) ? { madeFor: firstName(user)! } : {}) })
        return photo ? `Page ${p.id}: ${p.url}\n${await askPublic(p.id, String(i.title), p.imageKey!)}` : `Page ${p.id}: ${p.url}`
      },
    },
    {
      name: 'edit_page',
      description: 'Change a page in place (same link): new html, title, summary, picture (image), or public/private. locked: true when they want what is entered on it kept as it is (others can still see it, only they can change it); false opens it again. A hotel guide takes no html or picture here: a task changes it with make_guide. A page with one of their own photos becomes public only with approval_id, their yes to exactly that page and photo (given alone, it makes that page public); without one it stays private and they are asked.',
      input_schema: { type: 'object', properties: { id: { type: 'string' }, title: { type: 'string' }, html: { type: 'string' }, summary: { type: 'string' }, image: { type: 'string' }, public: { type: 'boolean' }, locked: { type: 'boolean' }, approval_id: { type: 'string', description: 'Their yes to making this page public with their photo on it.' } }, additionalProperties: false },
      async run(i) {
        // Their yes names the page, so a later wake needs only its id.
        const asked = !i.id && str(i.approval_id) ? await yesFor(user.id, str(i.approval_id)!, PUBLIC_PHOTO, 'making this page public') : undefined
        const pageId = str(i.id) ?? (asked && !('refused' in asked) ? String(asked.meta.pageId ?? '') : undefined)
        if (!pageId) throw new Error(asked && 'refused' in asked ? `Not changed: ${asked.refused}.` : 'Give the page id.')
        const page = await pages.byId(pageId)
        if (!page || page.userId !== user.id) throw new Error(`no page ${pageId}`)
        const isPublic = i.public !== undefined ? !!i.public : str(i.approval_id) ? true : page.isPublic
        // Only becoming public, or a new picture on a public page, is asked about: a page already public with the
        // photo it has (they said yes, or it was so before this rule) stays as it is when its words change.
        const newImage = str(i.image)
        const goingPublic = isPublic && (!page.isPublic || !!newImage)
        const photo = goingPublic && (newImage ? await isOwnPhoto(newImage) : ownPhotoOn(page.imageKey))
        // Their yes covers this page with this photo: a new picture needs a new yes.
        const yes = photo && str(i.approval_id) ? await publicYes(page.id, str(i.image) ? undefined : page.imageKey, str(i.approval_id)!) : undefined
        const held = photo && yes !== true
        const r = await pages.update(user.id, page.id, { ...(i.title ? { title: String(i.title) } : {}), ...(i.html ? { html: String(i.html) } : {}), ...(i.summary !== undefined ? { summary: String(i.summary) } : {}), ...(str(i.image) ? { image: str(i.image)! } : {}), ...(i.public !== undefined || held || str(i.approval_id) ? { isPublic: isPublic && !held } : {}), ...(typeof i.locked === 'boolean' ? { dataLocked: i.locked } : {}) })
        if (!held) return `Updated: ${r.url}`
        if (typeof yes === 'string') return `Updated, but kept private: ${yes}. ${r.url}`
        return `Updated: ${r.url}\n${await askPublic(page.id, r.title, r.imageKey!)}`
      },
    },
    {
      name: 'page_pdf',
      description: 'Make a PDF file of a page you made, for when they want a PDF, a file, or something to print or forward. Returns a file id: send it with send_image, which delivers it as a document.',
      input_schema: { type: 'object', properties: { id: { type: 'string', description: 'The page id.' } }, required: ['id'], additionalProperties: false },
      async run(i) {
        const page = await pages.byId(String(i.id))
        if (!page || page.userId !== user.id) throw new Error(`no page ${i.id}`)
        const f = await pagePdf(user, page)
        return `File id: ${f.id} (${f.name}). Send it with send_image.`
      },
    },
    {
      name: 'request_secure_link',
      description: 'Get a secure one-time link for the person to save something you must never see in chat: a login (site name and username/password, optional authenticator), a card, personal info (address, ID) or insurance (health insurer, member ID, group number). for names whose details they are (Mum) when not their own. Send them the link with a short note.',
      input_schema: { type: 'object', properties: { purpose: { type: 'string', enum: ['login', 'card', 'personal', 'insurance'] }, site: { type: 'string' }, for: { type: 'string', description: 'Whose details, when not their own (Mum, Priya).' }, task_id: { type: 'string' } }, required: ['purpose'], additionalProperties: false },
      async run(i) {
        const l = await createLink(user.id, i.purpose as 'login' | 'card' | 'personal' | 'insurance', { ...(i.site ? { site: i.site } : {}), ...(str(i.for) ? { for: str(i.for)!.slice(0, 40) } : {}) }, { channel: state.channel ?? null, taskId: str(i.task_id) ?? null })
        return `Link (works once, 24 hours): ${l.url}`
      },
    },
    {
      name: 'list_pages',
      description: 'Pages you made for the person, newest first.',
      input_schema: { type: 'object', properties: {}, additionalProperties: false },
      async run() {
        const ps = await pages.list(user.id)
        // Which of them people have filled in, for read_page_data.
        const filled = new Set(ps.length ? (await q<{ page_id: string }>(`SELECT page_id FROM page_data WHERE page_id = ANY($1)`, [ps.map((p) => p.id)])).map((r) => r.page_id) : [])
        return ps.length ? ps.map((p) => `${p.id}: ${p.title} (${p.isPublic ? 'public' : 'private'}${filled.has(p.id) ? ', filled in' : ''}${p.dataLocked ? ', locked' : ''})`).join('\n') : 'None.'
      },
    },
    pageDataTool(user.id),
    ...docTools(user.id, { unasked: () => !!state.speaksFirst, ...(firstName(user) ? { madeFor: firstName(user)! } : {}) }),
    choiceTool(user, state),
    {
      name: 'send_voice_note',
      description: 'Reply with a voice note, only when the person asks to hear your reply spoken. A voice note from them is answered in text, like any chat. Write the words as you would say them. It can be as long as they ask for (a briefing, a story, a podcast of many minutes): a long one is read in parts and joined. style sets language, accent and tone for this note, e.g. "Hindi", "Indian English accent, warm"; leave it out to use the accent they chose or the one where they live.',
      input_schema: { type: 'object', properties: { text: { type: 'string' }, style: { type: 'string' }, reply_to: { type: 'string' } }, required: ['text'], additionalProperties: false },
      async run(i) {
        // A voice note goes as its words where the channel takes none, so it is held like a text.
        const held = holdIfPrivate(state, String(i.text), user.id)
        if (held) return held
        // Unless a style is given, a voice note is read in the voice and accent they chose, else the way people around them speak.
        const r = await sendVoiceNote(user, String(i.text), { style: str(i.style), channel: state.channel, ...(state.topic ? { topic: state.topic } : {}), origin: state.origin, userScheduled: state.userScheduled, urgent: state.urgent, asked: state.asked })
        if (r.sent) state.sent++
        if (r.declined) return `Not sent: ${r.declined}. Send it as text, or a shorter note.`
        if (r.parts && !r.made) return 'Not sent: the voice could not be made just now (each try failed). Send the words as text instead.'
        if (!r.sent) return sentText(r)
        if (r.stopped) return `Sent ${r.notes} of ${r.total} voice notes; the rest could not go (${r.stopped}). Do not send the note again. Tell them it stopped part way, and offer the rest as text.`
        const many = r.notes > 1 ? ` as ${r.notes} voice notes in a row (each as long as the channel shows as a voice note)` : ''
        const part = r.failed ? ` Only the first ${r.made} of ${r.parts} parts could be made, so the note stops there; they were told in a short text that the rest did not come through. If the rest matters, offer it as text.` : ''
        return `${sentText(r)}${many}${part}`
      },
    },
    {
      name: 'set_voice',
      description: `Choose the voice Impulse speaks to the person in, on calls with them and in voice notes, when they ask for one ("use a deeper voice", "a female British voice", "go back to your usual voice"). It is used for every call with them and every voice note to them (calls to businesses keep the usual voice). voice is one of: ${voices().map((v) => `${v.id} (${v.gender === 'male' ? "a man's" : "a woman's"}, ${v.sound})`).join(', ')}; "default" goes back to the usual one. accent sets how English is spoken in their notes: ${ACCENT_NAMES.join(', ')}; "default" goes back to the accent where they live. Leave out what they did not ask to change. They can also pick a voice, with a sample of each, in Settings.`,
      input_schema: { type: 'object', properties: { voice: { type: 'string' }, accent: { type: 'string' } }, additionalProperties: false },
      async run(i) {
        if (i.voice === undefined && i.accent === undefined) return 'Nothing to change: give a voice, an accent, or both.'
        const r = await chooseVoice(user.id, { voice: i.voice, accent: i.accent })
        if (!r.ok) return `Not changed. ${r.message} Tell them kindly, and offer the nearest that there is.`
        const { voice, accent } = r.choice
        // Who Impulse is to them follows the voice from this reply on, so the line confirming it is already worded that way.
        const g = personaFor({ proactive: { voice: { id: voice } } })
        const as = g ? ` From now on you are ${g === 'male' ? 'a man' : 'a woman'} to them, in chat, in voice notes and on calls: speak of yourself as ${g === 'male' ? 'a man' : 'a woman'} wherever a language marks it, starting with this reply.` : ''
        return `Saved. Their voice notes are now read in ${voice ?? 'the default voice'}${accent ? ` with ${/^[AEIOU]/.test(accent) ? 'an' : 'a'} ${accent} accent` : ', in the accent where they live'}.${as} Confirm it to them in a line.`
      },
    },
    {
      name: 'get_invite_link',
      description: 'The person\'s invite link, to share Impulse with friends. Whenever they ask for it, give it. Anyone can sign up without one; a link also gets a friend in at once if there is ever a waitlist. It has no limit: they can share it with as many people as they like. Also says how many have joined with it.',
      input_schema: { type: 'object', properties: {}, additionalProperties: false },
      async run() {
        const inv = await inviteFor(user.id)
        // Given once, it is never offered again unasked (agent/context.ts).
        await events.note(user.id, INVITE_OFFERED, {})
        return `${inv.link} (it has no limit; ${inv.used} ${inv.used === 1 ? 'person has' : 'people have'} joined with it)`
      },
    },
    {
      name: 'join_early_access',
      description: 'Put the person on the early-access list for a new feature they ask about (e.g. "concierge calls", "selections", "mac app").',
      input_schema: { type: 'object', properties: { feature: { type: 'string' } }, required: ['feature'], additionalProperties: false },
      async run(i) {
        const feature = String(i.feature).toLowerCase().trim()
        await orm().insert(featureAccess).values({ userId: user.id, feature }).onConflictDoNothing()
        return `On the early-access list for ${feature}.`
      },
    },
    {
      name: 'set_language',
      description: 'Remember the language the person writes in (BCP 47, e.g. "hi", "es", "pt-BR"), so replies and voice notes use it.',
      input_schema: { type: 'object', properties: { language: { type: 'string' } }, required: ['language'], additionalProperties: false },
      async run(i) {
        await users.update(user.id, { language: String(i.language) })
        return 'Saved.'
      },
    },
    {
      name: 'set_channel_choice',
      description: 'When the person says which app you should message them on when you write first ("always use WhatsApp", "text me on iMessage", "use the Impulse app" = app), remember it. Replies still go where they write. Pass "" to go back to the app they use most.',
      input_schema: { type: 'object', properties: { channel: { type: 'string', enum: ['whatsapp', 'imessage', 'sms', 'telegram', 'app', ''] } }, required: ['channel'], additionalProperties: false },
      async run(i) {
        const ch = String(i.channel)
        if (ch && !(await identities.forUser(user.id)).some((x) => x.channel === ch)) return ch === 'app' ? 'They have not opened Chat in the Impulse app yet. Tell them to add Impulse to their home screen from Settings and open it; Chat is there.' : `They have no ${ch} connected to Impulse yet, so you can't use it. Tell them how to add it in Settings${ch === 'whatsapp' ? ', under Account' : ''}.`
        await users.update(user.id, { channelChoice: ch || null })
        return ch ? `Saved. What you start goes to ${ch}${ch === 'whatsapp' ? ' while WhatsApp allows it (24 hours after their last message there), otherwise their next app' : ''}.` : 'Saved. Back to the app they use most.'
      },
    },
    {
      name: 'set_pace',
      description: 'Set how much the person hears from you unasked, when they say so: pace "less" (work they asked for and things with a clock on them; no check-ins), "more" (the defaults plus now and then a useful idea), "urgent" (only what cannot wait) or "normal" (the defaults). turn_off and turn_on switch one kind: "nightly" (the note the night before something is on), "thursday" (the weekend check-in), "mail" (mail that needs them), "follow_ups" (a word after something you helped with), "ideas", "prep_docs" (a doc you make them ahead of a meeting or a call), "morning" (the morning message with what is on their plate). Reminders they asked for, results of work, questions you are blocked on, things they asked you to watch and connection requests always come through. Takes effect at once.',
      input_schema: { type: 'object', properties: { pace: { type: 'string', enum: ['more', 'normal', 'less', 'urgent'] }, turn_off: { type: 'array', items: { type: 'string', enum: Object.keys(SWITCHES) } }, turn_on: { type: 'array', items: { type: 'string', enum: Object.keys(SWITCHES) } } }, additionalProperties: false },
      async run(i) {
        const now = prefsOf(await users.byId(user.id))
        const off = new Set(now.off ?? [])
        for (const k of Array.isArray(i.turn_off) ? i.turn_off.map(String) : []) if (k in SWITCHES) off.add(k)
        for (const k of Array.isArray(i.turn_on) ? i.turn_on.map(String) : []) off.delete(k)
        const pace = (['more', 'normal', 'less', 'urgent'] as const).find((p) => p === i.pace) ?? now.pace ?? 'normal'
        const next = { ...(pace !== 'normal' ? { pace } : {}), ...(off.size ? { off: [...off] } : {}) }
        // Only the pace and what is turned off: the voice they chose sits in the same preferences and stays.
        await users.setPrefs(user.id, { pace: next.pace ?? null, off: next.off ?? null })
        return `Saved. ${paceLine(next)} Confirm it to them in a line.`
      },
    },
    {
      name: 'account_deletion',
      description: 'When the person asks to delete their account or their data: give them the link to confirm it in Settings (you never delete it yourself). Deleting imported data only removes what came from connected accounts.',
      input_schema: { type: 'object', properties: {}, additionalProperties: false },
      async run() {
        return `Send them the page for what they asked. To delete the account: ${appLink('/settings/account-management')} (Delete account, which asks them to type DELETE). To delete only imported data: ${appLink('/settings/account-management')} (External data, Delete).`
      },
    },
    {
      name: 'end_turn',
      description: 'Finish this turn. Call it after your messages, or alone when nothing is worth saying.',
      input_schema: { type: 'object', properties: {}, additionalProperties: false },
      async run() {
        // A message held earlier in this step has not been said again yet (discreet.ts stepEnds).
        if (state.heldNow) return NOT_ENDED
        state.ended = true
        return 'ok'
      },
    },
  ]
}

/** Records that a schedule fired, and computes its next run. */
/** Moves a schedule to its next run after `after` (the moment it fired); a one-off is switched off. */
export async function advanceSchedule(id: string, cron: string | null, timeZone: string, after = new Date()) {
  const next = cron ? nextRun(cron, timeZone, after) : undefined
  await schedules.advance(id, next)
}

