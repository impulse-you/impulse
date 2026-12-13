// The iPhone's arrive and leave automation (R9.7), which sends where the phone is as it arrives at or leaves a
// place. Linq documents no location inside an iMessage, so a pin sent from Messages may never reach Impulse: this
// is what makes arrive and leave reminders and "where did I park?" work on an iPhone. The Action Button shortcut
// that shared this page was removed by the owner on 2026-12-08.
// The automation's words are what the server reads (src/place/maplink.ts): Arrived, Left or Parked, then the
// latitude and longitude.
import { AuthShell, useMe } from '@/components/shell'
import { useTitle } from '@/lib/page'

export function Shortcut() {
  useTitle('iPhone shortcuts')
  const me = useMe()
  const line = me.data?.numbers.imessage ?? 'your Impulse number'
  return (
    <AuthShell title="Reminders when you arrive or leave" subtitle="Your iPhone tells Impulse where you are as you get somewhere or head off. Then &quot;remind me when I get to the office&quot; and &quot;where did I park?&quot; just work.">
      <ol className="list-decimal space-y-3 pl-5 text-body leading-relaxed">
        <li>Open <b>Shortcuts</b>, go to <b>Automation</b> and tap <b>+</b>.</li>
        <li>Choose <b>Arrive</b>, pick the place (home, the office) and choose <b>Run Immediately</b>.</li>
        <li>Add <b>Get Current Location</b>.</li>
        <li>Add <b>Text</b>. Type <b>Arrived</b> and a space. Add <i>Current Location</i>, tap it and choose <b>Latitude</b>. Type a comma, then add <i>Current Location</i> again and choose <b>Longitude</b>.</li>
        <li>Add <b>Send Message</b>, with <i>Text</i> as the message and <b>{line}</b> as the recipient. Turn off <b>Show When Run</b>.</li>
        <li>Make one more the same way with <b>Leave</b>, and start its text with <b>Left</b>.</li>
      </ol>
      <p className="mt-6 text-small text-ink-soft">For where you parked, make one with <b>CarPlay</b> or your car's <b>Bluetooth</b>, set to when it disconnects, and start its text with <b>Parked</b>. Impulse keeps these quietly and only speaks up for a reminder you asked for.</p>
    </AuthShell>
  )
}
