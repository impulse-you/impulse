// What the scripted person of a scenario takes as a question to say yes to. Looked for sentence by sentence and
// as whole words: a list of words found anywhere in a message, with a question mark anywhere in it, also found
// "ok to" inside "book to" and "confirm" inside "confirmed", and answered yes to things nobody had asked.

// How Impulse asks for a go-ahead. Each is a whole word or phrase.
const ASKS = /\b(shall i|should i|can i|may i|okay to|ok to|are you ok|go ahead|going ahead|want me to|confirm|do you want|work for you)\b/i
// A question that offers a choice, which a yes does not answer.
const CHOICE = /^(which|what|who|whom|when|where|how)\b|\bwhich\b/i

/** Whether one of the sentences of `text` asks the person for their go-ahead. */
export function asksForYes(text: string): boolean {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .some((s) => s.endsWith('?') && ASKS.test(s) && !CHOICE.test(s))
}
