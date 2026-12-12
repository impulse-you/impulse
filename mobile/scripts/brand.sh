#!/usr/bin/env bash
# Makes the app's pictures from Impulse's own brand files (web/public/brand), so the app, the web client and the
# site draw one logo. Run it again whenever a brand file changes: bash mobile/scripts/brand.sh
set -euo pipefail
cd "$(dirname "$0")/.."
B=../web/public/brand
O=assets/brand
mkdir -p "$O"
# The paper of shared/tokens.ts (tests/tokens.test.ts holds this line to it).
PAPER='#fbfaf7'

# Impulse's picture in the chat and on the welcome screen: the round mark, light and dark.
rsvg-convert -w 384 -h 384 "$B/impulse-avatar-light.svg" -o "$O/avatar-light.png"
rsvg-convert -w 384 -h 384 "$B/impulse-avatar-dark.svg" -o "$O/avatar-dark.png"
# The name, for headings that show it.
rsvg-convert -h 144 "$B/impulse-logotype-ink.svg" -o "$O/logotype-ink.png"
rsvg-convert -h 144 "$B/impulse-logotype-paper.svg" -o "$O/logotype-paper.png"

# The launcher icon. Android cuts its own shape from the middle two thirds of a 1024 square, so the mark is drawn
# at 560 on a 1024 canvas: whole inside any shape a launcher uses.
magick -size 1024x1024 "xc:$PAPER" \( "$B/icon-512.png" -resize 1024x1024 \) -gravity center -composite "$O/icon.png"
rsvg-convert -w 560 -h 560 "$B/impulse-avatar-light.svg" -o /tmp/impulse-mark.png
magick -size 1024x1024 xc:none /tmp/impulse-mark.png -gravity center -composite "$O/adaptive-foreground.png"
# The mark's letters alone, with no circle behind them, for the two places Android draws a shape in one colour.
sed -E 's#<circle[^>]*/>##' "$B/impulse-avatar-light.svg" > /tmp/impulse-letters.svg
# The one-colour icon Android tints for themed icons: the letters in black on nothing.
rsvg-convert -w 560 -h 560 /tmp/impulse-letters.svg -o /tmp/impulse-letters.png
magick -size 1024x1024 xc:none /tmp/impulse-letters.png -gravity center -composite -alpha extract -background black -alpha shape "$O/adaptive-monochrome.png"
# The small picture beside a notification: Android draws only its shape, in white.
rsvg-convert -w 100 -h 100 /tmp/impulse-letters.svg -o /tmp/impulse-letters-small.png
magick -size 96x96 xc:none /tmp/impulse-letters-small.png -gravity center -composite -alpha extract -background white -alpha shape "$O/notification-icon.png"
rm -f /tmp/impulse-letters.svg /tmp/impulse-letters.png /tmp/impulse-letters-small.png
# The picture shown while the app starts.
rsvg-convert -w 288 -h 288 "$B/impulse-avatar-light.svg" -o "$O/splash.png"
rsvg-convert -w 288 -h 288 "$B/impulse-avatar-dark.svg" -o "$O/splash-dark.png"
rm -f /tmp/impulse-mark.png
echo "made $(ls "$O" | wc -l) pictures in $O"
