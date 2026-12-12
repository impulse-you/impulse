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
