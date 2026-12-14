// Connecting an account (Google, GitHub) from the app: the sign-in happens on the phone (local/connect), and the
// Connectors screen asks again what is connected when it is done.
import { connect } from '@/local/connect/accounts'

export async function connectAccount(provider: string): Promise<void> {
  await connect(provider)
}
