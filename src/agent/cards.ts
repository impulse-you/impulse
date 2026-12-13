// Cards in the chat of the Android app (issue #348), as Instinct's app has them: where a link would send someone
// off to do something, a card puts the thing itself in the conversation, with one button.
//
// A card is an ordinary message that also says what kind of card it is, and nothing about its state. The app
// draws the title, the line beneath and the button from what is true when it is looked at (are contacts
// connected, are notifications on, is the account connected), so a card never shows a state that has passed and
// no fact is kept twice. The message's own words stand for the card wherever one cannot be drawn: a notification,
// a search, the web chat, the export.
//
// The agent places one with show_card, which it is given only when the turn answers in the app and the person has
// the Android app. On any other channel it sends the link it has always sent.
import type { ChatCard } from '../../shared/chat.ts'
import { addMainTools } from './turn.ts'
import type { Tool } from './claude.ts'
import type { TurnState } from './tools.ts'
import { holdIfPrivate } from './discreet.ts'
import { sendToUser } from './outbox.ts'
import { catalog } from '../connect/catalog.ts'
import { pages } from '../pages/pages.ts'
import { pageLink } from '../web/hosts.ts'
import { tasks, type User } from '../db/repo.ts'
import { taskLink } from './taskview.ts'

const KINDS = ['contacts', 'notifications', 'connect', 'file', 'task'] as const

const NO = (why: string) => `No card was shown: ${why}`

function showCard(user: User, state: TurnState): Tool {
  return {
    name: 'show_card',
    description: 'Put a card in the chat of the Impulse app, where a link would otherwise send them off to do something: the thing itself, with one button. Say what it is for in a message first, then place the card right after. Kinds: contacts (find the people they know on Impulse, and connect their phone\'s contacts), notifications (turn notifications on for the app), connect (connect an account: give provider), file (a page you made for them: give page_id), task (a task you suggested, with Start and Hide: give task_id). The card shows its own state, so never describe that state in words.',
    input_schema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: [...KINDS] },
        provider: { type: 'string', description: 'For connect: the service, as its id (google, outlook, notion and so on).' },
        page_id: { type: 'string', description: 'For file: the id of the page.' },
        task_id: { type: 'string', description: 'For task: the id of the task.' },
      },
      required: ['kind'],
      additionalProperties: false,
    },
    async run(i) {
      let card: ChatCard
      let words: string
      if (i.kind === 'contacts') {
        card = { kind: 'contacts' }
        words = 'Find the people you know on Impulse. Open Trusted Network in the Impulse app to connect your contacts.'
      } else if (i.kind === 'notifications') {
        card = { kind: 'notifications' }
        words = 'Turn on notifications for the Impulse app, in its Settings, so I can reach you when it is closed.'
      } else if (i.kind === 'connect') {
        const p = catalog().find((x) => x.id === String(i.provider ?? ''))
        if (!p) return NO('there is no such service to connect. Use the id of one you can connect.')
        card = { kind: 'connect', provider: p.id, name: p.name }
        words = `Connect ${p.name} in the Impulse app, under Connectors in Settings.`
      } else if (i.kind === 'file') {
        const page = i.page_id ? await pages.byId(String(i.page_id)) : undefined
        if (!page || page.userId !== user.id) return NO('that is not one of their pages. list_pages shows the ones they have.')
        // A page's title is words Impulse wrote: on a wake it started itself, they must be fit for a locked screen.
        const held = holdIfPrivate(state, page.title, user.id)
        if (held) return held
        const link = pageLink(page)
        card = { kind: 'file', page: page.id, title: page.title, link }
        words = `${page.title}\n${link}`
      } else if (i.kind === 'task') {
        const t = i.task_id ? await tasks.byId(String(i.task_id)) : undefined
        if (!t || t.userId !== user.id) return NO('that is not one of their tasks.')
        const held = holdIfPrivate(state, t.title, user.id)
        if (held) return held
        card = { kind: 'task', task: t.id }
        words = `${t.title}\n${taskLink(t.id)}`
      } else {
        return NO(`there is no "${String(i.kind)}" card. The kinds are ${KINDS.join(', ')}.`)
      }
      const r = await sendToUser(user, { kind: 'text', text: words }, { origin: state.origin, channel: 'app', card, ...(state.topic ? { topic: state.topic } : {}), ...(state.userScheduled ? { userScheduled: true } : {}), ...(state.urgent ? { urgent: true } : {}) })
      if (!r.sent) return NO('it could not be sent just now.')
      state.sent++
      return 'The card is in the chat. It shows its own state, so say nothing more about that.'
    },
  }
}

// After the tools everyone has: only someone with the Android app, on a turn that answers there, is given it.
addMainTools((user, state) => (state.channel === 'app' && user.nativeAppAt ? [showCard(user, state)] : []), { perPerson: true })
