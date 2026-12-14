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

/**
 * What a request can be about, and the words that mark a note on the same subject. "Book dinner Friday" shares
 * no word with "Is vegetarian" or with "Swiggy order on 2 Nov", so overlap alone never found them. A small fixed
 * table, matched on word starts. It is English only: a request in another language still finds notes by its own
 * words, and what is known about the person is shown whatever the request says (see recall.ts).
 */
const TOPICS: Array<{ asks: string[]; about: string[] }> = [
  // Eating out, ordering in, groceries.
  {
    asks: ['dinner', 'lunch', 'breakfast', 'brunch', 'restaurant', 'table', 'eat', 'food', 'meal', 'cafe', 'coffee', 'drinks', 'swiggy', 'zomato', 'grocer', 'blinkit', 'zepto', 'instamart', 'cook', 'recipe', 'cake', 'pizza', 'takeaway', 'takeout', 'snack'],
    about: ['vegetarian', 'vegan', 'jain', 'halal', 'kosher', 'allerg', 'diet', 'gluten', 'lactose', 'dairy', 'peanut', 'nuts', 'spic', 'cuisine', 'restaurant', 'food', 'eat', 'dish', 'swiggy', 'zomato', 'blinkit', 'zepto', 'table', 'dinner', 'lunch', 'breakfast', 'coffee', 'drink', 'alcohol', 'wine', 'beer'],
  },
  // Trips, stays and getting about.
  {
    asks: ['flight', 'fly', 'trip', 'travel', 'hotel', 'stay', 'airbnb', 'airport', 'train', 'bus', 'cab', 'taxi', 'uber', 'ola', 'rapido', 'ride', 'holiday', 'vacation', 'visa', 'passport', 'checkin', 'boarding', 'ticket'],
    about: ['flight', 'airline', 'seat', 'aisle', 'window', 'hotel', 'room', 'airport', 'train', 'cab', 'taxi', 'uber', 'ola', 'rapido', 'ride', 'trip', 'travel', 'passport', 'visa', 'frequent', 'loyalty', 'lounge', 'indigo', 'vistara', 'pnr', 'itinerar', 'boarding'],
  },
  // Shopping, clothes and gifts.
  {
    asks: ['buy', 'order', 'shop', 'gift', 'present', 'clothes', 'shirt', 'shoe', 'dress', 'jeans', 'kurta', 'size', 'amazon', 'flipkart', 'myntra'],
    about: ['size', 'shoe', 'shirt', 'dress', 'jeans', 'kurta', 'fit', 'brand', 'colour', 'color', 'gift', 'order', 'delivered', 'amazon', 'flipkart', 'myntra', 'address'],
  },
  // Health.
  {
    asks: ['doctor', 'dentist', 'clinic', 'hospital', 'medicine', 'pharmacy', 'health', 'sick', 'fever', 'pain', 'checkup', 'gym', 'workout'],
    about: ['doctor', 'dentist', 'clinic', 'hospital', 'appointment', 'medic', 'pharmacy', 'allerg', 'health', 'condition', 'blood', 'gym', 'insurance'],
  },
  // Bills and money.
  {
    asks: ['pay', 'bill', 'rent', 'renew', 'subscription', 'invoice', 'emi', 'loan', 'bank', 'upi', 'refund'],
    about: ['bill', 'rent', 'renew', 'subscription', 'invoice', 'due', 'emi', 'loan', 'card', 'bank', 'upi', 'refund', 'paid', 'payment'],
  },
  // Meetings and plans.
  {
    asks: ['meeting', 'meet', 'call', 'schedule', 'calendar', 'free', 'busy', 'weekend', 'tonight', 'plan', 'event'],
    about: ['meeting', 'calendar', 'call', 'appointment', 'event', 'weekend', 'morning', 'evening', 'office', 'hours'],
  },
  // The people in their life.
  {
    asks: ['wife', 'husband', 'partner', 'mom', 'mum', 'mother', 'dad', 'father', 'son', 'daughter', 'kid', 'child', 'brother', 'sister', 'friend', 'family', 'birthday', 'anniversary', 'party'],
    about: ['wife', 'husband', 'partner', 'mom', 'mum', 'mother', 'dad', 'father', 'son', 'daughter', 'kid', 'child', 'brother', 'sister', 'friend', 'family', 'birthday', 'anniversary', 'born'],
  },
]

/** The word starts that mark a note on any subject the query is about (none when it touches none). */
export function topicWords(query: string): string[] {
  const words = queryWords(query)
  const touched = TOPICS.filter((t) => words.some((w) => t.asks.some((a) => w.startsWith(a))))
  return [...new Set(touched.flatMap((t) => t.about))]
}
