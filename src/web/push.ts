// Push notifications to the Impulse app (step 2 of issue #172). Until a person turns them on, nothing is
// sent and the app counts as reachable only while its chat is open.

/** Whether this person has turned notifications on, on any device. */
export async function hasPush(_userId: string): Promise<boolean> {
  return false
}

/** Sends one notification to every device of theirs that has notifications on. */
export async function notify(_userId: string, _n: { title: string; body: string; tag?: string }): Promise<void> {}
