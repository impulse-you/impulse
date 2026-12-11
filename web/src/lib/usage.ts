// What today's usage means, in words Settings' General page shows. A plain function, so a test can check the words
// without a browser.

/**
 * The rule of the allowance, as the Usage section's own description: when it resets, and the two points in it
 * (src/agent/usage.ts). The share at which replies slow comes from the server, so the words follow the settings.
 */
export function usageRule(u?: { slowPercent?: number }): string {
  const slow = u?.slowPercent
  if (slow === undefined) return 'Your allowance resets at midnight where you are. Replies slow down as it runs low, and stop when it is all used.'
  if (slow >= 100) return 'Your allowance resets at midnight where you are. Replies stop when it is all used.'
  return `Your allowance resets at midnight where you are. Replies slow down once ${slow === 50 ? 'half' : `${slow}%`} of it is used, and stop when it is all used.`
}

/**
 * Where today's allowance stands, said as it is, once either point is passed (src/agent/turn.ts). Past the
 * first, each reply waits a little before it starts, though answers to approvals, their own reminders and work
 * already under way are not held. Past the second, replies stop until their midnight and what they send is kept.
 * Nothing to say before then.
 */
export function usageNote(u: { over: boolean; stopped?: boolean; slowSeconds?: number }): string | undefined {
  if (u.stopped) return "You've used all of today's allowance, so replies have stopped until midnight. What you send before then is kept and answered then."
  if (!u.over) return undefined
  const s = u.slowSeconds ?? 120
  const wait = s >= 90 ? `${Math.round(s / 60)} minutes` : s >= 60 ? 'a minute' : `${s} seconds`
  return `You've used today's fast replies, so each reply waits about ${wait} before it starts, until midnight. Approvals, your reminders and work already under way still go straight through.`
}
