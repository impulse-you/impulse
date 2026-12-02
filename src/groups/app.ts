// Group chats in the Impulse app (step 6 of issue #172).

/** Who in an app group should be alerted about a new message, and the title their notification carries. */
export async function groupAudience(_groupId: string): Promise<Array<{ userId: string; title: string }>> {
  return []
}
