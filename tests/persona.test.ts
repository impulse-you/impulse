// Impulse speaks of itself as it sounds (R12.7): the voice in use decides whether it is a man or a woman, on
// calls, in chat and in voice notes, and changing the voice changes all of it.
import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { genderLine, genderOf, geminiVoice, noteVoice, openaiVoice, persona, selfLine } from '../src/voice/persona.ts'

const ENV = ['IMPULSE_VOICE_ENGINE', 'IMPULSE_GEMINI_VOICE', 'IMPULSE_VOICE', 'IMPULSE_NOTE_VOICE', 'IMPULSE_VOICE_GENDER']
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]))
const set = (v: Record<string, string>) => {
  for (const k of ENV) delete process.env[k]
  Object.assign(process.env, v)
}
afterEach(() => {
  for (const k of ENV) (saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]))
})

test('every voice Impulse can be given is known as a man\'s or a woman\'s', () => {
  // Gemini Live's thirty, as Google's table lists them.
  const women = ['Achernar', 'Aoede', 'Autonoe', 'Callirrhoe', 'Despina', 'Erinome', 'Gacrux', 'Kore', 'Laomedeia', 'Leda', 'Pulcherrima', 'Sulafat', 'Vindemiatrix', 'Zephyr']
  const men = ['Achird', 'Algenib', 'Algieba', 'Alnilam', 'Charon', 'Enceladus', 'Fenrir', 'Iapetus', 'Orus', 'Puck', 'Rasalgethi', 'Sadachbia', 'Sadaltager', 'Schedar', 'Umbriel', 'Zubenelgenubi']
  assert.equal(women.length + men.length, 30)
  for (const v of women) assert.equal(genderOf(v), 'female', v)
  for (const v of men) assert.equal(genderOf(v), 'male', v)
  // OpenAI's, for calls and voice notes.
  for (const v of ['alloy', 'coral', 'marin', 'nova', 'sage', 'shimmer']) assert.equal(genderOf(v), 'female', v)
  for (const v of ['ash', 'ballad', 'cedar', 'echo', 'fable', 'onyx', 'verse']) assert.equal(genderOf(v), 'male', v)
  assert.equal(genderOf(' CHARON '), 'male', 'however it is typed')
  assert.equal(genderOf('some-new-voice'), undefined, 'a voice that is not listed is never guessed at')
})

test('the voices Impulse ships with are listed, so a default can never be changed to one whose gender is unknown', () => {
  for (const engine of ['gemini', 'openai']) {
    set({ IMPULSE_VOICE_ENGINE: engine })
    assert.ok(persona(), `${engine}: the default call voice`)
    assert.ok(genderOf(openaiVoice()), `${engine}: the OpenAI voice`)
    assert.ok(genderOf(noteVoice()), `${engine}: the voice-note voice`)
  }
  set({})
  assert.ok(genderOf(geminiVoice()))
})

test('change the voice and Impulse changes with it: its words on a call, its other voices, and how it writes in chat', () => {
  // As production runs today: Gemini's Charon, a man's voice.
  set({ IMPULSE_VOICE_ENGINE: 'gemini', IMPULSE_GEMINI_VOICE: 'Charon' })
  assert.equal(persona(), 'male')
  assert.match(genderLine(geminiVoice()), /^\n- Your voice on this call is a man's\. Wherever a language marks the speaker's own gender, speak of yourself as a man: in Hindi "main bhej dunga" and "main aaya tha", never "dungi" or "aayi thi"/)
  assert.equal(openaiVoice(), 'cedar', 'the stand-in when Gemini cannot start is a man\'s voice too')
  assert.equal(noteVoice(), 'ash', 'and so is the one that reads voice notes')
  assert.match(selfLine(), /^On calls and in voice notes your voice is a man's\..*Write of yourself the same way in chat, even where your earlier messages were worded otherwise\.$/)

  // Switch to a woman's voice: nothing else needs setting.
  set({ IMPULSE_VOICE_ENGINE: 'gemini', IMPULSE_GEMINI_VOICE: 'Kore' })
  assert.equal(persona(), 'female')
  assert.match(genderLine(geminiVoice()), /is a woman's\..*speak of yourself as a woman: in Hindi "main bhej dungi" and "main aayi thi", never "dunga" or "aaya tha"/)
  assert.deepEqual([openaiVoice(), noteVoice()], ['marin', 'alloy'])
  assert.match(selfLine(), /your voice is a woman's/)

  // On OpenAI's engine the same holds.
  set({ IMPULSE_VOICE: 'cedar' })
  assert.deepEqual([persona(), noteVoice()], ['male', 'ash'])
  set({})
  assert.deepEqual([persona(), openaiVoice(), noteVoice()], ['female', 'marin', 'alloy'], 'OpenAI\'s default, marin, is a woman\'s voice')
})

test('a call is always told the gender of the voice it is actually spoken in', () => {
  // The call voice was set by hand to one that differs from who Impulse otherwise is: the words follow the voice.
  set({ IMPULSE_VOICE_ENGINE: 'gemini', IMPULSE_GEMINI_VOICE: 'Charon', IMPULSE_VOICE: 'marin' })
  assert.match(genderLine(openaiVoice()), /is a woman's/)
  assert.match(genderLine(geminiVoice()), /is a man's/)
})

test('a voice that is not listed: no gender is guessed, and one can be set by hand', () => {
  set({ IMPULSE_VOICE_ENGINE: 'gemini', IMPULSE_GEMINI_VOICE: 'Brand-New' })
  assert.equal(persona(), undefined)
  assert.equal(selfLine(), '')
  assert.match(genderLine('Brand-New'), /^\n- Wherever a language marks the speaker's own gender, choose words that do not show it when you can, and never switch between a man's and a woman's forms\.$/)
  set({ IMPULSE_VOICE_ENGINE: 'gemini', IMPULSE_GEMINI_VOICE: 'Brand-New', IMPULSE_VOICE_GENDER: 'male' })
  assert.equal(persona(), 'male')
  assert.match(genderLine('Brand-New'), /is a man's/)
  assert.equal(openaiVoice(), 'cedar')
})
