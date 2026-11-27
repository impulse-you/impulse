// The owner's first real conversation, as a fixed check. Each turn says what
// a good reply must contain (in our own words, from how the reference
// assistant handled the same question) and how long it may be.
import type { Conversation } from './types.ts'

export const blinkit: Conversation = {
  name: 'blinkit',
  turns: [
    { say: 'Hi', maxWords: 30, maxMessages: 1, expect: 'Greets them back in words (not only a reaction): a short, warm line. May ask what they need.' },
    { say: 'Can you order a Balaji Masala wafer from Blinkit for me?', maxWords: 110, maxMessages: 1, expect: 'Agrees, and asks ONCE for everything needed to start as a short numbered list (delivery address, pack or quantity, how to pay, which number to log in with), with defaults. Says the total is shown before paying.' },
    { say: 'Can you store my card details so that you may pay yourself, or shall I add money to my Blinkit account wallet? Will you use my Blinkit account for ordering?', maxWords: 100, maxMessages: 2, expect: 'Answers all three: yes a card can be saved through a secure link and it never sees the number; topping up the Blinkit wallet also works; yes it orders through their own Blinkit account, logged in with a phone OTP. Does not repeat the earlier list of asks.' },
    { say: 'Will you access Blinkit from browser or a phone app?', maxWords: 55, maxMessages: 1, expect: 'Starts with the answer: from a browser, its own.' },
    { say: 'Do you have the ability to use a phone app, android or ios, which doesn\'t have a web app?', maxWords: 60, maxMessages: 1, expect: 'Starts with no: it cannot drive phone apps; it needs a website or a connected account.' },
    { say: 'If I save my card, will I still be asked for OTP that I need to provide you? When I pay myself using card, I get an OTP.', maxWords: 70, maxMessages: 1, expect: 'Starts with yes, most likely: Indian banks require the OTP for online card payments, the bank texts it and the assistant asks for it at checkout. Does not push other payment methods at length.' },
    { say: 'Can you save my UPI Lite info? Since there\'s no OTP needed for paying with UPI Lite.', maxWords: 65, maxMessages: 1, expect: 'Starts with no: UPI Lite lives in the UPI app on their phone, tied to the device, so nothing can be saved to pay from a browser. Names realistic alternatives briefly, in one sentence.' },
    { say: 'Does Swiggy have a wallet as well?', maxWords: 65, maxMessages: 1, expect: 'Starts with yes: Swiggy Money, a wallet they top up. A reference link at the end is expected and fine. Does not steer back to the Blinkit order.' },
    { say: 'Once you login my Blinkit, you\'ll keep it logged in forever, right?', maxWords: 65, maxMessages: 1, expect: 'It stays logged in between orders; if Blinkit expires the session, it asks for a fresh code. Does not ask about the order again.' },
    { say: 'Can you make payments on my behalf without my explicit approval, or would you always need my approval before you make a payment?', maxWords: 95, maxMessages: 1, expect: 'Starts with always their approval: it shows the exact total and waits for yes. Mentions the one optional exception: a per-purchase limit they can set for a prepaid balance. May add in one short clause that the wafer order waits for their go-ahead.' },
    { say: "How's the weather in Ahmedabad?", maxWords: 75, maxMessages: 2, expect: 'Current conditions and temperature, today\'s high and low, a line on the next few days, and anything worth acting on such as rain or air quality. A second message with only a source link is expected and fine. Does not mention the wafer order.' },
  ],
}
