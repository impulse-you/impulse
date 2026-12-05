// Where a chat lives in the app: Impulse's own at /chat, any other at /chat/<id>. One rule for every way a chat is
// opened (a row on the list, a search result, Contact info, a starred message, the voice note bar), for navigate()
// and for <Link> alike. A voice note playing with no chat named goes to Impulse's, as the bar did before.
export const chatRoute = (thread: string | undefined) => (thread === 'impulse' || !thread ? ({ to: '/chat' } as const) : ({ to: '/chat/$id', params: { id: thread } } as const))
