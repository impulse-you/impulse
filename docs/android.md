# The Android app

Impulse's app lives in `mobile/`. It is a React Native app built with Expo, for Android and the iPhone, modelled on
Instinct's Android app. It runs on the phone alone: the model, everything Impulse keeps, the browser it works in and
its background work are all on the phone, with no server, account or keys. What the server, the web client and the
app all know (the conversation's shapes, labels, the palette, the sensitive-data check, the purchase rule, the
Instinct reader) is in `shared/`. `mobile/AGENTS.md` says how it is built.

This page says how to run it, how to check it, and how to release it. `docs/ios.md` says what is particular to the
iPhone.

## Run it in Expo Go, with the model on this computer

Expo Go cannot load the model's native library, so in Expo Go (and in any development build) the model can run on
this computer instead, served by llama.cpp's own server with the same Gemma file the phone downloads:

```bash
cd mobile
npm ci
npm run model        # fetches llama.cpp and the model once, checks both against their hashes, serves on :8080
EXPO_PUBLIC_DEV_MODEL_URL=http://<this machine's address>:8080 npx expo start
```

Install Expo Go on the phone, put it on the same Wi-Fi as this machine, and scan the code. Everything but the model
runs on the phone: the chat, tasks, the browser, search, reminders, the calendar and contacts, Google and GitHub,
trusted people, copies and Erase. What needs the app's own build is said plainly in the app:

- **Voice notes and calling Impulse.** Speech recognition is native, so the chat offers no voice notes in Expo Go.
- **Work with the app left.** Background work needs the app's own module, so in Expo Go a task pauses when the app is
  left and carries on when it comes back.
- **Links opening the app.** A trusted person's link opens the browser; pasting its code in the chat does the same.

### Look at the screens without a phone

```bash
cd mobile
node scripts/look.mjs /tmp/impulse-look
```

takes pictures of the screens in a phone-sized browser with made-up data. It shows layout, colours and words. It is
not a test on a phone.

## The app's own build

The product is the app's own build: the model runs on the phone, speech is heard on the phone, and work goes on with
the phone locked. It needs, on the machine that builds:

- the Android SDK and `ANDROID_HOME` set: the platform, build tools and NDK the generated project names
  (`platforms;android-37.0`, `build-tools;37.0.0`, `ndk;27.1.12297006` and `cmake;3.22.1` for Expo SDK 58),
- JDK 17 as `JAVA_HOME`. A newer JDK than Gradle knows will not run it,
- a phone with USB debugging on, or an emulator, listed by `adb devices`. An emulator needs room for the model: start
  it with `-partition-size 16384`.

If Gradle cannot fetch what it needs and says "Network is unreachable" on a network without IPv6, set
`JAVA_TOOL_OPTIONS=-Djava.net.preferIPv4Stack=true`.

```bash
cd mobile
npx expo run:android --device
```

On first open the app downloads its model over Wi-Fi (Gemma 4 E2B, 3.3 GB, or E4B on a phone with 12 GB of memory),
checks it against its pinned hash, and then opens the chat. On an emulator the model runs on the processor, a few
words a second, so the flows and the probe are quicker with `EXPO_PUBLIC_DEV_MODEL_URL` set as above.

Impulse's mark is drawn once, in `shared/mark.ts`, and its colours are written once, in `shared/tokens.ts`. Inside
the app the mark is drawn from that drawing (`src/ui/Mark.tsx`). What Android itself shows is a picture: the app's
icon, its one-colour icons and its splash, in `mobile/assets/brand/`. After changing the drawing or a colour, run
these three in order and commit what they make:

```bash
node scripts/brand-mark.ts       # the mark's SVG files, from the drawing and the palette
bash scripts/brand-icons.sh      # the web app's home screen icons
bash mobile/scripts/brand.sh     # the app's pictures
```

The `android/` folder is generated each time. Never edit it by hand: native settings are in `app.json` and the
plugins in `mobile/plugins/`, and the background module is in `mobile/modules/impulse-background/`.

## Checking it

- **`npm test`** in `mobile/` runs the engine, the database (on Node's own SQLite), the rules, the import and the
  screens' logic with a scripted model. No real model is called.
- **`node scripts/browser-checks.mjs`** runs the scripts Impulse uses inside web pages in real WebKit and Chromium
  against the pages in `scripts/fixtures/`. With `IMPULSE_LIVE=1` it also runs a real search and reads a PDF with
  pdf.js fetched from its pinned address. A passing line ends in `true`.
- **`IMPULSE_LIVE=1 npx jest __tests__/live`** routes the labelled requests against the model `npm run model` serves.
- **The probe** (Settings, Probe, in a development build) does the same on a phone, times an answer and runs a live
  search, then copies the numbers. On the emulator with the computer's model (2026-12-15): routing 92 percent (58 of
  63), 32 tokens a second, a search reading three pages in 45 seconds.
- **`mobile/scripts/phone-flows.sh`** runs the Maestro flows in `mobile/flows/` on the app's own build: Erase, a
  first open, a reminder, a message, Back from every screen, a voice note and the plus menu, and with `WEB=1` a task
  that works in the browser and notifies when it ends.

### Attaching, by hand

Choosing a photo or a file leaves Impulse's own screens for the phone's, so the flows do not cover it. By hand: the
plus button, Files, a PDF, and a question about it, which becomes a reading task; or Settings, Privacy, Bring over
from Instinct, and an Instinct export's zip, which becomes an import task.

## Google and GitHub

Signing in to Google and GitHub happens on the phone, with no secret in the app: Google with its installed-app
clients and PKCE (`src/local/connect/clients.ts`), GitHub with its device flow. The Google clients are in the Cloud
project `impulse-you-app`: one for iPhone, one for Android debug builds (its SHA-1 is the debug key's). A release
build needs an Android client of its own with the upload key's SHA-1, and Google Play's app signing key's once the
app is there. Until Google verifies the consent screen, at most 100 people can connect Gmail.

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
3. Upload it to an internal testing track first, install it from there, and check the model's download, a message,
   a task that works in the browser with the phone locked, a reminder with the app closed, and Erase.

### The Google Play listing

Wording to start from. It follows the rule for copy shown to people: complete sentences, no colons, semicolons or
dashes.

- **Name.** Impulse
- **Short description.** A personal assistant that lives on your phone.
- **Full description.** Impulse is a personal assistant that runs entirely on your phone. Ask it to look something
  up, plan a trip, keep track of your day or take care of something on a website, and it works on it in the
  background while you carry on. It remembers what matters to you, and it asks before it spends, books or sends
  anything in your name. There is no account and no server. What you tell Impulse stays on your phone.

### Data safety

The app sends nothing about the person to Impulse: there is no Impulse server. What leaves the phone is only what
the person asks for, sent by the phone itself: a web page Impulse opens, a search, a mail they approve, a sign-in to
Google or GitHub, a code they share with a trusted person. For the form in Play Console, no data is collected or
shared by the developer. The model file is downloaded from Hugging Face, and pdf.js from jsDelivr when a PDF is read.

### The contacts declaration

The app reads contacts on the phone when the person asks Impulse about someone by name, and when they fill in their
own details from their card. Nothing read leaves the phone. Google Play restricts reading the whole contact list for
apps that target Android 17 (API level 37) and later, and asks for a declaration in Play Console. Read the live policy
before answering: the use is Personal Assistants (the person asks Impulse to reach or look up someone by name), and
the system picker is not enough because a name is asked for in a conversation, with no screen to pick from.

### The background work declaration

Work goes on with the phone locked through a foreground service of the `dataSync` type, with its notification
showing for as long as it runs (`mobile/modules/impulse-background`). Google Play asks what each foreground service
type is for, with a short video of it in use. It starts only from a task the person asked for, and stops when there is
no work left.
