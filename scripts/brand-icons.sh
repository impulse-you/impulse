#!/usr/bin/env bash
# Makes the web app's home screen icons from the mark's own files (scripts/brand-mark.ts writes those from the one
# drawing). Run it after `node scripts/brand-mark.ts`: bash scripts/brand-icons.sh
#
# The names are new with the mark (issue #363): browsers keep a brand file for days under its name, so a new picture
# under an old name would not show.
set -euo pipefail
cd "$(dirname "$0")/.."
B=web/public/brand
# As a browser shows it whole: a paper square with round corners.
rsvg-convert -w 192 -h 192 "$B/impulse-icon.svg" -o "$B/app-192.png"
rsvg-convert -w 512 -h 512 "$B/impulse-icon.svg" -o "$B/app-512.png"
# As a launcher crops it: paper to every edge.
rsvg-convert -w 192 -h 192 "$B/impulse-maskable.svg" -o "$B/app-maskable-192.png"
rsvg-convert -w 512 -h 512 "$B/impulse-maskable.svg" -o "$B/app-maskable-512.png"
# An iPhone rounds the corners itself and shows a clear corner as black, so this one has no clear pixel.
rsvg-convert -w 180 -h 180 "$B/impulse-maskable.svg" | magick png:- -background "$(grep -o 'fill="#[0-9a-f]*"' "$B/impulse-maskable.svg" | head -1 | cut -d'"' -f2)" -alpha remove -alpha off "$B/app-touch.png"
echo "made $(ls "$B"/app-*.png | wc -l) icons in $B"
