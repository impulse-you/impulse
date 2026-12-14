# Working on the Impulse app (Android and iPhone)

The rules in the repository's `AGENTS.md` hold here too. These are the ones that are particular to the app.

## What it is

- **Impulse on the phone, with no server.** Install it, let it download its model once, and it works: no account, no
  sign-in, no keys. The model runs on the phone (Gemma through `llama.rn`), everything it keeps is in the phone's
  SQLite, and the browser it works in is a web view on the phone. Nothing the person says leaves the phone, except
  what they ask Impulse to send or look up.
- **A React Native app built with Expo, for Android and the iPhone, from one code base.** A difference between the
  two lives where the platform matters (`src/lib/notify.ts`, `modules/impulse-background`), as a small rule that is
  tested, never as a fork of a screen. `docs/ios.md` says what is particular to the iPhone.
- **Its chat follows Instinct's Android app, in Impulse's own look and words**: one conversation as home, plain
  bubbles, round buttons floating on the paper, cards in the chat. It does not copy WhatsApp.
- **What the server, the web client and the app all know lives in `../shared/`** (the conversation's shapes, labels,
  the palette, the sensitive-data check, the decency floor, the purchase rule, the Instinct reader). Read it from
  there with `@shared/...`. Never write a second copy.

## How it is built (`src/local/`)

- **`api()` answers from the phone.** The screens call the same routes they called on the server, and
  `src/local/routes.ts` answers them in the same shapes, so a screen does not know there is no server.
- **One model, two lanes** (`model/`): the chat lane answers the person, the work lane does tasks, side by side, so a
  reply never waits behind work. `model/index.ts` picks where it runs: on the phone, or, in a development build with
  `EXPO_PUBLIC_DEV_MODEL_URL`, on the developer's computer (`npm run model`). Tests use the scripted stand-in.
- **Code runs the turn, the model does narrow jobs** (`engine/`): one call routes a message to a skill, the skill
  does one thing, and every prompt is fitted to the window (`engine/budget.ts`).
- **Everything that is work is a task** (`work/runner.ts`): research, mail, a plan, an order, reading a PDF,
  bringing over an Instinct export. The chat answers at once with the task's card; the task runs in the work lane and
  says what it came to in the chat, with a notification when the person is elsewhere. A worker keeps its place in the
  task's state, so a stopped app carries on where it was. `modules/impulse-background` keeps work going in the
  background: a foreground service on Android, a continued processing task on iOS 26.
- **The browser is never hidden** (`browser/`): it works in a small live window over the chat, which opens to watch
  or take over. Page scripts are strings (Hermes cannot print a function's source) and are checked in real WebKit and
  Chromium by `node scripts/browser-checks.mjs` (`IMPULSE_LIVE=1` adds the checks that reach the web).
- **Rules checked in code** (`rules/`): nothing is sent, paid for, booked or deleted without the person's recorded
  yes (`rules/gate.ts`); every notification passes the lock-screen check; nothing sensitive is kept.
- **A kind of data ships whole**: in the copy (`local/export.ts`), in Erase everything (`local/erase.ts`, with
  `onErase` for parts that keep more), and with a retention rule (`db/retention.ts`).
- **Schema changes are new steps in `db/migrations.ts`**, never an edit of an old one: a test pins each step's hash.

## Expo changes with every release

Expo ships breaking changes in each SDK. Before using an Expo or React Native API, read the major version of
`expo` in `package.json` and the matching pages under `https://docs.expo.dev/versions/v<major>.0.0/`. The index at
`https://docs.expo.dev/llms.txt` lists what has moved. Do not write from memory.

## Commands

Run these from `mobile/`.

```bash
npx expo install <package>   # always, never npm install: it picks the version this SDK works with
npm run model                # the model on this computer, for Expo Go and development builds
EXPO_PUBLIC_DEV_MODEL_URL=http://<this machine's address>:8080 npx expo start
npm run typecheck
npm test
node scripts/browser-checks.mjs
npx expo-doctor
```

## Rules

- **Expo Go must keep working, with the model on the computer.** Expo Go cannot load `llama.rn`, speech
  recognition or the background module, so a library that needs the app's own build is required inside a function,
  only when used, and its absence is said plainly: no voice notes or calls, and work pauses when the app is left.
- **Speech is heard on the phone only** (`src/local/voice/recorder.ts`). A phone that cannot is told so, never sent
  to a speech service; a missing language pack is fetched with the phone's own dialog.
- **A screen with a field avoids the keyboard with `react-native-keyboard-controller`'s `KeyboardAvoidingView`**, never
  React Native's own, which moves the field only after the keyboard has moved. A screen that reaches the foot of the
  screen keeps the home bar's room under its field and passes `keyboardVerticalOffset={-insets.bottom}`.
- **Routes live in `src/app/`**, one file a screen. Everything else (parts, rules, helpers) lives outside it.
- **Rules with nothing of the phone in them go in their own modules**, so the tests load them without a phone. A test
  is written first and watched failing. The tests run on Node's own SQLite (`__tests__/helpers/nodedb.ts`).
- **The `android/` and `ios/` folders are generated.** Never create or edit them by hand. Native behaviour is set in
  `app.json` and in the config plugins in `plugins/`.
- **`scripts/phone-flows.sh`** runs the Maestro flows in `flows/` on an emulator or a phone. **The probe** (Settings,
  in a development build) measures the model on a real phone.
- **`node scripts/look.mjs`** takes pictures of the screens in a phone-sized browser with made-up data. It shows
  layout, colours and words. It is not a test on a phone.
