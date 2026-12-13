#!/usr/bin/env bash
# Makes the app's pictures from Impulse's own brand files (web/public/brand), so the app, the web client and the
# site draw one mark. The brand files are written from the one drawing by `node scripts/brand-mark.ts`. Run this
# again whenever they change: bash mobile/scripts/brand.sh
#
# Inside the app the mark is drawn from the same drawing (src/ui/Mark.tsx), so only what Android itself shows is a
# picture here: the launcher icon, the one-colour icons, and the picture while the app starts.
set -euo pipefail
cd "$(dirname "$0")/.."
B=../web/public/brand
O=assets/brand
T=$(mktemp -d)
mkdir -p "$O"
# The paper of shared/tokens.ts (tests/tokens.test.ts holds this line to it).
PAPER='#fbfaf7'

# The launcher icon on phones that take one picture: paper to every edge, the mark in the middle.
rsvg-convert -w 1024 -h 1024 "$B/impulse-home-maskable.svg" | magick png:- -background "$PAPER" -alpha remove -alpha off "$O/icon.png"
# Android's own icon is two layers: this mark on nothing, over the paper named in app.json. Android cuts its shape
# from the middle two thirds, and the mark is drawn inside that.
rsvg-convert -w 1024 -h 1024 "$B/impulse-mark-ink.svg" -o "$O/adaptive-foreground.png"
# The one-colour icon Android tints for themed icons: the mark's shape in black on nothing.
rsvg-convert -w 1024 -h 1024 "$B/impulse-mark-bare.svg" -o "$T/bare.png"
magick "$T/bare.png" -alpha extract -background black -alpha shape "$O/adaptive-monochrome.png"
# The small picture beside a notification: Android draws only its shape, in white.
rsvg-convert -w 96 -h 96 "$B/impulse-mark-small.svg" -o "$T/small.png"
magick "$T/small.png" -alpha extract -background white -alpha shape "$O/notification-icon.png"
# The picture shown while the app starts: the mark on its disc, light and dark.
rsvg-convert -w 288 -h 288 "$B/impulse-mark-light.svg" -o "$O/splash.png"
rsvg-convert -w 288 -h 288 "$B/impulse-mark-dark.svg" -o "$O/splash-dark.png"
rm -rf "$T"
echo "made $(ls "$O" | wc -l) pictures in $O"
