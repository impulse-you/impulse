// What today's usage means, in words Settings' General page shows. A plain function, so a test can check the words
// without a browser.

/**
 * What happens once today's allowance is used up, said as it is: Impulse slows down, it does not pause. Each
 * reply waits a little before it starts (src/agent/turn.ts) until their midnight; answers to approvals, their
 * own reminders and work already under way are not held. Nothing to say before then.
 */
export function usageNote(u: { over: boolean; slowSeconds?: number }): string | undefined {
  if (!u.over) return undefined
  const s = u.slowSeconds ?? 120
  const wait = s >= 90 ? `${Math.round(s / 60)} minutes` : s >= 60 ? 'a minute' : `${s} seconds`
  return `You've used today's allowance, so each reply waits about ${wait} before it starts, until midnight. Approvals, your reminders and work already under way still go straight through.`
}
