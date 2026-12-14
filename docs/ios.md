# The iPhone app

The iPhone app is the same app as Android's, in `mobile/`, and runs on the phone alone in the same way. The few things
that differ by platform live where the platform matters: background work (`mobile/modules/impulse-background`), the
speech packs (`src/local/voice/recorder.ts`) and notifications. `docs/android.md` says how the app is built, run and
checked; this page says what is particular to the iPhone.

## Run it in Expo Go

Install Expo Go from the App Store, put the iPhone on the same Wi-Fi as this machine, run `npm run model` and
`EXPO_PUBLIC_DEV_MODEL_URL=http://<this machine's address>:8080 npx expo start` in `mobile/`, and scan the code with
the iPhone's camera. Everything runs there except what Expo Go cannot carry, on an iPhone as on Android: the model on
the phone, voice notes and calls, work with the app left, and links opening the app.

## The app's own build

An iPhone build needs a Mac with Xcode, or Expo's build service (EAS), which builds on Apple's machines in the cloud.

### On a Mac

1. Install Xcode from the Mac App Store, open it once to accept its licence, and install CocoaPods
   (`brew install cocoapods`).
2. In `mobile/`: `npm ci`, then `npx expo run:ios --device` with the iPhone plugged in. The first time, Xcode asks for
   the Apple account to sign with: choose the team, and let it manage signing. Trust the developer on the iPhone in
   Settings, General, VPN and Device Management.
3. The iPhone project (`mobile/ios/`) is made from `app.json` each time, as Android's is. Never edit it by hand:
   change `app.json` or a plugin, and run `npx expo prebuild --platform ios --clean`.

### With EAS, from any machine

`npx eas build --platform ios` builds and signs in the cloud with the Apple Developer account, and gives a build to
install through TestFlight. It needs an Expo account linked to the project (`npx eas init`).

## What it needs from the Apple Developer account

The account costs $99 a year and belongs to the project's owner. The app's id is `you.impulse.app`; Xcode or EAS
makes it on the first signed build. The app needs no push key and no associated domain: it has no server.

## Work in the background

On iOS 26 and later, a task the person asked for keeps going after they leave the app through a continued processing
task (`BGContinuedProcessingTask`), with the system's own progress view. iOS may slow it when the phone is busy and
asks the person whether to go on during a long run. When iOS ends it, the task pauses on its saved step and carries on
when Impulse is opened again. On older iOS, work goes on while the app is open.

## Not checked yet

Written and checked on Linux, but not yet run on an iPhone, since no iPhone build has been made:

- the model on the phone (Gemma through `llama.rn` with Metal), and its speed;
- whether the web view's scripts keep running in a continued processing task with the app left;
- speech recognition on the phone for voice notes and calling Impulse;
- Google sign-in with the iPhone client, and a trusted person's link opening the app.
