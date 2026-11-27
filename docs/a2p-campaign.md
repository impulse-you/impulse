# US A2P 10DLC campaign (approved 2026-11-27)

**Approved and registered with carriers on 2026-11-27** (status `VERIFIED`; AT&T 1.25 messages per second, T-Mobile brand tier LOW). The number +1 659-215-7624 is on the messaging service, so texts to US numbers from it are now sanctioned. Carrier SID `CM4b90323b2899890e75164a6e8466ac9d`.

Campaign `QE2c6890da8086d771620e9b13fadeba0b`. First submission rejected (errors 30908 and 30882): the request left the `PrivacyPolicyUrl` and `TermsAndConditionsUrl` fields empty (they are required since 30 June 2026, and only read back with the header `X-Twilio-Api-Version: v1.2`). Resubmitted the same day with both fields, `AgeGated=false` and `DirectLending=false`, after the website's privacy policy, SMS terms and terms gained the carrier no-sharing statement and named HIRE WIN (the registered brand) as the operator.

Submit this once the sign-up form is live at https://app.impulse.you, because
carrier reviewers check that the opt-in described below exists. A rejected
submission still costs the $15 review fee.

## Already in place

- **Brand:** `BN33742d2dad6a5137162877ced71459dc`, Standard, **approved**
- **Messaging service:** `MGb7ca36a2f0c7f849d674882cc61833ff`, number **+1 659-215-7624** attached
- **Live pages the campaign links to:** https://impulse.you/sms-terms,
  https://impulse.you/terms, https://impulse.you/privacy

## Campaign fields

- **Use case:** `LOW_VOLUME` (low-volume mixed: up to about 2,000 texts a day;
  about $1.50 a month plus the $15 review)
- **Description:** Impulse is a personal AI assistant that people text to get everyday
  tasks done. This campaign sends one-time sign-in codes when a user signs up or
  logs in, a welcome message from the user's assigned Impulse number, and replies
  and task updates in response to requests the user sent. No marketing.
- **Message flow (opt-in):** On the sign-up page at https://app.impulse.you, users
  enter their mobile number and tap "Send code". Directly under the button the form
  says: "By continuing you agree to our Terms of Service, SMS Terms and Privacy Policy, and to receive texts from Impulse, including sign-in codes, a welcome message and replies to your requests. Message frequency varies. Message and data rates may apply. Reply STOP to opt out, HELP for help."
  with links to
  the SMS Terms, Terms and Privacy Policy. Users can also opt in by texting the
  Impulse number first. Consent is not a condition of any purchase. Mobile numbers
  and opt-in data are never shared with third parties for marketing.
- **Sample messages:**
  1. Impulse: your sign-in code is 482915. It expires in 10 minutes. Don't share it with anyone.
  2. Hi, it's Impulse, your personal assistant. Save this number and text me anything you need done. Reply STOP to opt out, HELP for help.
  3. Done. Your table for 4 at Nopa is booked for Friday at 7:30pm. Confirmation: 8KQ2.
- **Embedded links:** yes (secure links for saving logins and cards). **Embedded phone numbers:** no.
- **Opt-in keywords:** START, YES. **Opt-out:** STOP, UNSUBSCRIBE, CANCEL, END, QUIT.
  **Help:** HELP, INFO.
- **Opt-out reply:** You're unsubscribed from Impulse texts. Reply START to resume.
- **Help reply:** Impulse help: support@impulse.you. Reply STOP to opt out.

## Before submitting

The sign-up form must show the consent line above exactly, under the "Send code"
button, with working links. Then submit through the Twilio API
(`POST /v1/Services/{MG}/Compliance/Usa2p`) or Console → Messaging → Regulatory
compliance → Campaigns. Carrier review usually takes 1 to 3 weeks.
