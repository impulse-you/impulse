// When the sign-in screen has an answer to the human check to send. A rule with nothing of the phone in it.

/**
 * The answer to send with a request for a code, or nothing while there is none yet.
 *
 * `needed` is what the server said: a check is set up (true), none is (false, a developer's machine), or it has not
 * said yet (undefined). Until it has, there is no answer: taking silence for "no check" let a quick tap ask for a
 * code with nothing, which the server refuses.
 */
export function answerFor(needed: boolean | undefined, token: string | undefined): string | undefined {
  if (needed === undefined) return undefined
  return needed ? token : ''
}

/** How long the check may say nothing before that counts as a failure: its script never arrived, or it hung. */
export const CHECK_SILENCE_MS = 30_000

/**
 * How long to wait before asking the check again after it failed or stayed silent, given how many times that has
 * happened in a row. After a few tries there is nothing: the app stops and says so, and the person tries again. A
 * check asked again at once, without end, would spin against a phone that is offline.
 */
export function retryAfter(failures: number): number | undefined {
  return failures < 3 ? 2000 * 2 ** failures : undefined
}
