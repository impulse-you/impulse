# The Android app

Impulse's Android app lives in `mobile/`. It is a React Native app built with Expo, modelled on Instinct's Android
app (issue #348). It talks to the same server as the web client, through the same routes, with its session sent as
a bearer token. What the server, the web client and the app all know (the conversation's shapes, labels, the
palette, the wording of sign-in, the vault's forms) is in `shared/`.

This page says how to run it, what it needs from outside the repository, and how to release it.

## Run it in Expo Go

Expo Go is the everyday way to run the app. Install Expo Go from Google Play on the phone, put the phone on the same
Wi-Fi as this machine, then:

```bash
cd mobile
npm ci
npx expo start
```

Scan the code it prints with Expo Go. The app opens, and each change shows as it is saved.

Three things cannot work inside Expo Go, and the app leaves them out there:

- **Notifications from the server.** Settings says they are not available on this phone.
- **Impulse links opening the app.** A link tapped elsewhere opens the browser, as before.
- **Calls inside the app.** The sound of a call needs a native library Expo Go does not carry, so Trusted Network
  shows no call buttons there. They are in the app's own build.

Everything else runs: sign-in, the chat, voice notes, search, Settings, Trusted Network, contacts, the vault.

### Which server it talks to

Production (`https://app.impulse.you`) unless told otherwise. The app needs the server side of issue #348. Until
that is deployed, production cannot sign the app in (it has no page for the human check and returns no session to
the app), so point the app at a server on this machine:

```bash
# in the repository root. The human check's own key is tied to the production address, so Cloudflare's published
# test keys stand in for it: the check runs for real inside the app and always passes.
PUBLIC_URL=http://<this machine's address on the Wi-Fi>:3100 \
  TURNSTILE_SITE_KEY=1x00000000000000000000AA TURNSTILE_SECRET_KEY=1x0000000000000000000000000000000AA npm start

# in mobile/
EXPO_PUBLIC_API_URL=http://<this machine's address on the Wi-Fi>:3100 npx expo start
```

This server uses the database and the keys in `.env`. With real keys it sends a real sign-in code and a real model
answers. Know whose credit that is: a key from the same Anthropic organization as production draws on production's
balance, and running it dry stops production. To send no code, add `TWILIO_ACCOUNT_SID= WHATSAPP_SIGNIN_TEMPLATE=
IMPULSE_DEV_CODES=1`: the code is then written to the server's output. To spend nothing on a model, add
`ANTHROPIC_API_KEY= OPENAI_API_KEY=`: every screen still works, and Impulse answers only that something went wrong.

The same app runs on an iPhone: `docs/ios.md` says what is particular to it.

Pages opened inside the app (a vault link, a private file) need `https`, since their sign-in is a cookie marked
Secure. They do not open against a plain `http` server.

### Check it against a real server without a phone

`mobile/scripts/against-server.mjs` builds nothing itself. It drives the app, built for a browser at a phone's
size, against a server started from this repository, and checks what the app asks for against what the server
really gives: the bearer session, the chat and its live stream, the welcome and its card, a message sent, read and
answered, search, Settings, a privacy choice saved, the vault, connectors, Trusted Network, then signing up with a
made-up number and signing out. The top of the script has the commands. It is a browser, not Android: it says
nothing about the keyboard, Back, permissions, notifications or the microphone.

### Look at the screens without a phone

```bash
cd mobile
npx expo export --platform web --output-dir dist-web
node scripts/look.mjs /tmp/impulse-look
```

This takes a picture of each screen, light and dark, in a phone-sized browser with made-up data. It shows layout,
colours and words. It is not a test on a phone.

## The app's own build

Notifications and links that open the app need the app's own build. That needs, on the machine that builds:

- the Android SDK and `ANDROID_HOME` set: the platform, build tools and NDK the generated project names
  (`platforms;android-37.0`, `build-tools;37.0.0`, `ndk;27.1.12297006` and `cmake;3.22.1` for Expo SDK 58),
- JDK 17 as `JAVA_HOME`. A newer JDK than Gradle knows will not run it,
- a phone with USB debugging on, or an emulator, listed by `adb devices`.

If Gradle cannot fetch what it needs and says "Network is unreachable" on a network without IPv6, set
`JAVA_TOOL_OPTIONS=-Djava.net.preferIPv4Stack=true`.

```bash
cd mobile
npx expo run:android --device
```

Impulse's mark is drawn once, in `shared/mark.ts`, and its colours are written once, in `shared/tokens.ts`. Inside
the app the mark is drawn from that drawing (`src/ui/Mark.tsx`). What Android itself shows is a picture: the app's
icon, its one-colour icons and its splash, in `mobile/assets/brand/`. After changing the drawing or a colour, run
these three in order and commit what they make:

```bash
node scripts/brand-mark.ts       # the mark's SVG files, from the drawing and the palette
bash scripts/brand-icons.sh      # the web app's home screen icons
bash mobile/scripts/brand.sh     # the app's pictures
```

`tests/mark.test.ts` fails when a file is not what the drawing makes.

The `android/` folder is generated each time. Never edit it by hand: native settings are in `app.json`,
`app.config.js` and the plugins in `mobile/plugins/`.

### Scripted flows on a phone

`mobile/flows/` holds one Maestro flow per thing a person does: signing in, sending a message, Back from every
screen, a voice note, the plus menu, and a reply arriving as a notification with the app closed, swiped away, and
only just left.
`mobile/scripts/phone-flows.sh` runs them in order on the app's own build, against a server on this machine, and
its first lines say how to start that server. The three notification flows run only with `NOTIFICATIONS=1`, since
they need Firebase and a model that answers.

The six that need no Firebase pass on an emulator (Android 16, 2026-12-12). The three notification flows have
not been run.

### A call, without a model

`mobile/scripts/call-standin.mjs` stands in for the voice on a call, so the app's call can be tried with nothing
spent. It sits in front of the server on this machine, passes everything through, and answers only the call's
socket: it plays a tone, counts the sound the app sends, and prints a line a second. Its first lines say how to
start it. Point the app at its port (3112) in place of the server's.

`mobile/flows/11-call.yaml` then calls the person's own Impulse and a trusted person's from Trusted Network. It
runs with `CALLS=1 scripts/phone-flows.sh`, and needs the signed-in person to have one trusted person named Ravi.

On an emulator (Android 16, 2026-12-12) the flow passes, and with a call going on the app keeps sending fifty
frames a second and playing what arrives with the screen locked and with the app left. An emulator has no
earpiece and no real microphone, so these wait for a phone: the earpiece and the speaker, echo, and whether the
microphone still hears with the screen locked. In two of four calls on the emulator its made-up microphone read
as silence from some point on, and in the two tried step by step it did not, through a lock, a wake and leaving
the app. The cause was not found. The screen does not turn off at the ear yet.

### Attaching, by hand

The system's camera and its two pickers are not Impulse's screens and are brittle to script, so these are checked
by hand on an emulator or a phone, with files put there first (`adb push photo.jpg /sdcard/Pictures/`, then
`adb shell am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d file:///sdcard/Pictures/photo.jpg`):
a photo from the library, several at once, a file from Files, a shot from the camera, a video with its first frame,
an item over 64 MB refused, and a send that fails and goes up again. Maestro allows every permission when it starts
the app, so to see the camera's question take it back first (`adb shell pm revoke you.impulse.app
android.permission.CAMERA`).

## Notifications (Firebase)

Android delivers an app's notifications through Firebase Cloud Messaging, which is free. It needs a Firebase
project, which only the owner can create.

1. In the Firebase console, add a project (or add Firebase to the Google Cloud project Impulse already uses), then
   add an Android app with the package `you.impulse.app`.
2. Download `google-services.json` and put it in `mobile/`. It names the project and holds no secret. The app's
   settings pick it up when it is there (`mobile/app.config.js`). Without it the app builds and runs, and
   notifications say they are unavailable.
3. Give the server leave to send. In Firebase, Project settings, Service accounts, generate a private key. Set it in
   the server's environment as `FCM_SERVICE_ACCOUNT_KEY` (the JSON on one line, or base64 of it). If Firebase was
   added to the same Google Cloud project as `GCP_SERVICE_ACCOUNT_KEY`, and that account may send, set only
   `FCM_PROJECT_ID`.
4. In the Google Cloud console, the API key Firebase made for Android must allow the app: its restriction names the
   package and the SHA-1 of the key the app is signed with. For a build from Google Play that is Play's own app
   signing key, not the upload key.

The server sends one notification to each of a person's devices, a browser by web push and a phone by Firebase,
through one function (`notify` in `src/web/push.ts`). A phone Firebase says is gone has its row removed.

One real send can be checked by hand, with a token from a phone running the app's own build:

```bash
IMPULSE_LIVE_FCM_TOKEN=<the phone's token> npm run test:live
```

## Links that open the app

Android opens an Impulse link in the app only when the site says the app is its own. The server answers
`/.well-known/assetlinks.json` from two settings:

- `ANDROID_APP_ID`, the package (`you.impulse.app`),
- `ANDROID_CERT_SHA256`, the SHA-256 fingerprints of the keys the app is signed with, separated by commas. Put both
  the upload key's and, once the app is in Google Play, Play's app signing key's (Play Console, App integrity).

Google's checker keeps what it read for an hour, so a fingerprint added to an address it has already read shows up
only after that. To see what it sees, and then what Android decided:

```bash
curl "https://digitalassetlinks.googleapis.com/v1/statements:list?source.web.site=https://app.impulse.you&relation=delegate_permission/common.handle_all_urls"
adb shell pm verify-app-links --re-verify you.impulse.app
adb shell pm get-app-links you.impulse.app      # app.impulse.you: verified
```

`ANDROID_MIN_BUILD` is the oldest build the server still serves. A build older than that shows only "Update
Impulse". Raise it when a change on the server needs the app to change with it.

## Releasing

### The upload key

The release build is signed with a key the owner creates once and keeps. It is never in the repository.

```bash
keytool -genkeypair -v -keystore ~/keys/impulse-upload.jks -alias upload -keyalg RSA -keysize 2048 -validity 10000
```

Tell Gradle where it is, in `~/.gradle/gradle.properties` on the machine that builds:

```
IMPULSE_UPLOAD_STORE_FILE=/home/you/keys/impulse-upload.jks
IMPULSE_UPLOAD_STORE_PASSWORD=...
IMPULSE_UPLOAD_KEY_ALIAS=upload
IMPULSE_UPLOAD_KEY_PASSWORD=...
```

`mobile/plugins/release-signing.js` adds the signing to the generated project. Without these properties a release
build is signed with the debug key, which Google Play refuses.

### The build

1. Raise `android.versionCode` in `mobile/app.json` by one, and `version` when the release is one people would name.
2. Build the bundle Google Play takes:

   ```bash
   cd mobile
   npx expo prebuild --platform android --clean
   cd android && ./gradlew bundleRelease
   ```

   The file is `android/app/build/outputs/bundle/release/app-release.aab`.
3. Upload it to an internal testing track first, install it from there, and check sign-in, a message, a
   notification with the app closed, and a link that opens the app.

### The Google Play listing

Wording to start from. It follows the rule for copy shown to people: complete sentences, no colons, semicolons or
dashes.

- **Name.** Impulse
- **Short description.** A personal assistant that gets things done for you.
- **Full description.** Impulse is a personal assistant you message. Ask it to book, order, plan, follow up or
  remind you, and it does the job itself. It remembers what matters to you, and it asks before it spends, books or
  sends anything in your name. Use it here in the app or on WhatsApp, Messages, Telegram and email. It is the same
  Impulse everywhere, and it remembers every conversation. In the app, you can find the people you know who use
  Impulse, so your assistant and theirs can settle plans between them.

### Data safety

What the app collects, for the form in Play Console. Everything is sent encrypted, and a person can delete their
account and data in the app (Settings, Your account) and on the web.

| Kind of data | What | Why | Optional |
|---|---|---|---|
| Personal info | Phone number, name, email address, date of birth | Account, and to do what the person asks | No |
| Messages | What the person writes to Impulse and what it answers | The service itself | No |
| Audio | Voice notes the person records | The service itself | Yes |
| Contacts | Names and phone numbers from the phone's contacts | Finding people they know on Impulse, inviting others, and looking someone up by name when they ask | Yes |
| Photos and videos | Photos and videos the person attaches, and a photo they take with the camera for a message | The service itself | Yes |
| Files | Files the person attaches, and files Impulse makes for them | The service itself | Yes |
| Device or other IDs | The token Firebase gives the phone for notifications | Notifications | Yes |

Nothing is sold, and contacts are shared with nobody.

### The contacts declaration

Google Play restricts reading the whole contact list for apps that target Android 17 (API level 37) and later, and
asks for a declaration in Play Console. Read the live policy before answering, since its dates and wording change.

- **Features that need it.** Friend matching (showing which of the person's contacts already use Impulse) and
  Personal Assistants (the person asks Impulse to reach someone by name).
- **Why the system contact picker is not enough.** The picker returns only the contacts a person picks one by one.
  Showing who among several hundred contacts already uses Impulse needs the whole list, which the person cannot
  know to pick. Looking a name up when asked happens later, in a conversation, with no screen to pick from.
- **What the app does around it.** A screen explains what is taken, what it is used for, that it is shared with
  nobody and how to delete it, immediately before the phone's own question, and only a tap on "Connect contacts"
  asks. Saying no leaves the app working, with a link to share by hand. Only names and numbers are read, and the app
  never asks for leave to change contacts. "Disconnect and delete" under Privacy removes them all.

If Google Play refuses the declaration, the fallback is the system contact picker for inviting, without the list of
people already on Impulse.

### The microphone service declaration

A call keeps the microphone open with the screen locked, which Android allows only to a foreground service of the
`microphone` type. Google Play asks what each foreground service type is for, in Play Console under App content,
with a short video of it in use. Read the live policy before answering.

- **Type.** `microphone` (`FOREGROUND_SERVICE_MICROPHONE`). No other type is used: `mediaPlayback` stays blocked
  in `app.json`.
- **What it is for.** A voice call the person starts with their own Impulse or with the Impulse of someone they
  trust. The call goes on when they lock the phone or open another app, as a phone call does.
- **How it starts and stops.** Only from the person's tap on a call button, while the app is on screen. A
  notification shows for as long as it runs. It stops when the call ends, and with the app.
- **The video.** Trusted Network, a tap on "Call Impulse", the call's screen, the phone locked with the
  notification showing, and End.

## Not in the app yet

Outside issue #348: location, passkeys, starred and forwarded messages, and the iPhone app. Impulse does not ring
the app (an urgent call goes to the phone number), and the screen stays on during a call held at the ear. Importing from
Instinct opens the web page signed in.
