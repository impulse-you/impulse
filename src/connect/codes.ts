// A bank's code for a payment is the person's to give. Impulse asks them for it in chat when the bank's page
// asks (task.ts ask_bank_code), and never takes it from their mail on its own: a code that pays is a yes, and
// only they can give it. A sign-in code is different, and is still read from the inbox to sign in for them.

// What a mail about paying says: a transaction, a card, a payment check, or an amount of money.
const PAYMENT = /\b(transaction|payment|purchase|spent|debited|charged|card ending|debit card|credit card|3-?d ?secure|verified by visa|securecode|safekey|net ?banking)\b|\b(INR|USD|EUR|GBP|AUD|CAD|Rs\.?)\s?\d|[₹$€£]\s?\d/i
// A code beside the words that name it: "482911 is your OTP", "code: 482911", "your one-time password is 482911".
// "Password" counts only as a one-time one: a mail about a changed password has other numbers beside that word.
const CODE = /\b(\d{4,8})\b(?=[^\d]{0,80}(code|otp|verif|expire|valid|one[- ]time password))|(?:code|otp|pin|one[- ]time password)[^\d]{0,30}(\d{4,8})\b/gi

// What a code for paying is called. An order mail has numbers beside "code" or "valid" too (a delivery code, a
// card's last four), and those stay readable.
const OTP = /\b(otp|one[- ]time (password|passcode|code|pin)|passcode|verification code|security code|secure code|authentication code)\b/i

/** Whether a mail carries a bank's code for a payment: it is about paying, and it gives a one-time code. */
export const aboutPayment = (text: string) => PAYMENT.test(text) && OTP.test(text)

/** The first code in a text, if it has one. */
export function codeIn(text: string): string | undefined {
  const m = new RegExp(CODE.source, 'i').exec(text)
  return m?.[1] ?? m?.[3]
}

/**
 * A mail's text with any code hidden, when the mail (its text, or `about`, its subject) is about a payment and gives
 * a one-time code. Every number of four to eight digits standing alone is hidden there, not only the one beside the
 * word that names it: banks put the amount, the shop or the card between the two ("your OTP for INR 1,250.00 at
 * QUICKMART is 482911"), and a rule that looks for the code beside its name lets those through. An amount with its
 * separators stays readable. A card's last four or a year is hidden with the code, which costs nothing in such a mail.
 */
export function hideBankCodes(text: string, about = ''): string {
  if (!aboutPayment(`${about} ${text}`)) return text
  return text.replace(/(?<![\d.,])\d{4,8}(?!\d|[.,]\d)/g, '[a bank code, which only the person gives]')
}
