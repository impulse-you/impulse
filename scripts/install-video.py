#!/usr/bin/env python3
"""Makes the install demo (web/src/assets/install/iphone.mp4) from the owner's iPhone screen recording.

1. Blurs what is personal in the recording (his contact details in Settings, the people in the share sheet, the
   other apps on his Home Screen, the shrinking picture of the page as Safari closes) and writes every frame out.
2. Builds the video from those frames: it pauses before each tap, dims the rest, pulses a ring round the thing
   to tap, shows the press, and then plays on at reduced speed. Waits are cut.

The recording itself is not in the repository, because it shows all of that unblurred. The times and boxes below
belong to that one recording (1180x2556, 1 Dec 2026); a new recording needs its own, and the result looked at
frame by frame before it is published. Needs ffmpeg and Pillow.

    python3 scripts/install-video.py <recording.mp4> web/src/assets/install/iphone.mp4
    ffmpeg -y -i web/src/assets/install/iphone.mp4 -frames:v 1 -q:v 5 -map_metadata -1 web/src/assets/install/iphone.jpg

It prints when each step starts; those times go in DEMO.steps in web/src/lib/install-steps.ts.
"""
import json, os, subprocess, sys, tempfile
from PIL import Image, ImageDraw

SRC, OUT = sys.argv[1], sys.argv[2]

# ---- 1. Blur, and write the frames out (60 a second, 590 wide) --------------------------------------------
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

FRAMES = tempfile.mkdtemp(prefix="install-video-")
even = lambda v: int(v) // 2 * 2
parts = [f"[0:v]fps=60,split={len(BLURS) + 1}[base]" + "".join(f"[s{i}]" for i in range(len(BLURS)))]
last = "base"
for i, ((x0, y0, x1, y1), (a, b)) in enumerate(BLURS):
    x, y, w, h = even(x0 * W), even(y0 * H), even((x1 - x0) * W), even((y1 - y0) * H)
    parts.append(f"[s{i}]crop={w}:{h}:{x}:{y},gblur=sigma=38:steps=3[b{i}]")
    parts.append(f"[{last}][b{i}]overlay={x}:{y}:enable='between(t,{a},{b})'[o{i}]")
    last = f"o{i}"
parts.append(f"[{last}]scale=590:-2:flags=lanczos[v]")
subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", SRC, "-filter_complex", ";".join(parts), "-map", "[v]", "-start_number", "0", os.path.join(FRAMES, "%04d.png")], check=True)

# ---- 2. Build the video ------------------------------------------------------------------------------------
FPS, SRC_FPS, SPEED = 30, 60, 0.6
INK, PAPER = (17, 17, 17), (255, 255, 255)

_cache = {}
def frame(t):
    n = round(t * SRC_FPS)
    if n not in _cache:
        if len(_cache) > 40: _cache.clear()
        _cache[n] = Image.open(f"{FRAMES}/{n:04d}.png").convert("RGB")
    return _cache[n]

W, H = frame(1.0).size
enc = subprocess.Popen(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-", "-an", "-map_metadata", "-1", "-fflags", "+bitexact", "-flags:v", "+bitexact", "-c:v", "libx264", "-preset", "slow", "-crf", "27", "-profile:v", "high", "-pix_fmt", "yuv420p", "-color_range", "tv", "-movflags", "+faststart", OUT], stdin=subprocess.PIPE)
count = 0
def emit(img):
    global count
    enc.stdin.write(img.tobytes()); count += 1
now = lambda: round(count / FPS, 2)

def mark(img, box, corner, pulse=None, pressed=None, dim=1.0):
    """Draws the tap mark on a copy of the picture. `box` is the thing to tap (left, top, right, bottom, as parts
    of the frame) and `corner` its corner radius in pixels. Highlighting: everything else dims a little, a ring
    sits round the target and a second ring pulses outward. Pressed: the target darkens and the ring closes in."""
    S, M = 3, 44                                   # drawn 3x and scaled down for smooth edges; margin for the pulse
    x0, y0, x1, y1 = round(box[0] * W), round(box[1] * H), round(box[2] * W), round(box[3] * H)
    out = img.copy()
    if dim > 0:
        shade = Image.new("RGB", img.size, (0, 0, 0))
        out = Image.blend(out, shade, 0.30 * dim)
        hole = Image.new("L", (x1 - x0, y1 - y0), 0)
        ImageDraw.Draw(hole).rounded_rectangle((0, 0, x1 - x0 - 1, y1 - y0 - 1), radius=corner, fill=255)
        out.paste(img.crop((x0, y0, x1, y1)), (x0, y0), hole)   # the target itself stays bright
    w, h = x1 - x0 + 2 * M, y1 - y0 + 2 * M
    layer = Image.new("RGBA", (w * S, h * S), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    def ring(grow, alpha, width=5):
        if alpha <= 0: return
        r = (M - grow) * S, (M - grow) * S, (w - M + grow) * S, (h - M + grow) * S
        # a white edge under the dark line keeps it visible on the dark Home Screen as well as on white pages
        d.rounded_rectangle((r[0] - 3 * S, r[1] - 3 * S, r[2] + 3 * S, r[3] + 3 * S), radius=(corner + grow + 3) * S, outline=PAPER + (int(235 * alpha),), width=(width + 6) * S)
        d.rounded_rectangle(r, radius=(corner + grow) * S, outline=INK + (int(255 * alpha),), width=width * S)
    if pressed is not None:
        d.rounded_rectangle((M * S, M * S, (w - M) * S, (h - M) * S), radius=corner * S, fill=INK + (int(95 * pressed),))
        ring(5 - 4 * pressed, 1.0)
    else:
        ring(5, 1.0)
        if pulse is not None: ring(5 + 30 * pulse, (1.0 - pulse) ** 1.4, width=4)
    layer = layer.resize((w, h), Image.LANCZOS)
    out.paste(layer, (x0 - M, y0 - M), layer)
    return out

def circle(cx, cy, r): return (cx - r / W, cy - r / H, cx + r / W, cy + r / H), r

def play(a, b, speed=SPEED):
    n = max(1, round((b - a) / speed * FPS))
    for k in range(n): emit(frame(a + (b - a) * k / n))
def still(t, seconds):
    for _ in range(round(seconds * FPS)): emit(frame(t))
def highlight(t, target, seconds=1.8, beat=0.9):
    """Highlight first: the picture stands still, the rest dims, and the ring pulses twice on the thing to tap."""
    base = frame(t)
    n = round(seconds * FPS)
    for i in range(n): emit(mark(base, *target, pulse=(i / FPS % beat) / beat, dim=min(1.0, i / 6)))
def press(t, target, seconds=0.4):
    """Then the tap itself: the target darkens as if pressed, and the dimming lifts."""
    base = frame(t)
    n = round(seconds * FPS)
    for i in range(n): emit(mark(base, *target, pressed=min(1.0, i / (n * 0.5)), dim=max(0.0, 1.0 - i / n)))
def dissolve(a, b, seconds=0.3):
    A, B = frame(a), frame(b)
    n = round(seconds * FPS)
    for i in range(1, n + 1): emit(Image.blend(A, B, i / (n + 1)))

steps = []
def step(): steps.append(now())

MENU = circle(0.290, 0.932, 30)                       # the three lines in the address bar
SHARE = ((0.225, 0.362, 0.830, 0.410), 14)            # the Share row of the menu
MORE = circle(0.820, 0.889, 52)                       # the round View More button
ROW = ((0.050, 0.636, 0.950, 0.694), 14)              # the Add to Home Screen row
ADD = ((0.790, 0.084, 0.965, 0.141), 34)              # the Add button
ICON = ((0.278, 0.310, 0.485, 0.407), 28)             # Impulse's icon on the Home Screen

# 1. The menu button in the address bar.
step(); play(0.70, 1.45); highlight(1.45, MENU); press(1.45, MENU); play(1.50, 2.30)
# 2. Share.
step(); highlight(2.30, SHARE); press(2.30, SHARE); dissolve(2.30, 3.70); play(3.70, 4.00)
# 3. View More, then Add to Home Screen further down the list.
step(); highlight(4.00, MORE); press(4.00, MORE); dissolve(4.00, 4.95); play(4.95, 5.30)
dissolve(5.30, 6.15, 0.5); play(6.15, 6.55)
highlight(6.55, ROW); press(6.55, ROW); play(6.62, 8.45)
# 4. Add.
step(); highlight(8.45, ADD); press(8.45, ADD); play(8.50, 9.50)
# 5. Impulse is on the Home Screen: open it from there.
step(); still(10.50, 0.4); highlight(10.50, ICON); press(10.50, ICON); play(10.95, 11.18); still(11.39, 0.2); play(12.95, 13.70); still(13.70, 2.0)

enc.stdin.close(); enc.wait()
print(json.dumps({"seconds": now(), "steps": steps}))
