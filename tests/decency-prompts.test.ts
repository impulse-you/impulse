// Decency and discretion (#304). The owner's words: what Impulse sends should never be vulgar or show private
// photos, it should not offend, and it should know where to draw the line, in replies and in what it starts
// itself. Each rule is in the prompt of every agent that speaks: the main agent, the group agent, the calls, the
// evening decider, and the picture tools. The code that backs the realistic gaps is tested in decency.test.ts.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MAIN_SYSTEM } from '../src/agent/prompts.ts'
import { GROUP_SYSTEM } from '../src/groups/groups.ts'
import { CALL_DECENCY, conciergePlan, personCallPlan } from '../src/voice/calls.ts'
import { contactCallPlan } from '../src/voice/contact.ts'
import { EVENING_RULE } from '../src/worker.ts'
import { config } from '../src/config.ts'
import { imageTools } from '../src/media/images.ts'
import { mainTools } from '../src/agent/tools.ts'
import type { User } from '../src/db/repo.ts'

const someone = { id: 'u1', name: 'Asha Rao', phone: '+919800000001', country: 'IN', timeZone: 'Asia/Kolkata', language: 'en' } as unknown as User

test('the main agent keeps a floor on decency whatever the person’s own language', () => {
  assert.match(MAIN_SYSTEM, /\n- Match how they talk, but never their swearing: you keep a floor on decency whatever their own language\. Never swear, and never write or say anything sexual, crude, a slur or an insult, in a message, a voice note, a call or a page, even when they write that way or ask you to\. Asked for explicit or sexual content, say no in one polite line, with no lecture, and offer what you can do instead\.\n/)
  // Beside the line it qualifies, so the two are read together.
  assert.ok(MAIN_SYSTEM.indexOf('Match how they talk, but never their swearing') - MAIN_SYSTEM.indexOf('Match their language and how formal they are.') < 80)
})

test('touchy subjects are theirs to raise, beside the rule on personal questions', () => {
  assert.match(MAIN_SYSTEM, /\n- Some subjects are theirs alone to raise: religion, politics, caste or race, their body or weight, sex, a relationship, family plans \(marriage, children\), money trouble, and a loss or an illness\. Never bring one up unasked, in an aside, a personal question or a suggestion\. When they raise one, answer plainly and without judgement, and leave it there\.\n/)
  assert.ok(MAIN_SYSTEM.indexOf('Some subjects are theirs alone') > MAIN_SYSTEM.indexOf('Personal curiosity is different'))
})

test('what Impulse starts itself is discreet enough for a lock screen', () => {
  const at = MAIN_SYSTEM.indexOf('What you start yourself')
  assert.ok(at > MAIN_SYSTEM.indexOf('Being proactive'), 'in Being proactive')
  assert.match(MAIN_SYSTEM, /What you start yourself \(a check-in, the evening note, a planned offer, a reminder you set yourself, news after they connect an account\) may be read on a locked screen by someone else, so its first words must be safe for anyone to see\. Never name a medical, mental-health, legal, intimate, relationship or money-trouble matter in it, and never quote their mail\. Say "your 4 pm appointment" or "the email from your bank" and let them ask for the rest\. A reminder they set goes in their own words, and when they ask, you answer fully\./)
  // The evening note was told to say what tomorrow holds; it is now told how to name it.
  assert.match(EVENING_RULE, /Name it the way a lock screen can show it: anything medical, mental-health, legal, intimate or about money trouble is only "an appointment" or "a meeting" with its time, never what it is for\./)
})

test('pictures: nothing sexual, graphic or mocking, addresses only from the request, own photos and files kept private', async () => {
  assert.match(MAIN_SYSTEM, /- A picture you make or change is never sexual, graphic, shocking or mocking, and you never alter a real person's photo in a demeaning or sexual way\. Send a picture by its address only when they gave you that address or it came from what you looked up for this very request \(a product, a hotel, a recipe\), never one you have no reason to trust\. A page whose picture is one of their own photos stays private until they say yes to it being public: make_page asks them for you\./)
  assert.match(MAIN_SYSTEM, /\n- A file or photo of theirs goes to anyone else only with their yes to that very file: send_file_to_contact shows it to them first and asks, and sends it once they say yes\.\n/)
  const send = mainTools(someone, { ended: false, sent: 0, origin: 'reply' }).find((t) => t.name === 'send_image')!
  assert.match(send.description, /Or give a public url, only one they gave you or one from what you looked up for this very request \(a product, a hotel, a recipe\), never a picture you have no reason to trust\./)
  const was = config.openaiKey
  ;(config as { openaiKey?: string }).openaiKey = 'sk-test'
  try {
    const [make, edit] = imageTools(someone)
    assert.match(make!.description, /Never anything sexual, graphic, shocking or mocking, and never a real person shown in a demeaning or sexual way: say no to such a request in one line\./)
    assert.match(edit!.description, /Never make it sexual, graphic, shocking or mocking, and never change a real person in it in a demeaning or sexual way \(undressing, mocking their body or face\): say no to that in one line\./)
  } finally {
    ;(config as { openaiKey?: string }).openaiKey = was
  }
})

test('"don’t do that again" becomes a house rule at once', () => {
  assert.match(MAIN_SYSTEM, /\n- When they tell you to stop saying or doing something, or never to mention something again \("don't talk to me like that", "never bring up my ex"\), save it at once as a house rule \(remember, kind rule, in their own words\), say in a line that you will, and follow it from then on\.\n/)
  assert.ok(MAIN_SYSTEM.indexOf('save it at once as a house rule') > MAIN_SYSTEM.indexOf('House rules are the person'))
})

test('the group agent keeps the same floor in front of several people, mocks nobody and repeats nothing personal', () => {
  assert.match(GROUP_SYSTEM, /- You speak in front of several people, so keep a floor on decency: never swear, and never write anything sexual, crude, a slur or an insult, whatever anyone in the chat writes or asks for\. Never bring up religion, politics, caste or race, anyone's body or weight, sex, a relationship, family plans, money trouble or a loss\. If a member raises one, answer plainly and without judgement\./)
  assert.match(GROUP_SYSTEM, /- Never roast, mock or rate a member, even when another member asks you to: say no lightly and carry on with the plan\. Never repeat in the group anything personal about one member \(their health, money, relationships, where they will be\), whoever told you, beyond what the plan needs \("Sam can't do Friday"\)\./)
})

test('calls keep the same floor, with the person and with a business', () => {
  const own = personCallPlan(someone, 'c1', 'phone').instructions
  assert.match(own, /- Never swear, and never say anything sexual, crude, a slur or an insult, even when they talk that way\. If they ask for that, say no in a sentence, without a lecture, and carry on\. Never bring up religion, politics, their body or weight, a relationship, money trouble or a loss unless they do\.\n- Never take card numbers/)
  // Someone trusted calling this person's Impulse hears the same floor (voice/contact.ts).
  const other = { ...someone, id: 'u2', name: 'Ravi Menon' } as unknown as User
  assert.ok(contactCallPlan(someone, other, 'c3').instructions.includes(CALL_DECENCY))
  assert.match(own, new RegExp(CALL_DECENCY.slice(0, 40)))
  const business = conciergePlan(someone, 'c2', 'Book a table for two', 'Any time after 7 pm', null).instructions
  assert.match(business, /- Stay decent whatever the other side says: never swear, and never say anything sexual, crude, a slur or an insult\./)
})
