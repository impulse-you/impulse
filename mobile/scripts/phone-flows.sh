#!/usr/bin/env bash
# Runs the scripted flows in mobile/flows/ on a phone or an emulator, with Maestro. Nothing else is needed: the app
# keeps everything on the phone. The app must be the app's own build (npx expo run:android), not Expo Go, with the
# model ready on the phone or, in a development build, served from this computer (npm run model, and Metro started
# with EXPO_PUBLIC_DEV_MODEL_URL=http://localhost:8080, which this script makes the phone's own localhost).
#
#   scripts/phone-flows.sh
#
# 11-erase.yaml erases everything on the phone and runs first, so 01-first-open.yaml meets a first open. The task
# flow reaches the web, so it runs only with WEB=1.
set -euo pipefail
cd "$(dirname "$0")/../flows"

# The app looks for its bundler on its own port 8081. METRO_PORT names the port it really runs on here, when 8081 is
# taken by another bundler.
adb reverse tcp:8081 "tcp:${METRO_PORT:-8081}" >/dev/null
adb reverse tcp:8080 tcp:8080 >/dev/null

maestro test 11-erase.yaml
maestro test 01-first-open.yaml
maestro test 02-reminder.yaml
maestro test 03-send-message.yaml
maestro test 04-back.yaml
maestro test 05-voice-note.yaml
maestro test 06-plus-menu.yaml
if [ "${WEB:-}" = 1 ]; then
  maestro test 07-task-in-background.yaml
fi
