// What a copy does with a failure nothing was waiting on. Node ends the process on an unhandled rejection, and
// with it every page, webhook and call the copy was carrying, for one missing catch. Every promise should carry
// its own catch (AGENTS.md); this is the net under the ones that do not. The failure is logged and the owner is
// told, once an hour, so the missing catch gets found and added. A thrown exception nobody caught leaves the
// process in a state nothing can trust, so that one still ends it, but never silently.

const say = (err: unknown) => String(err instanceof Error ? (err.stack ?? err.message) : err).slice(0, 2000)

async function tell(key: string, text: string) {
  try {
    const { alertOwner } = await import('./safety/alerts.ts')
    await alertOwner(key, text, 3600_000)
  } catch (e) {
    console.error('[alert] failed:', String(e).slice(0, 200))
  }
}

let guarded = false
/** Installs the process-wide handlers once. Called by the server and the worker when they start. */
export function guardProcess() {
  if (guarded) return
  guarded = true
  process.on('unhandledRejection', (err) => {
    console.error('[unhandled] a promise failed with nothing to catch it; carrying on:', say(err))
    void tell('unhandled-rejection', `a promise failed with nothing to catch it (the copy carried on): ${say(err).split('\n')[0]!.slice(0, 200)}. Find it in the log by [unhandled] and give it a catch.`)
  })
  process.on('uncaughtException', (err) => {
    console.error('[uncaught] an exception nobody caught; this copy stops:', say(err))
    // The alert gets a few seconds, then the process goes whatever happened to it.
    const stop = setTimeout(() => process.exit(1), 5000)
    stop.unref()
    void tell('uncaught-exception', `a copy stopped on an exception nobody caught: ${say(err).split('\n')[0]!.slice(0, 200)}`).finally(() => process.exit(1))
  })
}
