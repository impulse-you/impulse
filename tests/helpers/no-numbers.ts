// Impulse's own addresses (the WhatsApp number, the Telegram bot, the Messages line) are asked of the providers
// when a page, /api/me or /api/config needs them. With the .env's real keys that would reach WhatsApp, Telegram
// and Linq, so a test that imports this knows none of them, unless it stands in for one itself.
// Import it after ./testdb.ts, which must come first.
import { providers } from '../../src/gateway/numbers.ts'

Object.assign(providers, { whatsapp: async () => undefined, telegram: async () => undefined, imessage: async () => undefined })
