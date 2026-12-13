// Reading the card a stored message carries (agent/cards.ts places them), for the screen. Kept apart from the
// agent's tools so the chat's routes can read a card without loading the agent.
import type { ChatCard } from '../../shared/chat.ts'
import { config } from '../config.ts'

/**
 * The card a stored message carries, read field by field, or nothing. What is kept came from the agent's tool, but
 * it is checked again here on its way to a screen: a kind nobody knows draws no card, and a file's link must be
 * one of Impulse's own.
 */
export function cardOf(meta: Record<string, unknown> | null | undefined): ChatCard | undefined {
  const c = meta?.card as Record<string, unknown> | undefined
  if (!c || typeof c !== 'object') return undefined
  if (c.kind === 'contacts' || c.kind === 'notifications') return { kind: c.kind }
  if (c.kind === 'connect' && typeof c.provider === 'string' && typeof c.name === 'string') return { kind: 'connect', provider: c.provider, name: c.name }
  if (c.kind === 'choice' && typeof c.question === 'string') return { kind: 'choice', question: c.question }
  if (c.kind === 'task' && typeof c.task === 'string') return { kind: 'task', task: c.task }
  if (c.kind === 'file' && typeof c.page === 'string' && typeof c.title === 'string' && typeof c.link === 'string' && ownLink(c.link)) return { kind: 'file', page: c.page, title: c.title, link: c.link }
  return undefined
}

/** A link to one of Impulse's own hosts: the app, or the host its pages are served on. */
function ownLink(link: string): boolean {
  try {
    const host = new URL(link).host
    return [config.publicUrl, process.env.FILES_URL].some((own) => !!own && new URL(own).host === host)
  } catch {
    return false
  }
}
