// The words a search for what is remembered goes by. Spoken requests open with filler ("hey so I was just
// thinking, like"), and only so many words are searched, so the common ones are dropped first: otherwise the
// filler used up the search and the words that mattered, said last, were never looked for.

/** Words too common to say what a note is about. Only English; any other language is searched word for word. */
const COMMON = new Set([
  'the', 'and', 'for', 'you', 'your', 'are', 'was', 'were', 'with', 'that', 'this', 'these', 'those', 'have', 'has', 'had',
  'can', 'could', 'would', 'should', 'will', 'just', 'please', 'what', 'when', 'where', 'which', 'who', 'how', 'why',
  'want', 'wanna', 'gonna', 'like', 'get', 'got', 'some', 'any', 'about', 'from', 'into', 'them', 'they', 'their', 'there',
  'then', 'than', 'its', 'not', 'but', 'all', 'out', 'now', 'also', 'okay', 'yeah', 'yes', 'hey', 'hello', 'umm', 'hmm',
  'know', 'mean', 'actually', 'really', 'thing', 'things', 'something', 'anything', 'one', 'need', 'let', 'lets', 'maybe',
  'think', 'thinking', 'don', 'didn', 'doesn', 'isn', 'over', 'here', 'our', 'ours', 'him', 'her', 'his', 'she',
  'did', 'does', 'doing', 'been', 'being', 'very', 'much', 'many', 'more', 'too', 'tell', 'remind', 'again', 'still',
])

/** At most this many words are searched for. */
const MOST = 24

/** The distinct words of a query worth searching for: three letters or more, common ones left out, in order. */
export function queryWords(query: string): string[] {
  // Marks count as part of a word: Hindi vowel signs are marks, and without them a Hindi word fell apart.
  const all = query.toLowerCase().match(/[\p{L}\p{M}\p{N}]{3,}/gu) ?? []
  return [...new Set(all)].filter((w) => !COMMON.has(w)).slice(0, MOST)
}
