// Abuse limits. Anything an outsider can trigger that costs money or sends a message is counted here
// and refused past a ceiling.
//
// The limits are aimed at one actor, not at how big Impulse may get (the owner's decision, 2026-11-28: it
// is meant to take on a great many people a day, and only fraud should be stopped). So every limit here is
// per phone number, per person, per network or per block of numbers, or is a breaker that trips on a pattern
// only fraud makes. Ceilings on a total across everyone exist only as switches that are off unless set.
// Covered: sign-in texts, replies to strangers, wakes from incoming mail, group
// chat turns. Counters live in Postgres so they hold across restarts and several servers. The web
// API's per-network limit is checked on every request, so each copy counts in memory and shares its counts
// through Postgres every few seconds (apiLimiter).
import { callingCodeOf, codeNumberRefused } from './numbers.ts'
import { timingSafeEqual } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { orm, q } from '../db/pool.ts'

const HOUR = 3600_000
/** How long a sign-in code is given before it is expected to have been entered. */
const FRESH = Number(process.env.IMPULSE_CODE_FRESH_MS ?? 120_000)
const DAY = 24 * HOUR

/**
 * Counts one more of `key` (or `amount` more) and says whether it is still within `max` for the window.
 * The window starts with the first event and resets once it has passed.
 */
export async function allow(key: string, max: number, windowMs: number, amount = 1): Promise<boolean> {
  if (process.env.IMPULSE_LIMITS === '0' || !Number.isFinite(max)) return true
  const add = Math.max(0, Math.round(amount))
  const rows = await orm().execute(sql`
    INSERT INTO limits (key, count, reset_at) VALUES (${key}, ${add}, now() + ${`${Math.round(windowMs / 1000)} seconds`}::interval)
    ON CONFLICT (key) DO UPDATE SET
      count = CASE WHEN limits.reset_at <= now() THEN ${add} ELSE limits.count + ${add} END,
      reset_at = CASE WHEN limits.reset_at <= now() THEN now() + ${`${Math.round(windowMs / 1000)} seconds`}::interval ELSE limits.reset_at END
    RETURNING count`)
  const count = Number((rows as unknown as { rows?: Array<{ count: number }> }).rows?.[0]?.count ?? (rows as unknown as Array<{ count: number }>)[0]?.count ?? 0)
  return count <= max
}

/** Takes back one that `allow` counted, for a try that turned out not to be what the ceiling is about. */
export async function uncount(key: string): Promise<void> {
  if (process.env.IMPULSE_LIMITS === '0') return
  await orm().execute(sql`UPDATE limits SET count = count - 1 WHERE key = ${key} AND reset_at > now() AND count > 0`)
}

/** How many of `key` have been counted in its current window, without counting one more. */
export async function used(key: string): Promise<number> {
  const rows = await orm().execute(sql`SELECT count FROM limits WHERE key = ${key} AND reset_at > now()`)
  return Number((rows as unknown as { rows?: Array<{ count: number }> }).rows?.[0]?.count ?? (rows as unknown as Array<{ count: number }>)[0]?.count ?? 0)
}

/** When `key`'s current window ends and its count starts again, or undefined when it has no window open. */
export async function reopensAt(key: string): Promise<Date | undefined> {
  // Read as time left rather than as a moment: the window was written in the database session's own zone.
  const rows = await orm().execute(sql`SELECT extract(epoch from reset_at - localtimestamp) AS left FROM limits WHERE key = ${key} AND reset_at > now()`)
  const r = ((rows as unknown as { rows?: Array<{ left: string | number }> }).rows ?? (rows as unknown as Array<{ left: string | number }>))[0]
  return r ? new Date(Date.now() + Number(r.left) * 1000) : undefined
}

const num = (name: string, fallback: number) => {
  const n = Number(process.env[name])
  return Number.isFinite(n) && n > 0 ? n : fallback
}

/** A ceiling on a total across everyone: off (no limit) unless the variable is set to a number. */
const total = (name: string) => {
  const n = Number(process.env[name])
  return Number.isFinite(n) && n > 0 ? n : Infinity
}

/** The ceilings. Each can be changed with an environment variable of the same name. */
export const ceilings = {
  /** Sign-in codes to one phone number per day (each is a paid text). */
  codesPerPhonePerDay: () => num('IMPULSE_CODES_PER_PHONE_PER_DAY', 6),
  /** Sign-in codes asked for from one network per hour, and per day. Generous on purpose: many phone networks put thousands of real people behind one address. */
  codesPerAddressPerHour: () => num('IMPULSE_CODES_PER_ADDRESS_PER_HOUR', 20),
  codesPerAddressPerDay: () => num('IMPULSE_CODES_PER_ADDRESS_PER_DAY', 60),
  /** Sign-in codes to one block of a thousand consecutive numbers per day. Text-pumping fraud walks through consecutive numbers; real sign-ups are scattered. */
  codesPerBlockPerDay: () => num('IMPULSE_CODES_PER_BLOCK_PER_DAY', 30),
  /** The breaker on one country's codes: once this many were sent in the hour, at least this share must have been entered, or codes to that country pause. Real people enter their code; pumped numbers never do. */
  codeBreakerAfter: () => num('IMPULSE_CODE_BREAKER_AFTER', 150),
  codeBreakerShare: () => num('IMPULSE_CODE_BREAKER_SHARE', 0.08),
  /** Different phone numbers one browser may ask codes for in a day, and codes in all. A person uses their own number; a script loops through many. */
  codeNumbersPerDevicePerDay: () => num('IMPULSE_CODE_NUMBERS_PER_DEVICE_PER_DAY', 4),
  codesPerDevicePerDay: () => num('IMPULSE_CODES_PER_DEVICE_PER_DAY', 12),
  /** A browser that has asked for this many codes without one ever being entered gets no more that day. */
  codesUnenteredPerDevice: () => num('IMPULSE_CODES_UNENTERED_PER_DEVICE', 6),
  /** Codes an hour to requests that carry no device cookie, per network. Real browsers always carry one. */
  codesWithoutDevicePerHour: () => num('IMPULSE_CODES_WITHOUT_DEVICE_PER_HOUR', 5),
  /** The quickest a person can load the page, type a number and pass the check, in milliseconds. Faster is a script. */
  codeAfterMs: () => num('IMPULSE_CODE_AFTER_MS', 2000),
  /** New device cookies handed to one network in an hour: what stops a script from taking a fresh one each time. */
  devicesPerNetworkPerHour: () => num('IMPULSE_DEVICES_PER_NETWORK_PER_HOUR', 120),
  /** The breaker on one network's codes: once this many were sent to it in a day, at least this share must have been entered. */
  networkBreakerAfter: () => num('IMPULSE_NETWORK_BREAKER_AFTER', 12),
  networkBreakerShare: () => num('IMPULSE_NETWORK_BREAKER_SHARE', 0.1),
  /** Accounts one browser may create in a day. */
  accountsPerDevicePerDay: () => num('IMPULSE_ACCOUNTS_PER_DEVICE_PER_DAY', 3),
  /** Sign-in codes sent in total per day. Off unless set. */
  codesPerDay: () => total('IMPULSE_CODES_PER_DAY'),
  /** Wrong sign-in codes from one internet address per hour. */
  wrongCodesPerAddressPerHour: () => num('IMPULSE_WRONG_CODES_PER_ADDRESS_PER_HOUR', 60),
  /** Times a day the agent is woken by mail from other people to one person's Impulse address. */
  mailWakesPerDay: () => num('IMPULSE_MAIL_WAKES_PER_DAY', 20),
  /** ...and by mail from one sender. */
  mailWakesPerSenderPerDay: () => num('IMPULSE_MAIL_WAKES_PER_SENDER_PER_DAY', 5),
  /** Group agent turns in one group chat per day. */
  groupTurnsPerDay: () => num('IMPULSE_GROUP_TURNS_PER_DAY', 60),
  /** Largest attachment kept, in megabytes. */
  attachmentMb: () => num('IMPULSE_ATTACHMENT_MB', 25),
  /** Calls Impulse places for one person in a day (to a business, or to the person). The total across everyone is off unless set. */
  callsPerPersonPerDay: () => num('IMPULSE_CALLS_PER_PERSON_PER_DAY', 10),
  callsPerDay: () => total('IMPULSE_CALLS_PER_DAY'),
  /** Calls one person may make to Impulse in a day. */
  callsInPerPersonPerDay: () => num('IMPULSE_CALLS_IN_PER_PERSON_PER_DAY', 20),
  /** Calls one person may make to one trusted person's Impulse in a day: enough to settle a plan, too few to pester. */
  contactCallsPerPairPerDay: () => num('IMPULSE_CONTACT_CALLS_PER_PAIR_PER_DAY', 6),
  /** Calls one person's Impulse takes from all the people they trust in a day. Each one looks things up for its owner. */
  contactCallsInPerPersonPerDay: () => num('IMPULSE_CONTACT_CALLS_IN_PER_PERSON_PER_DAY', 30),
  /** Minutes of calls one person may have in a day, in and out together. Like the chat allowance, it resets at their midnight. */
  callMinutesPerDay: () => num('IMPULSE_CALL_MINUTES_PER_DAY', 10),
  /** Characters one person's voice notes may have read aloud in a day. A 29-minute note is about 25,000; each costs a speech call. */
  voiceNoteCharsPerPersonPerDay: () => num('IMPULSE_VOICE_NOTE_CHARS_PER_PERSON_PER_DAY', 60_000),
  /** Longest a phone call may run, in minutes (calls are billed by the minute). */
  callMinutes: () => num('IMPULSE_CALL_MINUTES', 15),
  /** Emails one person's Impulse address may send in a day, and to how many different addresses: an assistant writes to a few businesses, a spammer to hundreds. */
  emailsOutPerPersonPerDay: () => num('IMPULSE_EMAILS_OUT_PER_PERSON_PER_DAY', 30),
  emailRecipientsPerPersonPerDay: () => num('IMPULSE_EMAIL_RECIPIENTS_PER_PERSON_PER_DAY', 12),
  /** Emails all Impulse addresses together may send in a day. Off unless set. */
  emailsOutPerDay: () => total('IMPULSE_EMAILS_OUT_PER_DAY'),
  /** Emails Impulse may send in a day from one person's own Gmail or Outlook, each with their yes. A person writes a handful; a loop asking for yes after yes would write hundreds. */
  ownMailPerPersonPerDay: () => num('IMPULSE_OWN_MAIL_PER_PERSON_PER_DAY', 100),
  /** Inbox clean-ups one person may run in a day, and senders they may unsubscribe from (each is a request to a sender's server, or an email). */
  mailCleanupsPerPersonPerDay: () => num('IMPULSE_MAIL_CLEANUPS_PER_PERSON_PER_DAY', 20),
  unsubscribesPerPersonPerDay: () => num('IMPULSE_UNSUBSCRIBES_PER_PERSON_PER_DAY', 300),
  /** Commands one person's tasks may run on their cloud computer in a day. */
  commandsPerPersonPerDay: () => num('IMPULSE_COMMANDS_PER_PERSON_PER_DAY', 400),
  /** Tasks one person may start in a day. */
  tasksPerPersonPerDay: () => num('IMPULSE_TASKS_PER_PERSON_PER_DAY', 80),
  /** Replies to people without an account, in total per day. Off unless set: someone writing before they have signed up is a person about to join, and each sender gets one reply a day anyway. */
  strangerRepliesPerDay: () => total('IMPULSE_STRANGER_REPLIES_PER_DAY'),
  /** Phone calls from one number without an account that are answered in a day. Past it the call is turned away, which costs nothing. The total across all such numbers is off unless set. */
  strangerCallsPerCallerPerDay: () => num('IMPULSE_STRANGER_CALLS_PER_CALLER_PER_DAY', 2),
  strangerCallsPerDay: () => total('IMPULSE_STRANGER_CALLS_PER_DAY'),
  /** Call-audio connections that have not yet named their call. Real ones do so at once; a flood of idle ones is refused. */
  unclaimedSockets: () => num('IMPULSE_UNCLAIMED_SOCKETS', 2000),
  /** Connection requests one person may send to other people in a day. A person links with family and a few friends; a script spams strangers. */
  connectionRequestsPerPersonPerDay: () => num('IMPULSE_CONNECTION_REQUESTS_PER_PERSON_PER_DAY', 10),
  /** Forged provider messages (a bad signature) from one network in a minute before it is refused unread for the rest of that minute. A real provider never sends one. */
  forgedWebhooksPerMinute: () => num('IMPULSE_FORGED_WEBHOOKS_PER_MINUTE', 20),
  /** Requests a minute to the web API from one internet address. */
  apiPerMinute: () => num('IMPULSE_API_PER_MINUTE', 600),
  // ---- Chat in the app. Each is for one person, one group or one network, never a total across everyone. ----
  /** Messages, reactions and forwards one person may send from the app in a minute. A person types a few; a script floods a group and every member's phone. */
  chatSendsPerMinute: () => num('IMPULSE_CHAT_SENDS_PER_MINUTE', 60),
  /** Files one person may put in the chat in a day, and how much they may weigh together, in megabytes. */
  uploadsPerPersonPerDay: () => num('IMPULSE_UPLOADS_PER_PERSON_PER_DAY', 300),
  uploadMbPerPersonPerDay: () => num('IMPULSE_UPLOAD_MB_PER_PERSON_PER_DAY', 2048),
  /** Files one person may be sending at the same moment (a message carries up to ten, each with a small first frame). */
  uploadsAtOnce: () => num('IMPULSE_UPLOADS_AT_ONCE', 24),
  /** Stored files one network may be loading at the same moment. */
  mediaAtOncePerNetwork: () => num('IMPULSE_MEDIA_AT_ONCE_PER_NETWORK', 48),
  /** People in one group chat in the app, and group chats one person may be in. Every message in a group reaches each member. */
  groupMembers: () => num('IMPULSE_GROUP_MEMBERS', 256),
  groupsPerPerson: () => num('IMPULSE_GROUPS_PER_PERSON', 200),
  /** Live connections one person may hold open to one copy of the server at once (a tab each), and how many they may open in a minute. A screen opens one on coming into view and on moving between the list and a chat. */
  liveStreamsPerPerson: () => num('IMPULSE_LIVE_STREAMS_PER_PERSON', 5),
  liveOpensPerMinute: () => num('IMPULSE_LIVE_OPENS_PER_MINUTE', 60),
  /** Contacts one account keeps from a phone (people/phonebook.ts). An address book runs to hundreds, rarely thousands. */
  contactsPerPerson: () => num('IMPULSE_CONTACTS_PER_PERSON', 5000),
  /** Syncs of a phone's contacts one account may start in a day. With the ceiling above, it bounds how many numbers one account can test. */
  contactSyncsPerPersonPerDay: () => num('IMPULSE_CONTACT_SYNCS_PER_PERSON_PER_DAY', 6),
  /** Pages one person's app may open signed in, in an hour (web/applink.ts). A person opens a few. */
  webLinksPerHour: () => num('IMPULSE_WEB_LINKS_PER_HOUR', 60),
  /** Devices one person may have notifications on. Each message is sent to every one of them. */
  pushDevicesPerPerson: () => num('IMPULSE_PUSH_DEVICES_PER_PERSON', 10),
  /** Forwards one person may make in a day. Each can go to five chats. */
  forwardsPerPersonPerDay: () => num('IMPULSE_FORWARDS_PER_PERSON_PER_DAY', 200),
  /** Groups one person may start in a day. */
  newGroupsPerPersonPerDay: () => num('IMPULSE_NEW_GROUPS_PER_PERSON_PER_DAY', 20),
  /** Invite codes one person may try in a day, good or not. A person follows a few links, a script guesses codes. */
  joinTriesPerPersonPerDay: () => num('IMPULSE_JOIN_TRIES_PER_PERSON_PER_DAY', 50),
  /** Map squares one person may have fetched from OpenStreetMap in a day. A map moved about needs many, a scraper more. */
  tilesPerPersonPerDay: () => num('IMPULSE_TILES_PER_PERSON_PER_DAY', 2000),
  /** Place lists (what is near a point, or matches a search) one person may have asked of Photon in a day. */
  placesPerPersonPerDay: () => num('IMPULSE_PLACES_PER_PERSON_PER_DAY', 300),
  /** Names of points picked on the map one person may have asked of Nominatim in a day. */
  placeNamesPerPersonPerDay: () => num('IMPULSE_PLACE_NAMES_PER_PERSON_PER_DAY', 200),
  /** Link cards one person may have made in a day, while typing and under messages together. Each fetches another site's page. */
  linkCardsPerPersonPerDay: () => num('IMPULSE_LINK_CARDS_PER_PERSON_PER_DAY', 200),
  /** Exports of everything Impulse keeps, asked for per person per day. Each reads every message, note, page and file they have. */
  exportsPerPersonPerDay: () => num('IMPULSE_EXPORTS_PER_PERSON_PER_DAY', 5),
  /** Instinct exports brought in per person a day: one is the need, a few allow a retry with another file. */
  importsPerPersonPerDay: () => num('IMPULSE_IMPORTS_PER_PERSON_PER_DAY', 3),
  /**
   * The largest Instinct export taken, in MB. Only its notes are read, by range, so its photos cost only storage for
   * minutes. Bounded by the two minutes the server gives any request (server.ts requestTimeout): 100 MB arrives in
   * that time over a connection of about 7 Mbit/s.
   */
  importMb: () => num('IMPULSE_IMPORT_MB', 100),
  /** Codes sent to a signed-in person to confirm a step (downloading their export), per person per day. Each is a paid message. */
  confirmCodesPerPersonPerDay: () => num('IMPULSE_CONFIRM_CODES_PER_PERSON_PER_DAY', 5),
  /** Changes a minute to what is entered on one page (pages/store.ts). A few people ticking a list by hand make a handful; a script fills it in a second. */
  pageWritesPerPagePerMinute: () => num('IMPULSE_PAGE_WRITES_PER_PAGE_PER_MINUTE', 120),
  /** Changes a minute to what is entered on pages, from one network, whichever pages they are. */
  pageWritesPerNetworkPerMinute: () => num('IMPULSE_PAGE_WRITES_PER_NETWORK_PER_MINUTE', 240),
  /** Streams open at once on one page, on one copy (web/pagelive.ts). A list shared with a big group is a few hundred people; a script holds thousands. */
  pageStreamsPerPage: () => num('IMPULSE_PAGE_STREAMS_PER_PAGE', 300),
  /** Streams one network holds open at once on one copy, whichever pages they are. Generous on purpose: a phone carrier puts thousands of people behind one address. A stream costs a few kilobytes; a script holding tens of thousands is what this stops. */
  pageStreamsPerNetwork: () => num('IMPULSE_PAGE_STREAMS_PER_NETWORK', 1000),
}

/**
 * Things in flight at this moment, by who holds them (a person's uploads, a network's file loads). `takeSlot` answers
 * a function that gives the slot back, or nothing when `max` are already held. Kept in memory: it bounds what one
 * copy of the server is doing right now, which is what runs out.
 */
const flying = new Map<string, number>()
export function takeSlot(key: string, max: number): (() => void) | undefined {
  if (process.env.IMPULSE_LIMITS === '0' || !Number.isFinite(max)) return () => {}
  const n = flying.get(key) ?? 0
  if (n >= max) return undefined
  flying.set(key, n + 1)
  let held = true
  return () => {
    if (!held) return
    held = false
    const left = (flying.get(key) ?? 1) - 1
    if (left > 0) flying.set(key, left)
    else flying.delete(key)
  }
}
/** How many slots `key` holds now (for tests and the log). */
export const slotsHeld = (key: string) => flying.get(key) ?? 0

export const windows = { HOUR, DAY }

/**
 * Each sign-in code is a paid text, so asking for them is rationed: by who asks, by number, and in total.
 * Returns why a request is refused, or nothing if a code may be sent.
 */
/** `device` is the browser asking: its cookie, `null` for a request that carried none, or left out by callers that are not the sign-in page. */
export async function codeRefused(address: string, phone: string, device?: { id: string; ageMs: number } | null): Promise<{ status: number; message: string } | undefined> {
  const tooMany = { status: 429, message: 'Too many codes requested. Please try again later.' }
  const later = { status: 503, message: "We can't send codes right now. Please try again in a little while." }
  if (device !== undefined) {
    const refused = await byBrowser(address, phone, device ?? undefined, tooMany)
    if (refused) return refused
  }
  if (address) {
    // One address can be one home, or a campus, an office or a mobile carrier with thousands of real people
    // behind it. What tells them apart is that real people enter the codes they asked for, and a script that
    // asks for code after code never does. So every code entered from an address today earns it more: two
    // more an hour and three more a day. A crowd in which at least half the people enter their code keeps
    // signing up without end; a script still stops at the base allowance.
    const entered = await used(`code:net:entered:${address}`)
    if (!(await allow(`code:addr:h:${address}`, ceilings.codesPerAddressPerHour() + 2 * entered, HOUR))) return tooMany
    if (!(await allow(`code:addr:d:${address}`, ceilings.codesPerAddressPerDay() + 3 * entered, DAY))) return tooMany
  }
  const no = codeNumberRefused(phone)
  if (no) return { status: 400, message: no }
  if (!(await allow(`code:phone:${phone}`, ceilings.codesPerPhonePerDay(), DAY))) return tooMany
  // A thousand consecutive numbers: fraud walks through them, real people do not live next door to each other.
  const digits = phone.replace(/\D/g, '')
  if (digits.length > 6 && !(await allow(`code:block:${digits.slice(0, -3)}`, ceilings.codesPerBlockPerDay(), DAY))) {
    void alert(`codes:block:${digits.slice(0, -3)}`, `sign-in codes to the block of numbers +${digits.slice(0, -3)}xxx reached ${ceilings.codesPerBlockPerDay()} today and are paused for that block. This is what text-pumping fraud looks like.`).catch((e) => console.error('[limits] alert', e))
    return tooMany
  }
  // One country: lots of codes sent and almost none entered is fraud, whatever addresses it comes from.
  const cc = callingCodeOf(phone)
  // Codes sent in the last two minutes are left out: nobody has had time to enter those yet.
  const sent = (await used(`code:sent:${cc}`)) - (await used(`code:fresh:${cc}`))
  if (sent >= ceilings.codeBreakerAfter() && (await used(`code:entered:${cc}`)) / sent < ceilings.codeBreakerShare()) {
    void alert(`codes:country:${cc}`, `sign-in codes to +${cc} numbers are paused for up to an hour: ${sent} were sent in the last hour and fewer than ${Math.round(ceilings.codeBreakerShare() * 100)}% were entered. Real sign-ups enter their code; this pattern is text-pumping fraud.`).catch((e) => console.error('[limits] alert', e))
    return later
  }
  if (!(await allow('code:all', ceilings.codesPerDay(), DAY))) {
    console.error('[limits] the daily ceiling on sign-in codes was reached; no more are sent today')
    return later
  }
  await allow(`code:sent:${cc}`, Number.MAX_SAFE_INTEGER, HOUR)
  await allow(`code:fresh:${cc}`, Number.MAX_SAFE_INTEGER, FRESH)
  if (address) {
    await allow(`code:net:sent:${address}`, Number.MAX_SAFE_INTEGER, DAY)
    await allow(`code:net:fresh:${address}`, Number.MAX_SAFE_INTEGER, FRESH)
  }
  if (device) await allow(`code:dev:sent:${device.id}`, Number.MAX_SAFE_INTEGER, DAY)
  return undefined
}

/**
 * A code that codeRefused let through could not be sent (every channel refused it): what it counted for the number
 * is given back, so a provider outage does not use up a person's codes for the day or count toward a country's
 * breaker as a code nobody entered. The browser's and the network's counts stay, so a script asking for numbers
 * that cannot be sent to is still stopped.
 */
export async function codeNotSent(phone: string): Promise<void> {
  const cc = callingCodeOf(phone)
  const keys = [`code:phone:${phone}`, `code:block:${phone.replace(/\D/g, '').slice(0, -3)}`, 'code:all', `code:sent:${cc}`, `code:fresh:${cc}`]
  await Promise.all(keys.map((k) => uncount(k).catch((e) => console.error('[limits] give back', k, e))))
}

/**
 * The checks on who is asking, as opposed to which number is asked for. They are what catch a script in a
 * loop: it is too quick, it has no cookie or a brand-new one each time, it asks for number after number, and
 * the codes it asks for are never entered.
 */
async function byBrowser(address: string, phone: string, device: { id: string; ageMs: number } | undefined, tooMany: { status: number; message: string }) {
  if (!device) {
    // No cookie: not a browser that loaded the sign-in page. A handful an hour per network, for the odd real case.
    return (await allow(`code:nodev:${address}`, ceilings.codesWithoutDevicePerHour(), HOUR)) ? undefined : tooMany
  }
  // Nobody loads the page, types a phone number and passes the human check in under two seconds.
  if (device.ageMs < ceilings.codeAfterMs()) return { status: 429, message: 'Please try again in a moment.' }
  if (!(await allow(`code:dev:${device.id}`, ceilings.codesPerDevicePerDay(), DAY))) return tooMany
  // A new number for this browser counts against how many different numbers it may ask for; the same one again does not.
  if ((await allow(`code:dev:num:${device.id}:${phone}`, 1, DAY)) && !(await allow(`code:dev:nums:${device.id}`, ceilings.codeNumbersPerDevicePerDay(), DAY))) {
    void alert(`codes:device:${device.id}`, `one browser asked for sign-in codes for more than ${ceilings.codeNumbersPerDevicePerDay()} different numbers today and was stopped (network ${address || 'unknown'}). That is a script looping through numbers.`).catch((e) => console.error('[limits] alert', e))
    return tooMany
  }
  if ((await used(`code:dev:sent:${device.id}`)) >= ceilings.codesUnenteredPerDevice() && (await used(`code:dev:entered:${device.id}`)) === 0) return tooMany
  // The network: generous in number, since many people share one, but not when its codes are never entered.
  // As with countries, codes sent in the last two minutes do not count yet: a crowd signing up at the same
  // moment from one shared address has not had time to enter them.
  const sent = address ? (await used(`code:net:sent:${address}`)) - (await used(`code:net:fresh:${address}`)) : 0
  if (sent >= ceilings.networkBreakerAfter() && (await used(`code:net:entered:${address}`)) / sent < ceilings.networkBreakerShare()) {
    void alert(`codes:network:${address}`, `sign-in codes to the network ${address} are paused for the day: ${sent} were sent to it and fewer than ${Math.round(ceilings.networkBreakerShare() * 100)}% were entered.`).catch((e) => console.error('[limits] alert', e))
    return tooMany
  }
  return undefined
}

/** A code was entered correctly by this browser on this network: counted against the codes they asked for. */
export async function codeEnteredBy(address: string, deviceId: string | undefined): Promise<void> {
  if (address) await allow(`code:net:entered:${address}`, Number.MAX_SAFE_INTEGER, DAY).catch(() => {})
  if (deviceId) await allow(`code:dev:entered:${deviceId}`, Number.MAX_SAFE_INTEGER, DAY).catch(() => {})
}

/**
 * Whether this browser may create one more account today. A person makes one, perhaps a second for someone
 * at home; an account farm makes them by the hundred. Without a cookie, the network's small allowance applies.
 */
export async function newAccountRefused(address: string, deviceId: string | undefined): Promise<boolean> {
  if (deviceId) return (await used(`acct:dev:${deviceId}`)) >= ceilings.accountsPerDevicePerDay()
  return !!address && (await used(`acct:nodev:${address}`)) >= ceilings.codesWithoutDevicePerHour()
}
export const newAccountCounted = (address: string, deviceId: string | undefined) =>
  allow(deviceId ? `acct:dev:${deviceId}` : `acct:nodev:${address}`, Number.MAX_SAFE_INTEGER, DAY).then(() => undefined, () => undefined)

/** A sign-in code was entered correctly: counted for its country, against the codes sent there. */
export const codeEntered = (phone: string) => allow(`code:entered:${callingCodeOf(phone)}`, Number.MAX_SAFE_INTEGER, HOUR).then(() => undefined, () => undefined)

const alert = async (key: string, text: string) => (await import('./alerts.ts')).alertOwner(key, text)

// ---- Per-network limit for the web API -----------------------------------------

/** How often a copy shares its API counts with the others, at most: one statement per copy per this long. */
const API_SHARE_MS = 2_000
type ApiSave = (counts: Array<[key: string, n: number]>) => Promise<Map<string, number>>

/** Adds each copy's new counts to the shared ones in Postgres, in one statement, and returns the totals. */
const saveApiCounts: ApiSave = async (counts) => {
  // Through pg directly: it sends each list as one array parameter, where the query builder would spread it.
  const rows = await q<{ key: string; count: number }>(
    `INSERT INTO limits (key, count, reset_at)
     SELECT 'api:' || k, n, now() + interval '60 seconds' FROM unnest($1::text[], $2::int[]) AS x(k, n)
     ON CONFLICT (key) DO UPDATE SET
       count = CASE WHEN limits.reset_at <= now() THEN excluded.count ELSE limits.count + excluded.count END,
       reset_at = CASE WHEN limits.reset_at <= now() THEN excluded.reset_at ELSE limits.reset_at END
     RETURNING substr(key, 5) AS key, count`,
    [counts.map((c) => c[0]), counts.map((c) => c[1])],
  )
  return new Map(rows.map((r) => [r.key, Number(r.count)]))
}

/**
 * A per-minute budget for each key (a network, a signed-in person) that holds across every copy of the app.
 * The check runs on every request, so it must not wait on the database: each copy counts in memory and, at most
 * every API_SHARE_MS, adds what it counted to a row per key in Postgres in one statement and learns the total.
 * A request is allowed while the last total it learned plus what it has counted since is within the budget.
 *
 * Between shares a copy does not see the others' newest requests, so the budget can be overshot by what the other
 * copies take in one share interval (two seconds of their traffic from that network), never more: the next share
 * shows each copy the total. If the database cannot be reached, each copy keeps refusing on its own count, as the
 * limit did before it was shared.
 */
export function apiLimiter(save: ApiSave = saveApiCounts) {
  /** Per key in this window: the total learned at the last share, what is being shared now, and what is not yet. */
  const counts = new Map<string, { shared: number; sending: number; unsent: number; until: number }>()
  let sharedAt = 0
  let warnedAt = 0
  let sharing = false
  let queue: Promise<void> = Promise.resolve()
  const share = async () => {
    const batch = [...counts].filter(([, c]) => c.unsent > 0).map(([key, c]) => ({ key, c, n: c.unsent }))
    if (!batch.length) return
    for (const b of batch) {
      b.c.unsent -= b.n
      b.c.sending += b.n
    }
    try {
      const totals = await save(batch.map((b) => [b.key, b.n]))
      for (const b of batch) {
        b.c.sending -= b.n
        // The row's total includes what was just sent, and it is the truth: when the row's minute has started
        // again it is small, and this copy follows it rather than what it believed before.
        b.c.shared = totals.get(b.key) ?? b.c.shared + b.n
      }
    } catch (err) {
      for (const b of batch) {
        b.c.sending -= b.n
        b.c.shared += b.n
      }
      if (Date.now() - warnedAt > 60_000) {
        warnedAt = Date.now()
        console.warn('[limits] could not share API counts; each copy limits on its own count meanwhile:', String(err instanceof Error ? err.message : err).slice(0, 160))
      }
    }
  }
  /** Shares what this copy has counted now, after any share already under way. */
  const flush = () => (queue = queue.then(share, share))
  return {
    flush,
    /** Counts one more for `key` and says whether it is still within `max` this minute. */
    allowed(key: string, max: number, now = Date.now()): boolean {
      let c = counts.get(key)
      if (!c || c.until <= now) {
        c = { shared: 0, sending: 0, unsent: 0, until: now + 60_000 }
        counts.set(key, c)
        if (counts.size > 50_000) for (const [k, v] of counts) if (v.until <= now) counts.delete(k)
      }
      c.unsent++
      if (!sharing && now - sharedAt >= API_SHARE_MS) {
        sharing = true
        sharedAt = now
        void flush().catch(() => {}).finally(() => (sharing = false))
      }
      return c.shared + c.sending + c.unsent <= max
    },
  }
}

let api: ReturnType<typeof apiLimiter> | undefined

/**
 * Provider messages are exempt from rate limits, at the edge and here, because every real one comes from a
 * few provider addresses. That exemption is what a flood of forged ones would use: each makes the app read up
 * to 5 MB and compute a signature before it is refused. So a network that sends forged ones is counted, and
 * past a few it is refused before its body is read. A real provider never fails the check, so it is never
 * counted.
 */
const forged = new Map<string, { n: number; until: number }>()
export function noteForged(address: string, now = Date.now()) {
  if (!address) return
  const f = forged.get(address)
  if (!f || f.until <= now) {
    forged.set(address, { n: 1, until: now + 60_000 })
    if (forged.size > 50_000) for (const [k, v] of forged) if (v.until <= now) forged.delete(k)
  } else f.n++
}
export function forgedBlocked(address: string, now = Date.now()): boolean {
  const f = forged.get(address)
  return !!f && f.until > now && f.n >= ceilings.forgedWebhooksPerMinute()
}

/** Whether one more API request from `address` (a network or a person) is allowed this minute: up to `times` the API allowance, across every copy. */
export function apiAllowed(address: string, times = 1, now = Date.now()): boolean {
  if (process.env.IMPULSE_LIMITS === '0' || !address) return true
  api ??= apiLimiter()
  return api.allowed(address, ceilings.apiPerMinute() * times, now)
}

/**
 * Whether a request came through our own edge (Cloudflare). The edge adds a header carrying a secret only it
 * and the app know (IMPULSE_EDGE_SECRET, set by a rule at the edge). Anything that reaches the app another
 * way, such as straight to the host's own address, cannot have it.
 */
export function fromEdge(headers: Record<string, string | string[] | undefined>): boolean {
  const secret = process.env.IMPULSE_EDGE_SECRET
  const got = Array.isArray(headers['x-impulse-edge']) ? headers['x-impulse-edge'][0] : headers['x-impulse-edge']
  if (!secret || !got || got.length !== secret.length) return false
  return timingSafeEqual(Buffer.from(got), Buffer.from(secret))
}

/** With IMPULSE_EDGE_ONLY=1, requests that did not come through the edge are refused. */
export const edgeOnly = () => process.env.IMPULSE_EDGE_ONLY === '1' && !!process.env.IMPULSE_EDGE_SECRET

/**
 * The caller's internet address, as the proxy in front of us reports it. Every limit by address rests on
 * this, so it only reads headers that proxy sets itself.
 *
 * Railway's edge overwrites x-real-ip and x-forwarded-for with what it saw. It passes cf-connecting-ip
 * through untouched, so a visitor can send that header with any value. It is believed only on a request that
 * proves it came through our Cloudflare edge (see fromEdge), request by request. A switch for the whole app
 * would be wrong either way round: on before Cloudflare is in front, the header is forgeable; off after, every
 * visitor looks like one of a few Cloudflare addresses and they share one limit.
 */
export function clientAddress(headers: Record<string, string | string[] | undefined>, socketAddress?: string): string {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.split(',')[0]?.trim()
  const viaCloudflare = fromEdge(headers) ? one(headers['cf-connecting-ip']) : undefined
  return network(viaCloudflare || one(headers['x-real-ip']) || one(headers['x-forwarded-for']) || socketAddress || '')
}

/**
 * The network an address belongs to, which is what limits are counted against. An IPv4 address is its own
 * network. An IPv6 address is not: one home or phone connection is given a whole /64, about 18 billion
 * billion addresses, so someone counting per address could look like a new visitor on every request. The
 * first four groups name the connection.
 */
export function network(address: string): string {
  if (!address.includes(':')) return address
  const mapped = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i)
  if (mapped) return mapped[1]!
  const [head = '', tail = ''] = address.toLowerCase().split('::')
  const h = head ? head.split(':') : []
  const t = address.includes('::') ? (tail ? tail.split(':') : []) : []
  const groups = address.includes('::') ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t] : h
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`
}

/**
 * Whether one more email may leave a person's Impulse address. Counted per person, per distinct recipient and
 * in total, because an open sign-up assistant with its own mail address is otherwise a free spam machine, and
 * one day of that costs the whole sending domain its standing. Returns why not, or nothing.
 */
export async function emailRefused(userId: string, to: string[]): Promise<string | undefined> {
  const day = `${ceilings.emailsOutPerPersonPerDay()} emails`
  if (!(await allow(`mail:out:${userId}`, ceilings.emailsOutPerPersonPerDay(), DAY))) return `today's limit of ${day} from this address is used up; it resets tomorrow`
  for (const address of new Set(to.map((a) => a.trim().toLowerCase()).filter(Boolean))) {
    // Writing again to someone already written to today costs nothing more; a new address does.
    const first = await allow(`mail:rcpt:${userId}:${address}`, 1, DAY)
    if (first && !(await allow(`mail:rcpts:${userId}`, ceilings.emailRecipientsPerPersonPerDay(), DAY))) return `this address may write to ${ceilings.emailRecipientsPerPersonPerDay()} different people a day, and has`
  }
  if (!(await allow('mail:out:all', ceilings.emailsOutPerDay(), DAY))) return 'Impulse has reached its limit on emails for today'
  return undefined
}

/**
 * Commands that have no place on a personal assistant's computer: tools for scanning, cracking, flooding and
 * mining. It is a screen, not a wall (a determined person renames a binary); the wall is that the computer is
 * paused when idle, runs behind limits, and every task is paid for from a small daily allowance.
 */
const ABUSIVE_COMMAND = /\b(nmap|masscan|zmap|hydra|medusa|sqlmap|nikto|hashcat|aircrack(-ng)?|metasploit|msfconsole|msfvenom|slowloris|hping3?|xmrig|cpuminer|minerd|ethminer|stratum\+tcp|tor\s+--|torsocks|proxychains)\b/i

export function commandRefused(command: string): string | undefined {
  return ABUSIVE_COMMAND.test(command) ? 'this computer is not for scanning, breaking into or overloading other systems, or for mining' : undefined
}

