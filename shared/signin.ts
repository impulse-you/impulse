// The words of signing in and of the profile form that the web client (web/src/routes/signin.tsx, profile.tsx) and
// the Android app (mobile/) both show. The line about texts is the consent a phone carrier asks to see, so it
// must read the same wherever a person gives their number.

/** What a number with no account is told while Impulse takes no new sign-ups (src/web/admit.ts newAccountsOpen). */
export const SIGNUP_CLOSED = "Impulse isn't taking new sign-ups right now. Please check back soon."

export const PHONE_HINT = "Enter your phone number and we'll send you a code."
export const BAD_PHONE = 'Enter a valid phone number.'

/** The pages on Impulse's site that the consent line links to, in the order it names them. */
export const LEGAL_LINKS = [
  { label: 'Terms of Service', path: '/terms' },
  { label: 'SMS Terms', path: '/sms-terms' },
  { label: 'Privacy Policy', path: '/privacy' },
] as const
export const LEGAL_LEAD = 'By continuing you agree to our '
export const LEGAL_TAIL = ', and to receive texts from Impulse, including sign-in codes, a welcome message and replies to your requests. Message frequency varies. Message and data rates may apply. Reply STOP to opt out, HELP for help.'

/** The profile form's choices for gender, as the server stores them (src/web/auth.ts saveProfile). */
export const GENDERS = [
  { value: 'female', label: 'Female' },
  { value: 'male', label: 'Male' },
  { value: 'non_binary', label: 'Non-binary' },
  { value: 'unspecified', label: 'Prefer not to say' },
] as const
export const AGE_HINT = 'You must be 18 or over to use Impulse.'
