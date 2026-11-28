// Impulse asks Google for the same permissions Instinct does (its consent screen, 28 Nov 2026), and each one
// is used by a tool, because Google refuses verification for permissions an app does not use.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { providers } from '../src/connect/oauth.ts'
import { googleTools } from '../src/connect/google.ts'
import { WATCHED } from '../src/safety/monitor.ts'

const G = 'https://www.googleapis.com/auth/'

test('Google permissions match Instinct exactly, and each has a tool that uses it', () => {
  assert.deepEqual([...providers().google!.scopes].sort(), [
    'openid', 'email', 'profile',
    `${G}gmail.modify`, `${G}gmail.settings.basic`,
    `${G}calendar.events`, `${G}calendar.readonly`,
    `${G}tasks`, `${G}drive`, `${G}documents`, `${G}spreadsheets`, `${G}presentations`, `${G}contacts.readonly`,
  ].sort())
  assert.ok(!providers().google!.scopes.includes(`${G}calendar`), 'events only, not full control of calendars')
  const names = googleTools('u').map((t) => t.name)
  for (const used of ['gmail_search', 'gmail_filter', 'calendar_create', 'calendar_events', 'google_tasks', 'drive_search', 'drive_save', 'drive_share', 'docs_create', 'sheets_append', 'slides_create', 'contacts_search']) {
    assert.ok(names.includes(used), used)
  }
  // Sharing a file and changing how mail is sorted reach other people or change the account: the monitor sees them.
  assert.ok(WATCHED.has('drive_share') && WATCHED.has('gmail_filter'))
})
