# Working on the Impulse app (Android and iPhone)

The rules in the repository's `AGENTS.md` hold here too. These are the ones that are particular to the app.

## What it is

- **A React Native app built with Expo, for Android and the iPhone, from one code base** (issue #392). A difference
  between the two lives where the platform matters (`src/call/route.ts` for a call's sound, `src/lib/notify.ts` for
  notifications), as a small rule that is tested, never as a fork of a screen. `docs/ios.md` says what is particular
  to the iPhone. It talks to the same server as the web client, through the
  same JSON routes, with its session sent as a bearer token.
- **Its chat follows Instinct's Android app, in Impulse's own look and words** (issue #348): one conversation as
  home, plain bubbles, round buttons floating on the paper, cards in the chat. It does not copy WhatsApp.
- **What the server, the web client and the app all know lives in `../shared/`** (the conversation's shapes, labels,
  the palette, the sign-in wording). Read it from there with `@shared/...`. Never write a second copy.

## Expo changes with every release

Expo ships breaking changes in each SDK. Before using an Expo or React Native API, read the major version of
`expo` in `package.json` and the matching pages under `https://docs.expo.dev/versions/v<major>.0.0/`. The index at
`https://docs.expo.dev/llms.txt` lists what has moved. Do not write from memory.

## Commands

Run these from `mobile/`.

```bash
npx expo install <package>   # always, never npm install: it picks the version this SDK works with
npx expo start               # the dev server. Scan the code with Expo Go
npm run typecheck
npm test
npx expo-doctor
```

To point the app at a server on this machine: `EXPO_PUBLIC_API_URL=http://<this machine's address>:3100 npx expo start`.

## Rules

- **Expo Go must keep working.** Use only libraries Expo Go carries. Three things cannot work there and are left
  out when the app notices it is in Expo Go: notifications from the server, Impulse links opening the app, and
  calls. A call's sound needs `react-native-audio-api`, which is native: it is loaded only inside
  `src/call/engine.ts`, when a call starts in the app's own build, and never at the top of a file.
- **A screen with a field avoids the keyboard with `react-native-keyboard-controller`'s `KeyboardAvoidingView`**, never
  React Native's own, which moves the field only after the keyboard has moved. A screen that reaches the foot of the
  screen keeps the home bar's room under its field and passes `keyboardVerticalOffset={-insets.bottom}`.
- **Routes live in `src/app/`**, one file a screen. Everything else (parts, rules, helpers) lives outside it.
- **Rules with nothing of the phone in them go in their own modules** (`src/chat/rows.ts`, `src/lib/links.ts`), so
  the tests load them without a phone. A test is written first and watched failing.
- **Nothing of one person's stays for the next.** What is kept on the phone for the signed-in person has a key that
  starts with `person:` and is emptied at sign-out (`src/lib/store.ts`). The session lives in the keystore.
- **The `android/` folder is generated.** Never create or edit it by hand. Native behaviour is set in `app.json`.
- **`node scripts/look.mjs`** takes pictures of the screens in a phone-sized browser with made-up data. It shows
  layout, colours and words. It is not a test on a phone.
