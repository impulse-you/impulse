// The connectors Impulse offers (R7), as listed in Settings. A connector is
// available when its app keys are configured; partner connectors in beta
// wait on the partner's approval.
import { config } from '../config.ts'

export interface ConnectorInfo {
  id: string
  name: string
  description: string
  beta: boolean
  available: boolean
}

export function catalog(): ConnectorInfo[] {
  return [
    { id: 'google', name: 'Google Workspace', description: 'Gmail, Calendar, Tasks, Drive, Docs, Sheets, Slides and Contacts', beta: false, available: !!config.google.clientId },
    { id: 'outlook', name: 'Outlook', description: 'Read, search, draft, send and organise mail', beta: false, available: !!config.microsoft.clientId },
    { id: 'linear', name: 'Linear', description: 'Search, create and update issues, and add comments', beta: false, available: !!config.linear.clientId },
    { id: 'notion', name: 'Notion', description: 'Search, read and manage pages and databases', beta: false, available: !!config.notion.clientId },
    { id: 'github', name: 'GitHub', description: 'Repositories, issues, files, pull requests and code search', beta: false, available: !!config.github.clientId },
    { id: 'slack', name: 'Slack', description: 'Read and send messages, reactions, reminders, canvases', beta: false, available: !!config.slack.clientId },
    { id: 'granola', name: 'Granola', description: 'Meeting notes, transcripts and summaries', beta: false, available: !!config.granola.clientId },
    { id: 'shopify', name: 'Shop Pay', description: 'Checkout at Shopify stores', beta: true, available: !!process.env.SHOPIFY_CLIENT_ID && process.env.SHOPIFY_CLIENT_ID !== 'REPLACE_ME' },
    { id: 'stripe_link', name: 'Stripe Link', description: 'Single-use cards for purchases you approve', beta: true, available: !!config.stripe.key },
    { id: '1password', name: '1Password', description: 'Share logins with Impulse, approved one by one', beta: true, available: !!process.env.ONEPASSWORD_CLIENT_ID && process.env.ONEPASSWORD_CLIENT_ID !== 'REPLACE_ME' },
    { id: 'plaid', name: 'Bank accounts', description: 'Balances, spending, investments and debts (read-only)', beta: true, available: !!config.plaid.clientId },
  ]
}
