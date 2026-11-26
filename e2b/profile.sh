#!/usr/bin/env bash
# The browser profile's only two operations, kept in the template so the
# profile path is defined once ($IMPULSE_PROFILE) and no backend command line
# has to match Chrome with pkill (a pattern on a command line matches the
# shell running it).
#
#   impulse-profile export <out.tgz>   copy the profile out, caches left behind
#   impulse-profile import <in.tgz>    replace the profile; Chrome restarts on it
set -euo pipefail
# The template sets IMPULSE_PROFILE for its start command, but E2B does not
# pass template variables to later commands, so fall back to the same path
# (PROFILE_DIR in e2b/templates.ts).
PROFILE=${IMPULSE_PROFILE:-/home/user/.config/impulse/chrome}
cmd=${1:?export or import}; file=${2:?archive path}

chrome_running() { pgrep -f -- "--user-data-dir=$PROFILE" >/dev/null; }

case "$cmd" in
  export)
    # Exit 1 from GNU tar means a file changed while it was read (Chrome is
    # live); the archive is still complete enough to restore logins.
    tar -C "$(dirname "$PROFILE")" \
      --exclude='*/Cache' --exclude='*/Code Cache' --exclude='*/GPUCache' \
      --exclude='*/GrShaderCache' --exclude='*/ShaderCache' \
      --exclude='*/Service Worker/CacheStorage' --exclude='*/Crashpad' \
      -czf "$file" "$(basename "$PROFILE")" || [ $? -eq 1 ]
    ;;
  import)
    tar -tzf "$file" >/dev/null   # refuse a corrupt archive before touching anything
    touch /tmp/impulse-hold
    trap 'rm -f /tmp/impulse-hold' EXIT
    pkill -f -- "--user-data-dir=$PROFILE" || true
    for _ in $(seq 1 100); do chrome_running || break; sleep 0.1; done
    staged=$(mktemp -d "$(dirname "$PROFILE")/.restore.XXXX")
    tar -C "$staged" -xzf "$file"
    rm -rf "$PROFILE"
    mv "$staged/$(basename "$PROFILE")" "$PROFILE"
    rmdir "$staged"
    rm -f "$file"
    ;;
  *) echo "usage: impulse-profile export|import <file>" >&2; exit 2 ;;
esac
