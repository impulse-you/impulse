// iPhone shortcuts: the Action Button shortcut (R2.9), press, speak, sent, and the arrive and leave automation
// (R9.7), which sends where the phone is as it arrives or leaves a place. Linq documents no location inside an
// iMessage, so a pin sent from Messages may never reach Impulse: this is what makes arrive and leave reminders
// and "where did I park?" work on an iPhone.
// The automation's words are what the server reads (src/place/maplink.ts): Arrived, Left or Parked, then the
// latitude and longitude.
import { AuthShell, useMe } from '@/components/shell'
import { useTitle } from '@/lib/page'

export function Shortcut() {
  useTitle('iPhone shortcuts')
  const me = useMe()
  const line = me.data?.numbers.imessage ?? 'your Impulse number'
  return (
    <AuthShell title="Talk to Impulse with one press" subtitle="On an iPhone with an Action Button, press, speak, and it's sent.">
      <ol className="list-decimal space-y-3 pl-5 text-[15px] leading-relaxed">
        <li>Open <b>Shortcuts</b> and tap <b>+</b> to make a new shortcut.</li>
        <li>Add <b>Dictate Text</b>. Set it to stop after a short pause.</li>
        <li>Add <b>Send Message</b>, with <i>Dictated Text</i> as the message and <b>{line}</b> as the recipient. Turn off <b>Show When Run</b>.</li>
        <li>Name it "Impulse".</li>
        <li>Go to <b>Settings → Action Button</b>, choose <b>Shortcut</b>, and pick "Impulse".</li>
      </ol>
      <p className="mt-6 text-sm text-ink-soft">No Action Button? Add the shortcut to your Home Screen or ask Siri to run "Impulse".</p>

      <h2 className="mt-12 text-balance text-center font-serif text-2xl leading-tight">Reminders when you arrive or leave</h2>
      <p className="mt-2 text-pretty text-center leading-relaxed text-ink-soft">Your iPhone tells Impulse where you are as you get somewhere or head off. Then "remind me when I get to the office" and "where did I park?" just work.</p>
      <ol className="mt-7 list-decimal space-y-3 pl-5 text-[15px] leading-relaxed">
        <li>Open <b>Shortcuts</b>, go to <b>Automation</b> and tap <b>+</b>.</li>
        <li>Choose <b>Arrive</b>, pick the place (home, the office) and choose <b>Run Immediately</b>.</li>
        <li>Add <b>Get Current Location</b>.</li>
        <li>Add <b>Text</b>. Type <b>Arrived</b> and a space. Add <i>Current Location</i>, tap it and choose <b>Latitude</b>. Type a comma, then add <i>Current Location</i> again and choose <b>Longitude</b>.</li>
        <li>Add <b>Send Message</b>, with <i>Text</i> as the message and <b>{line}</b> as the recipient. Turn off <b>Show When Run</b>.</li>
        <li>Make one more the same way with <b>Leave</b>, and start its text with <b>Left</b>.</li>
      </ol>
      <p className="mt-6 text-sm text-ink-soft">For where you parked, make one with <b>CarPlay</b> or your car's <b>Bluetooth</b>, set to when it disconnects, and start its text with <b>Parked</b>. Impulse keeps these quietly and only speaks up for a reminder you asked for.</p>
    </AuthShell>
  )
}
