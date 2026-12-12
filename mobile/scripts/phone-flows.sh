#!/usr/bin/env bash
# Runs the scripted flows in mobile/flows/ on a phone or an emulator, with Maestro, against a server on this
# machine. The app must be the app's own build (npx expo run:android), not Expo Go.
#
# The server is started so that it sends no code and writes it to its output, which is kept in a file:
#
#   PORT=3111 PUBLIC_URL=http://localhost:3111 TWILIO_ACCOUNT_SID= WHATSAPP_SIGNIN_TEMPLATE= IMPULSE_DEV_CODES=1 \
#     TURNSTILE_SITE_KEY=1x00000000000000000000AA TURNSTILE_SECRET_KEY=1x0000000000000000000000000000000AA \
#     ANTHROPIC_API_KEY= OPENAI_API_KEY= npm start > /tmp/impulse-server.log 2>&1
#
# The two Turnstile keys are Cloudflare's published test keys, so the human check runs inside the app and passes.
# With no model keys nothing is spent, and the flows do not wait for an answer.
#
# and the app is built with EXPO_PUBLIC_API_URL=http://localhost:3111. The phone reaches this machine's port as its
# own localhost through adb, which this script sets up.
#
#   scripts/phone-flows.sh <server log> [phone number without the country code]
#
# The number must already have an account with a name and an email on that server, so signing in lands on the chat.
# The three notification flows are run only with NOTIFICATIONS=1: they need Firebase and a model that answers.
# The call flow is run only with CALLS=1: it needs the stand-in voice, and SERVER_PORT naming its port.
set -euo pipefail
LOG=${1:?usage: scripts/phone-flows.sh <server log> [phone]}
PHONE=${2:-2025550142}
PORT=${SERVER_PORT:-3111}
cd "$(dirname "$0")/../flows"

adb reverse "tcp:$PORT" "tcp:$PORT" >/dev/null
# The app looks for its bundler on its own port 8081. METRO_PORT names the port it really runs on here, when 8081 is
# taken by another bundler.
adb reverse tcp:8081 "tcp:${METRO_PORT:-8081}" >/dev/null

maestro test -e PHONE="$PHONE" 01-sign-in-ask.yaml
# The newest code the server made for this number.
CODE=$(grep -o "DEV sign-in code for +[0-9]*$PHONE: [0-9]\{6\}" "$LOG" | tail -1 | grep -o '[0-9]\{6\}$')
[ -n "$CODE" ] || { echo "No code for $PHONE in $LOG. Is the server started with IMPULSE_DEV_CODES=1?" >&2; exit 1; }
maestro test -e CODE="$CODE" 02-sign-in-code.yaml
maestro test 03-send-message.yaml
maestro test 04-back.yaml
maestro test 05-voice-note.yaml
maestro test 06-plus-menu.yaml
maestro test 10-group.yaml
# A call needs the stand-in voice in front of the server (scripts/call-standin.mjs) and one trusted person, Ravi.
if [ "${CALLS:-}" = 1 ]; then
  maestro test 11-call.yaml
fi
if [ "${NOTIFICATIONS:-}" = 1 ]; then
  maestro test 07-notification-app-closed.yaml
  maestro test 08-notification-swiped-away.yaml
  maestro test 09-notification-just-left.yaml
fi
