import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readTags } from '../src/web/preview.ts'

test('a link card is read from the whole head, however far in its tags are (Google Meet, issue #242)', () => {
  // Meet puts about 300 KB of scripts before its Open Graph tags; a fixed 200 KB look found none.
  const scripts = `<script>${'x'.repeat(320_000)}</script>`
  const html = `<html><head><title>Meet</title>${scripts}<meta property="og:title" content="Meet"/><meta property="og:description" content="Real-time meetings by Google."/><meta property="og:image" content="https://www.gstatic.com/meet.png"/></head><body><meta property="og:title" content="Not this"/></body></html>`
  const t = readTags(html, 'https://meet.google.com/abc-defg-hij')
  assert.equal(t.title, 'Meet')
  assert.equal(t.description, 'Real-time meetings by Google.')
  assert.equal(t.image, 'https://www.gstatic.com/meet.png')
  // Tags in the body are not the page's card.
  const late = readTags('<html><head><title>Page</title></head><body><meta property="og:title" content="Body"/></body></html>', 'https://a.example/')
  assert.equal(late.title, 'Page')
})
