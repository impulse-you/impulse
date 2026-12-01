#!/usr/bin/env python3
"""Cuts the owner's iPhone screen recording into the install demo (web/public/install/iphone.mp4): trims the
waits, and blurs what is personal (his contact details in Settings, the people in the share sheet, the other apps
on his Home Screen, and the shrinking picture of the page as Safari closes).

The recording itself is not in the repository, because it shows all of that unblurred. The times and boxes below
belong to that one recording (1180x2556, 1 Dec 2026); a new recording needs its own, and every frame of the
result looked at before it is published.

    python3 scripts/install-video.py <recording.mp4> web/public/install/iphone.mp4
    ffmpeg -y -i web/public/install/iphone.mp4 -frames:v 1 -q:v 5 -map_metadata -1 web/public/install/iphone.jpg
"""
import subprocess, sys
SRC = sys.argv[1]; OUT = sys.argv[2]
W, H = 1180, 2556
# (x0, y0, x1, y1) as fractions of the frame, and the stretch of the original recording it applies to.
BLURS = [
    ((0.040, 0.415, 0.960, 0.812), (0.00, 1.78)),    # Settings in Safari: the Contact card
    ((0.000, 0.505, 1.000, 0.695), (3.30, 4.60)),    # share sheet, half height: the row of people
    ((0.000, 0.222, 1.000, 0.412), (4.60, 5.85)),    # share sheet, full height: the row of people
    ((0.030, 0.085, 0.970, 0.302), (8.81, 11.45)),   # Home Screen: the first two rows of apps
    ((0.030, 0.305, 0.255, 0.412), (8.81, 11.45)),   # Home Screen: the app beside Impulse
    ((0.030, 0.865, 0.970, 0.972), (8.81, 11.45)),   # Home Screen: the dock
    ((0.060, 0.280, 0.960, 0.930), (8.81, 9.02)),    # Safari closing: the shrinking picture of the Settings page
    ((0.040, 0.205, 0.960, 0.645), (12.50, 99)),     # Impulse opened as the app: the Contact card
    ((0.040, 0.740, 0.960, 0.830), (12.50, 99)),     # ... and the WhatsApp card
]
# The stretches of the original that are kept, in order.
KEEP = [(0.70, 3.10), (3.62, 4.50), (4.90, 5.64), (6.10, 9.50), (10.40, 11.18), (11.37, 11.40), (12.95, 13.70)]
HOLD = 1.2  # seconds the last frame stays up

even = lambda v: int(v) // 2 * 2
parts = [f"[0:v]fps=60,split={len(BLURS) + 1}[base]" + "".join(f"[s{i}]" for i in range(len(BLURS)))]
last = "base"
for i, ((x0, y0, x1, y1), (a, b)) in enumerate(BLURS):
    x, y, w, h = even(x0 * W), even(y0 * H), even((x1 - x0) * W), even((y1 - y0) * H)
    parts.append(f"[s{i}]crop={w}:{h}:{x}:{y},gblur=sigma=38:steps=3[b{i}]")
    parts.append(f"[{last}][b{i}]overlay={x}:{y}:enable='between(t,{a},{b})'[o{i}]")
    last = f"o{i}"
sel = "+".join(f"between(t,{a},{b - 0.001})" for a, b in KEEP)
parts.append(f"[{last}]select='{sel}',setpts=N/60/TB,fps=30,scale=590:-2:flags=lanczos,tpad=stop_mode=clone:stop_duration={HOLD},format=yuv420p[v]")
cmd = ["ffmpeg", "-v", "error", "-y", "-i", SRC, "-filter_complex", ";".join(parts), "-map", "[v]", "-an", "-map_metadata", "-1", "-map_chapters", "-1", "-fflags", "+bitexact", "-flags:v", "+bitexact", "-c:v", "libx264", "-preset", "slow", "-crf", "27", "-profile:v", "high", "-movflags", "+faststart", OUT]
subprocess.run(cmd, check=True)
