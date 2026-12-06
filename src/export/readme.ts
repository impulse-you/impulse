// README.md, the first file of the export: what each part is, with a link to each file, and what is not in it
// and why, as Instinct's has.
import type { Clock } from './md.ts'

export interface ReadmeFacts {
  now: Date
  c: Clock
  /** Every file in the export, by path, the README excepted. */
  files: string[]
  /** Files from the conversations left out because the export reached its size limit. */
  left: number
  /** Files from the conversations that are no longer kept, so could not be added. */
  gone: number
}

// Laid out as Instinct's README: a section for each part, a sentence on what it holds, and a link to each file
// ("- [`path`](<path>)"), in Instinct's order, then what is not included. Orders, which Impulse keeps and Instinct
// does not, come after Instinct's own sections.
const SECTIONS: Array<{ title: string; about: string; match: (p: string) => boolean; list?: number; folder?: string }> = [
  { title: 'Your account', about: 'Your profile, settings, linked channels, sign-ins, devices, consents and invites, and your vault by item name only.', match: (p) => p === 'account.md' },
  { title: 'Your conversations', about: 'Every message between you and Impulse on every channel, oldest first, in one transcript, with your calls and what you wrote in group chats.', match: (p) => p === 'conversation-history.md' },
  { title: 'Files from your conversations', about: 'The photos, documents and voice notes you sent or received, in a folder for each month, with voice note transcripts beside the audio.', match: (p) => p.startsWith('conversations/attachments/'), list: 50, folder: 'conversations/attachments/' },
  { title: 'What Impulse knows about you', about: 'The short profile Impulse keeps of you, and what your trusted people can ask for.', match: (p) => p === 'what-impulse-knows/about-you.md' },
  { title: 'What Impulse remembers', about: 'The notes Impulse keeps about you, newest first, each with the date it last changed.', match: (p) => p === 'what-impulse-knows/memory.md' },
  { title: "Impulse's timeline", about: 'The summaries Impulse wrote of your days, one file per month.', match: (p) => p.startsWith('what-impulse-knows/timeline/') },
  { title: 'Tasks and reminders', about: 'Your to-dos, progress notes, reminders and check-ins.', match: (p) => p === 'tasks.md' },
  { title: 'Connected accounts', about: 'The accounts you connected and an index of the mail and calendar copies Impulse keeps (dates, subjects and titles only).', match: (p) => p.startsWith('connections/') },
  { title: 'Your Files', about: 'Every page Impulse made for you, in a folder named after its title (open index.html in a browser), with what people entered on it beside it, plus a summary in files/index.md.', match: (p) => p.startsWith('files/'), list: 1, folder: 'files/' },
  { title: 'Impulse to Impulse', about: 'The people whose Impulse yours is connected with, by name, and what the two wrote to each other for you.', match: (p) => p === 'peers.md' },
  { title: 'Activity', about: "Impulse's sessions in your browser, and a summary of your use each month.", match: (p) => p === 'activity.md' },
  { title: 'Orders and bookings', about: 'What Impulse placed for you, and what it read in your order emails.', match: (p) => p === 'orders.md' },
]

const link = (p: string) => `- [\`${p}\`](<${p.replace(/</g, '%3C').replace(/>/g, '%3E')}>)`

export function readmeMd(f: ReadmeFacts): string {
  const out = ['# Your Impulse data', '', `Prepared ${f.c.long(f.now)}. Most files are Markdown (\`.md\`) and open in any text editor. The \`.csv\` files open in standard apps.`, '']
  for (const s of SECTIONS) {
    // An index file first: it is what to open.
    const files = f.files.filter(s.match).sort((a, b) => Number(b.endsWith('/index.md')) - Number(a.endsWith('/index.md')) || a.localeCompare(b))
    out.push(`## ${s.title}`, '', s.about, '')
    if (s.title === "Impulse's timeline" && !files.length) out.push('Your timeline starts once Impulse has written a summary of a day with you.', '')
    if (s.title === 'Files from your conversations' && !files.length && !f.left && !f.gone) out.push('There are no files in your conversations yet.', '')
    const shown = s.list ? files.slice(0, s.list) : files
    for (const p of shown) out.push(link(p))
    if (shown.length < files.length) out.push(`- and ${files.length - shown.length} more files in \`${s.folder}\``)
    if (s.title === 'Files from your conversations') {
      if (f.left) out.push('', `${f.left} older ${f.left === 1 ? 'file was' : 'files were'} left out, because the export reached its size limit of 2 GB. The conversation still shows where each one was.`)
      if (f.gone) out.push('', `${f.gone} ${f.gone === 1 ? 'file is' : 'files are'} no longer kept, so could not be added.`)
    }
    out.push('')
  }
  out.push(
    '## Not included',
    '',
    '- Secrets you saved in your vault, such as passwords and full card numbers. Your account file lists the items you saved, by name only.',
    '- How Impulse organizes and indexes what it knows about you. What it knows is included as text.',
    "- Other people's messages and contact details in group chats, beyond what you wrote.",
    '- Recordings of your calls. What was said on them is included.',
    "- Impulse's internal records of how it ran, such as model calls and system logs.",
    '- Codes a bank sent you to approve a payment. Where one was in a message, it is hidden.',
  )
  return out.join('\n') + '\n'
}
