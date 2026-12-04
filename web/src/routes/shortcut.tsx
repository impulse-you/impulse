// The iPhone Action Button shortcut (R2.9): press, speak, sent.
import { AuthShell, useMe } from '@/components/shell'
import { useTitle } from '@/lib/page'

export function Shortcut() {
  useTitle('Action Button')
  const me = useMe()
  const line = me.data?.numbers.imessage ?? 'your Impulse number'
  return (
    <AuthShell title="Talk to Impulse with one press" subtitle="On an iPhone with an Action Button, press, speak, and it's sent.">
      <ol className="list-decimal space-y-3 pl-5 text-[15px] leading-relaxed">
        <li>Open <b>Shortcuts</b> and tap <b>+</b> to make a new shortcut.</li>
        <li>Add <b>Dictate Text</b>. Set it to stop after a short pause.</li>
        <li>Add <b>Send Message</b>: message is <i>Dictated Text</i>, recipient is <b>{line}</b>. Turn off <b>Show When Run</b>.</li>
        <li>Name it "Impulse".</li>
        <li>Go to <b>Settings → Action Button</b>, choose <b>Shortcut</b>, and pick "Impulse".</li>
      </ol>
      <p className="mt-6 text-sm text-ink-soft">No Action Button? Add the shortcut to your Home Screen or ask Siri to run "Impulse".</p>
    </AuthShell>
  )
}
