# The iPhone app

The iPhone app is the same app as Android's, in `mobile/` (issue #392). One code base runs on both. The few things
that differ by platform live where the platform matters: the sound of a call (`mobile/src/call/route.ts`, applied by
`engine.ts`), notifications (Apple's push service on an iPhone, Firebase on Android), and the links that open the app.
`docs/android.md` says how the app is built and run; this page says what is particular to the iPhone.

## Run it in Expo Go

Install Expo Go from the App Store, put the iPhone on the same Wi-Fi as the machine running the bundler, then in
`mobile/` run `npx expo start` and scan the code with the iPhone's camera. Everything runs there except the three
things Expo Go cannot carry, on an iPhone as on Android: calls, notifications from the server, and links opening the
app. Those need the app's own build.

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

The account costs $99 a year and belongs to the project's owner.

- **The app's id**: `you.impulse.app`, with Push Notifications and Associated Domains switched on. Xcode or EAS makes
  it on the first signed build.
- **A push key** (Certificates, Identifiers and Profiles, Keys, Apple Push Notifications service). Apple gives a `.p8`
  file once, with a key id. Keep the file: it cannot be downloaded again.
- **The team id**, shown in the account's Membership details.

## What the server needs

Three settings, in Railway for production (`.env.example` explains them):

- `APPLE_TEAM_ID`: the team id. With it, `/.well-known/apple-app-site-association` names the app, so links to
  `app.impulse.you/chat`, `/c/` and `/invite/` open in the iPhone app.
- `APNS_KEY`: the `.p8` file's text, or base64 of it (`base64 -w0 AuthKey_XXXX.p8`).
- `APNS_KEY_ID`: the key's id.

Without all three, iPhones get no notifications, and the app's Settings says they are not available on this phone,
as Android's does without Firebase. Nothing else changes.

The server sends to an iPhone straight through Apple's push service (`src/web/apns.ts`), with a token it signs with
the push key. A development build is given a token for Apple's sandbox; the server tries Apple's production address
first and the sandbox when production does not know the token, so both kinds of build get notifications.

## Calls

A call on an iPhone uses the same engine and the same audio library as on Android. The phone's audio is set to play
and record as a voice call, which uses the earpiece and Apple's echo cancelling, and Speaker switches to the
loudspeaker. The app keeps the call's sound with the screen locked through its background audio mode (`app.json`).
Impulse never rings a phone (a call is made from the app), so the app needs no CallKit.

## Not checked yet

Written and checked on Linux (the iPhone project generates from `app.json` with every permission text, the background
audio mode, the links' domain and the push entitlement), but not yet run on an iPhone:

- a call: both ways of sound, the earpiece and the speaker, and with the screen locked;
- a notification from the server, and a tap on it opening the chat or the thread;
- a link to `app.impulse.you/chat` opening the app (needs `APPLE_TEAM_ID` set and the app installed from a signed build).
