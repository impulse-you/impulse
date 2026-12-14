// Stand-ins for libraries that exist only on a phone, so the tests can load the modules that use them. A test that
// exercises one of these replaces the stand-in with its own (jest.mock in the test).
jest.mock('expo-contacts', () => ({ ContactField: {}, Contact: { getAllDetails: jest.fn(async () => []) }, getPermissionsAsync: jest.fn(async () => ({ granted: false, canAskAgain: false })), requestPermissionsAsync: jest.fn(async () => ({ granted: false, canAskAgain: false })) }))
jest.mock('expo-calendar/legacy', () => ({ EntityTypes: { EVENT: 'event' }, getCalendarPermissionsAsync: jest.fn(async () => ({ granted: false, canAskAgain: false })), requestCalendarPermissionsAsync: jest.fn(), getCalendarsAsync: jest.fn(async () => []), getEventsAsync: jest.fn(async () => []), createEventAsync: jest.fn(), deleteEventAsync: jest.fn(), getDefaultCalendarAsync: jest.fn() }))
jest.mock('expo-auth-session', () => ({ AuthRequest: jest.fn(), exchangeCodeAsync: jest.fn(), refreshAsync: jest.fn(), revokeAsync: jest.fn() }))
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(async () => true) }))
jest.mock('expo-secure-store', () => {
  const kept = new Map<string, string>()
  return { getItemAsync: jest.fn(async (k: string) => kept.get(k) ?? null), setItemAsync: jest.fn(async (k: string, v: string) => void kept.set(k, v)), deleteItemAsync: jest.fn(async (k: string) => void kept.delete(k)) }
})
jest.mock('expo-sharing', () => ({ isAvailableAsync: jest.fn(async () => false), shareAsync: jest.fn() }))
