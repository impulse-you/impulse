#!/usr/bin/env bash
# Makes the web app's home screen icons from the mark's own files (scripts/brand-mark.ts writes those from the one
# drawing). Run it after `node scripts/brand-mark.ts`: bash scripts/brand-icons.sh
#
# Each new picture takes a new name (the mark in issue #363, its larger size on 2026-12-13): browsers keep a brand file
# for days under its name, so a new picture under an old name would not show.
set -euo pipefail
cd "$(dirname "$0")/.."
B=web/public/brand
# As a browser shows it whole: a paper square with round corners.
rsvg-convert -w 192 -h 192 "$B/impulse-home.svg" -o "$B/home-192.png"
rsvg-convert -w 512 -h 512 "$B/impulse-home.svg" -o "$B/home-512.png"
# As a launcher crops it: paper to every edge.
rsvg-convert -w 192 -h 192 "$B/impulse-home-maskable.svg" -o "$B/home-maskable-192.png"
rsvg-convert -w 512 -h 512 "$B/impulse-home-maskable.svg" -o "$B/home-maskable-512.png"
# An iPhone rounds the corners itself and shows a clear corner as black, so this one has no clear pixel.
rsvg-convert -w 180 -h 180 "$B/impulse-home-maskable.svg" | magick png:- -background "$(grep -o 'fill="#[0-9a-f]*"' "$B/impulse-home-maskable.svg" | head -1 | cut -d'"' -f2)" -alpha remove -alpha off "$B/home-touch.png"
echo "made $(ls "$B"/home-*.png | wc -l) icons in $B"
