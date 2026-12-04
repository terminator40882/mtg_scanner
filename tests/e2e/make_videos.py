"""Erzeugt Testvideos (.y4m) für Chromiums Fake-Kamera aus Scryfall-Kartenbildern.

  spread.y4m: Kamerafahrt über 15 ausgelegte Karten (2x Lightning Bolt weit
              auseinander, 2x Sol Ring nebeneinander, eine Karte auf dem Kopf,
              ein Goblin-Token, Forest und Birds of Paradise)
  stack.y4m:  Karten werden nacheinander gezeigt und abgenommen, darunter
              zweimal Lightning Bolt direkt hintereinander und ein Goblin-Token

Tokens ("token:Goblin") werden nicht gezählt. Birds of Paradise ("Creature —
Bird") und Forest ("Basic Land — Forest") prüfen, dass die Typzeile nicht als
Kartenname gelesen wird (früher: "Creature Bond").

Die Kartenbilder werden zur Laufzeit von Scryfall geladen und nicht ins Repo
eingecheckt. Nutzung: python tests/e2e/make_videos.py <ausgabe-ordner>
"""
import io
import json
import math
import random
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "tests/e2e/.cache")
OUT.mkdir(parents=True, exist_ok=True)
W, H, FPS = 720, 1280, 5
HEADERS = {"User-Agent": "mtg-scanner-e2e/1.0", "Accept": "application/json"}

SPREAD = [
    "Lightning Bolt", "Counterspell", "Sol Ring",
    "Brainstorm", "Ponder", "Sol Ring",
    "Dark Ritual", "Serra Angel", "Shivan Dragon",
    "Llanowar Elves", "Thoughtseize", "Lightning Bolt",
    "Birds of Paradise", "token:Goblin", "Forest",
]
UPSIDE_DOWN = {7}
STACK = ["Counterspell", "Lightning Bolt", "Lightning Bolt", "token:Goblin", "Ponder", "Birds of Paradise", "Brainstorm"]


def is_token(name):
    return name.startswith("token:")


def expected(names):
    counts = {}
    for n in names:
        if not is_token(n):  # Tokens zählt die App nicht
            counts[n] = counts.get(n, 0) + 1
    return counts


def card_image(name):
    path = OUT / ("card-" + "".join(c for c in name if c.isalnum()) + ".jpg")
    if not path.exists():
        if is_token(name):
            # aktueller Token-Rahmen ("Token Creature — Goblin")
            q = urllib.parse.urlencode({"q": f'!"{name[6:]}" t:token frame:2015 -is:fullart', "order": "released", "dir": "desc"})
            req = urllib.request.Request(f"https://api.scryfall.com/cards/search?{q}", headers=HEADERS)
            data = next(c for c in json.load(urllib.request.urlopen(req))["data"] if "image_uris" in c)
        else:
            q = urllib.parse.urlencode({"exact": name})
            req = urllib.request.Request(f"https://api.scryfall.com/cards/named?{q}", headers=HEADERS)
            data = json.load(urllib.request.urlopen(req))
        uris = data.get("image_uris") or data["card_faces"][0]["image_uris"]
        req = urllib.request.Request(uris["large"], headers=HEADERS)
        path.write_bytes(urllib.request.urlopen(req).read())
        time.sleep(0.12)
    return Image.open(path).convert("RGB")


def wood(w, h, seed=0):
    rng = np.random.default_rng(seed)
    y = np.linspace(0, 1, h)[:, None]
    x = np.linspace(0, 1, w)[None, :]
    grain = np.sin((x * 40 + np.sin(y * 7) * 2) * math.pi) * 0.5 + 0.5
    base = np.stack([110 + 40 * grain, 75 + 25 * grain, 45 + 15 * grain], -1)
    base += rng.normal(0, 6, (h, w, 1))
    return Image.fromarray(np.clip(base, 0, 255).astype(np.uint8))


def rounded(img, r):
    mask = Image.new("L", img.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, img.width - 1, img.height - 1], r, fill=255)
    out = img.convert("RGBA")
    out.putalpha(mask)
    return out


def write_y4m(path, frames):
    with open(path, "wb") as f:
        f.write(f"YUV4MPEG2 W{W} H{H} F{FPS}:1 Ip A1:1 C420jpeg\n".encode())
        for fr in frames:
            a = np.asarray(fr.convert("RGB")).astype(np.float32)
            r, g, b = a[..., 0], a[..., 1], a[..., 2]
            yy = 0.299 * r + 0.587 * g + 0.114 * b
            u = -0.168736 * r - 0.331264 * g + 0.5 * b + 128
            v = 0.5 * r - 0.418688 * g - 0.081312 * b + 128
            u = u.reshape(H // 2, 2, W // 2, 2).mean((1, 3))
            v = v.reshape(H // 2, 2, W // 2, 2).mean((1, 3))
            f.write(b"FRAME\n")
            for p in (yy, u, v):
                f.write(np.clip(p, 0, 255).astype(np.uint8).tobytes())


def finish(frame, rng):
    # leichte Unschärfe + Rauschen + Helligkeitsverlauf wie bei einer Handykamera
    frame = frame.filter(ImageFilter.GaussianBlur(0.6))
    a = np.asarray(frame).astype(np.float32)
    grad = np.linspace(1.05, 0.9, H)[:, None, None]
    a = a * grad + rng.normal(0, 3, a.shape)
    return Image.fromarray(np.clip(a, 0, 255).astype(np.uint8))


def make_spread():
    rng = np.random.default_rng(1)
    cw = 360
    ch = round(cw * 936 / 672)
    cols, sx, sy = 3, 430, 560
    rows = math.ceil(len(SPREAD) / cols)
    tw, th = 80 + cols * sx, 80 + rows * sy
    table = wood(tw, th, 1).convert("RGBA")
    random.seed(3)
    for i, name in enumerate(SPREAD):
        img = rounded(card_image(name).resize((cw, ch), Image.LANCZOS), 18)
        rot = random.uniform(-5, 5) + (180 if i in UPSIDE_DOWN else 0)
        img = img.rotate(rot, expand=True, resample=Image.BICUBIC)
        x = 60 + (i % cols) * sx + random.randint(-8, 8)
        y = 50 + (i // cols) * sy + random.randint(-8, 8)
        table.alpha_composite(img, (x, y))
    table = table.convert("RGB")
    table.save(OUT / "spread-table.jpg", quality=85)
    # Kamera sieht 900x1600 Tischpixel (Maßstab 0.8); Schlangenlinie
    vw, vh = 900, 1600
    path = []
    xs = [vw / 2 + 20, tw - vw / 2 - 20]
    y0, y1 = vh / 2 + 10, th - vh / 2 - 10
    steps = round(45 * rows / 4)  # gleiche Schwenkgeschwindigkeit wie bei 4 Reihen
    for k, xc in enumerate(xs):
        ys = np.linspace(y0, y1, steps) if k % 2 == 0 else np.linspace(y1, y0, steps)
        for j, yc in enumerate(ys):
            path.append((xc, yc, 0.03 * math.sin(j / 6)))
        if k == 0:  # Übergang zur rechten Spalte
            for t in np.linspace(0, 1, 10)[1:-1]:
                path.append((xs[0] + (xs[1] - xs[0]) * t, y1, 0))
    frames = []
    for (xc, yc, ang) in path:
        # affine Abbildung Ausgabepixel -> Tischpixel
        s = vw / W
        c, si = math.cos(ang) * s, math.sin(ang) * s
        a, b, d, e = c, -si, si, c
        cx, cy = xc - (a * W / 2 + b * H / 2), yc - (d * W / 2 + e * H / 2)
        fr = table.transform((W, H), Image.AFFINE, (a, b, cx, d, e, cy), resample=Image.BILINEAR)
        frames.append(finish(fr, rng))
    write_y4m(OUT / "spread.y4m", frames)
    (OUT / "spread.expected.json").write_text(json.dumps(expected(SPREAD), indent=1))
    (OUT / "spread.duration.json").write_text(json.dumps({"content_s": len(frames) / FPS, "total_s": len(frames) / FPS}))
    print("spread:", len(frames), "Frames,", len(frames) / FPS, "s")


def make_stack():
    rng = np.random.default_rng(2)
    bg = wood(W, H, 5)
    cw = 540
    ch = round(cw * 936 / 672)
    x0, y0 = (W - cw) // 2, (H - ch) // 2 - 30
    frames = []
    hold, swap = 18, 6  # 3,6 s pro Karte, 1,2 s Wechsel
    under = None
    for idx, name in enumerate(STACK):
        card = rounded(card_image(name).resize((cw, ch), Image.LANCZOS), 24)
        for k in range(hold):
            fr = bg.copy().convert("RGBA")
            fr.alpha_composite(card, (x0 + int(rng.integers(-3, 4)), y0 + int(rng.integers(-3, 4))))
            frames.append(finish(fr.convert("RGB"), rng))
        nxt = STACK[idx + 1] if idx + 1 < len(STACK) else None
        nxt_img = rounded(card_image(nxt).resize((cw, ch), Image.LANCZOS), 24) if nxt else None
        for k in range(swap):
            # Hand zieht die oberste Karte nach rechts weg, darunter liegt die nächste
            t = (k + 1) / (swap + 1)
            fr = bg.copy().convert("RGBA")
            if nxt_img:
                fr.alpha_composite(nxt_img, (x0, y0))
            fr.alpha_composite(card.rotate(-12 * t, expand=True), (x0 + int(t * 700), y0 - int(t * 80)))
            d = ImageDraw.Draw(fr)
            hx, hy = x0 + int(t * 700) + 120, y0 + 200
            d.ellipse([hx - 160, hy - 220, hx + 160, hy + 260], fill=(214, 170, 140, 255))
            frames.append(finish(fr.convert("RGB").filter(ImageFilter.GaussianBlur(2.5)), rng))
    # Ende: leerer Tisch
    for k in range(25):
        frames.append(finish(bg.copy(), rng))
    write_y4m(OUT / "stack.y4m", frames)
    (OUT / "stack.expected.json").write_text(json.dumps(expected(STACK), indent=1))
    (OUT / "stack.duration.json").write_text(json.dumps({"content_s": (len(frames) - 25) / FPS, "total_s": len(frames) / FPS}))
    print("stack:", len(frames), "Frames,", len(frames) / FPS, "s")


if __name__ == "__main__":
    make_spread()
    make_stack()
