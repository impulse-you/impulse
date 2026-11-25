#!/usr/bin/env bash
# Start command of the impulse-browser template. It runs once, at template
# build; the build snapshots the running processes, so every sandbox made from
# the template comes up with Chrome already open.
#
#   Xvfb :99      virtual display
#   xfwm4         window manager, so dialogs and popups behave
#   Chrome        headed, DevTools on 127.0.0.1:9222, profile in ~/.config/impulse/chrome
set -u

export DISPLAY=:99
SCREEN=${IMPULSE_SCREEN:-1280x800x24}
PROFILE=${IMPULSE_PROFILE:-$HOME/.config/impulse/chrome}
W=${SCREEN%%x*}; rest=${SCREEN#*x}; H=${rest%%x*}

rm -f /tmp/.X99-lock /tmp/.X11-unix/X99
Xvfb :99 -screen 0 "$SCREEN" -nolisten tcp -ac +extension RANDR &
for _ in $(seq 1 50); do xdpyinfo -display :99 >/dev/null 2>&1 && break; sleep 0.1; done
xfwm4 --compositor=off >/dev/null 2>&1 &

mkdir -p "$PROFILE"
# Restart Chrome if it exits: a crashed browser must not end the lease.
while true; do
  rm -f "$PROFILE/SingletonLock" "$PROFILE/SingletonSocket" "$PROFILE/SingletonCookie"
  google-chrome-stable \
    --user-data-dir="$PROFILE" \
    --remote-debugging-address=127.0.0.1 \
    --remote-debugging-port=9222 \
    --remote-allow-origins='*' \
    --no-first-run --no-default-browser-check \
    --disable-features=Translate,MediaRouter,OptimizationHints \
    --disable-session-crashed-bubble --hide-crash-restore-bubble \
    --password-store=basic \
    --window-position=0,0 --window-size="$W,$H" --start-maximized \
    --use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader \
    about:blank >/dev/null 2>&1
  sleep 1
done
