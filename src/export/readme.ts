// README.md, the first file to open: what each file of the export holds, in plain sentences, a link to each, and what
// is not in it and why. The time zone every time is written in is named here, once.
import { count, type Clock } from './md.ts'

export interface ReadmeFacts {
  now: Date
  c: Clock
  /** Every file in the export, by path, the README excepted. */
  files: string[]
  /** Files from the conversation left out because the export reached its size limit. */
  left: number
  /** Files from the conversation that are no longer kept, so could not be added. */
  gone: number
}

/** Each part of the export in the order it is listed: a heading, a sentence on what it holds, and its files. */
const SECTIONS: Array<{ title: string; about: string; match: (p: string) => boolean; list?: number; folder?: string; /** Left out when it has no file: something not everyone has. */ onlyIfAny?: boolean }> = [
  { title: 'Your conversation', about: 'Every message between you and Impulse on every app, oldest first, each with the app it came in on or went out on, with your calls and what was said on them, the calls people you trust made to your Impulse, and the messages you starred or removed from your chat. Then what you wrote in group chats and what Impulse said there, and what your Impulse and each trusted person’s Impulse wrote to each other.', match: (p) => p === 'to-read/conversation.md' },
  { title: 'Files from your conversation', about: 'The photos, documents and voice notes you sent or received, and the files trusted people’s Impulses sent, in a folder for each month, with the words of each voice note beside it.', match: (p) => p.startsWith('files/from-your-conversation/'), list: 50, folder: 'files/from-your-conversation/' },
  { title: 'Files saved for you', about: 'The pictures and files Impulse made for you, and the files it saved for you from your mail or from a trusted person, that were not sent in a message, in a folder for each month.', match: (p) => p.startsWith('files/saved-for-you/'), list: 50, folder: 'files/saved-for-you/' },
  { title: 'About you', about: 'The short profile Impulse keeps of you, and what your trusted people can ask for.', match: (p) => p === 'to-read/about-you.md' },
  { title: 'Your timeline', about: 'What Impulse wrote down about each day you used it, one file for each month.', match: (p) => p.startsWith('to-read/timeline/') },
  { title: 'What Impulse remembers', about: 'Every note Impulse keeps about you, the people in your life and how you like things done, newest first. Each says how Impulse knows it and when it last changed.', match: (p) => p === 'lists/what-impulse-remembers.csv' },
  { title: 'Your account', about: 'Your profile and settings, the ways you reach Impulse, your links, the items in your vault by name only and the accounts you connected, then every sign-in and every choice you made, about your data, your group chats and your chats in the app.', match: (p) => ['to-read/account.md', 'lists/sign-ins.csv', 'lists/your-choices.csv'].includes(p) },
  { title: 'What Impulse did for you, and your reminders', about: 'Everything you asked Impulse to do, with how it went and how it ended, every reminder, routine and check-in, running or stopped, and everything Impulse asked you, with your answer.', match: (p) => ['lists/things-impulse-did-for-you.csv', 'lists/reminders-and-routines.csv', 'lists/your-decisions.csv'].includes(p) },
  { title: 'Orders and bookings', about: 'What Impulse placed for you, and what it read in your order emails.', match: (p) => p === 'lists/purchases-and-bookings.csv' },
  { title: 'Trusted people', about: 'The people whose Impulse yours is connected with, by name and number, and the people you asked who have not joined yet, with what each side may share.', match: (p) => p === 'lists/trusted-people.csv' },
  { title: 'Contacts from your phone', about: 'The names and numbers you connected from your phone in the Impulse app, which Impulse uses to show who you know on Impulse and to look someone up when you ask. Disconnecting them in the app deletes them.', match: (p) => p === 'lists/contacts-from-your-phone.csv', onlyIfAny: true },
  { title: 'Activity', about: 'Each time Impulse used your browser for a task, and how much you used Impulse each month.', match: (p) => p === 'lists/browser-use.csv' || p === 'lists/monthly-summary.csv' },
  { title: 'Your pages', about: 'Every page Impulse made for you, in a folder named after its title with its pictures. Open index.html in a browser. What people entered on a page is beside it, and lists/your-pages.csv names them all.', match: (p) => p === 'lists/your-pages.csv' || p.startsWith('files/your-pages/'), list: 1, folder: 'files/your-pages/' },
  { title: 'Your mail and calendar', about: 'An index of the copies of your mail and calendar Impulse keeps, with when each was, who sent each email and how Gmail marked it, and where each event is and whether it is confirmed. The emails Impulse was waiting for are in it too, with the few words it kept of each.', match: (p) => p === 'lists/mail-and-calendar-index.csv' },
]

const link = (p: string) => `- [\`${p}\`](<${p.replace(/</g, '%3C').replace(/>/g, '%3E')}>)`

export function readmeMd(f: ReadmeFacts): string {
  const out = [
    '# Your Impulse data',
    '',
    `Prepared ${f.c.long(f.now)}. Every time in these files is in your own time zone, ${f.c.zone}. The lists write a time as the date and then the time on a 24-hour clock.`,
    '',
    'The folder to-read holds what reads as text, and each file there opens in any text editor. The folder lists holds everything that comes as a list, and each list opens in Excel, Numbers, Google Sheets or any spreadsheet app. The folder files holds the photos, documents and voice notes from your conversation, the files Impulse saved for you, and the pages Impulse made for you.',
    '',
  ]
  for (const s of SECTIONS) {
    // An index file first: it is what to open.
    const files = f.files.filter(s.match).sort((a, b) => Number(b === 'lists/your-pages.csv') - Number(a === 'lists/your-pages.csv') || a.localeCompare(b))
    if (s.onlyIfAny && !files.length) continue
    out.push(`## ${s.title}`, '', s.about, '')
    if (s.title === 'Your timeline' && !files.length) out.push('Your timeline starts once Impulse has written down a day with you.', '')
    if (s.title === 'Files from your conversation' && !files.length && !f.left && !f.gone) out.push('There are no files in your conversation yet.', '')
    const shown = s.list ? files.slice(0, s.list) : files
    for (const p of shown) out.push(link(p))
    if (shown.length < files.length) out.push(`- and ${count(files.length - shown.length, 'more file', 'more files')} in \`${s.folder}\``)
    if (s.title === 'Files saved for you' && !files.length) out.push('There are no saved files yet.', '')
    if (s.title === 'Files from your conversation') {
      if (f.left) out.push('', `${f.left} older ${f.left === 1 ? 'file was' : 'files were'} left out, because the export reached its size limit of 2 GB. Where one was in your conversation, the conversation still shows it.`)
      if (f.gone) out.push('', `${f.gone} ${f.gone === 1 ? 'file is' : 'files are'} no longer kept, so could not be added.`)
    }
    out.push('')
  }
  out.push(
    '## Not included',
    '',
    '- What is inside each item of your vault, such as passwords, full card numbers, usernames and the sites a login is for. Your account names each item you saved, and you can see what is in it in your vault.',
    '- Screenshots Impulse took while it worked on something for you and never sent you. The ones it sent you are in your conversation.',
    "- The notes Impulse keeps for each group chat, because they hold other members' details.",
    '- Impulse’s own notes on how websites work, such as where to sign in on a site. They are about the sites, not about you.',
    '- How Impulse organizes and indexes what it knows about you. What it knows is included as text and lists.',
    "- Other people's messages and contact details in group chats, beyond what you wrote.",
    '- Recordings of your calls. What was said on them is included.',
    "- Impulse's own logs of how it ran, such as its calls to AI models and its system logs.",
    '- Codes a bank sent you to approve a payment. Where one was in a message, it is hidden.',
  )
  return out.join('\n') + '\n'
}
