// The live stream's bytes as events. The server sends each as a line starting "data:" followed by a blank line,
// with a line starting with a colon every 20 seconds to keep the connection open (src/web/live.ts).

export type LiveEvent = { t: 'ready' } | { t: 'list' } | { t: 'exports' } | { t: 'thread' | 'typing' | 'read'; id: string }

/** The events in what has arrived so far, and what is left over until its line ends. */
export function readEvents(buffer: string): { events: LiveEvent[]; rest: string } {
  const events: LiveEvent[] = []
  const parts = buffer.split(/\r?\n\r?\n/)
  const rest = parts.pop() ?? ''
  for (const part of parts) {
    // A line starting with a colon is the server's heartbeat, not an event.
    const data = part.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n')
    if (!data) continue
    try {
      events.push(JSON.parse(data) as LiveEvent)
    } catch {
      /* not one of ours */
    }
  }
  return { events, rest }
}
