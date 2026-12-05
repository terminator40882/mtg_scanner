"""Erzeugt Testvideos (.y4m) für Chromiums Fake-Kamera aus Scryfall-Kartenbildern.

  spread.y4m: Kamerafahrt über 15 ausgelegte Karten (2x Lightning Bolt weit
              auseinander, 2x Sol Ring nebeneinander, eine Karte auf dem Kopf,
              ein Goblin-Token, Forest und Birds of Paradise)
  stack.y4m:  Karten werden nacheinander gezeigt und abgenommen, darunter
              zweimal Lightning Bolt direkt hintereinander und ein Goblin-Token
  spread-gap.y4m:   zwei Kartengruppen auf grünem Filz, dazwischen eine leere
                    Fläche breiter als das Kamerabild (3 Namen in beiden Gruppen)
  spread-blank.y4m: dasselbe auf völlig einfarbigem Untergrund (nur Rauschen):
                    in der Lücke findet das Tracking garantiert keine Punkte

  lands.y4m:  Standardländer und Länder, die wie ihr Untertyp heißen (Island ×3,
              eine davon Full-Art, eine auf dem Kopf; Snow-Covered Island, Plains,
              Urza's Mine, Desert, Dryad Arbor): Die Typzeile ("Basic Land —
              Island") darf nicht als weitere Karte zählen
  spread-close.y4m: Nahaufnahme auf schwach strukturiertem Filz, Karten weit
              auseinander, immer nur eine Karte im Bild (Drift ohne zweite
              Karte zum Ausrichten)

"Name@suche" wählt einen bestimmten Druck über die Scryfall-Suche
("Island@is:fullart"). Tokens ("token:Goblin") werden nicht gezählt. Birds of Paradise ("Creature —
Bird") und Forest ("Basic Land — Forest") prüfen, dass die Typzeile nicht als
Kartenname gelesen wird (früher: "Creature Bond").

Die Kartenbilder werden zur Laufzeit von Scryfall geladen und nicht ins Repo
eingecheckt. Nutzung: python tests/e2e/make_videos.py <ausgabe-ordner> [video ...]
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
# Zwei Gruppen (je 3x2), Sol Ring, Lightning Bolt und Forest liegen in beiden
GAP_A = ["Sol Ring", "Ponder", "Counterspell", "Forest", "Brainstorm", "Lightning Bolt"]
GAP_B = ["Dark Ritual", "Lightning Bolt", "Serra Angel", "Sol Ring", "Thoughtseize", "Forest"]
LANDS = [
    "Island", "Plains", "Island@is:fullart unique:prints set:znr",
    "Snow-Covered Island", "Urza's Mine", "Island",
    "Desert", "Dryad Arbor", "Lightning Bolt",
]
LANDS_UPSIDE_DOWN = {5}
CLOSE = ["Lightning Bolt", "Counterspell", "Sol Ring", "Ponder", "Brainstorm"]


def is_token(name):
    return name.startswith("token:")


def base_name(name):
    return name.split("@")[0]


def expected(names):
    counts = {}
    for n in names:
        if not is_token(n):  # Tokens zählt die App nicht
            counts[base_name(n)] = counts.get(base_name(n), 0) + 1
    return counts


def card_image(name):
    path = OUT / ("card-" + "".join(c for c in name if c.isalnum()) + ".jpg")
    if not path.exists():
        if "@" in name:
            # bestimmter Druck: erster Treffer der Suche
            n, query = name.split("@", 1)
            q = urllib.parse.urlencode({"q": f'!"{n}" {query}', "order": "released", "dir": "desc"})
            req = urllib.request.Request(f"https://api.scryfall.com/cards/search?{q}", headers=HEADERS)
            data = next(c for c in json.load(urllib.request.urlopen(req))["data"] if "image_uris" in c)
        elif is_token(name):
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


def felt(w, h, seed=0, sigma=2.5):
    # grüner Filz: feine Fasern (Standardabweichung sigma Graustufen) und ein
    # sanfter Helligkeitsverlauf; sigma=0 ergibt eine völlig glatte Fläche
    rng = np.random.default_rng(seed)
    fib = Image.fromarray(rng.normal(0, 1, (h // 2, w // 2)).astype(np.float32), "F").resize((w, h), Image.BILINEAR)
    fib = np.asarray(fib)
    fib = fib / (fib.std() or 1) * sigma
    y = np.linspace(0, 1, h)[:, None]
    x = np.linspace(0, 1, w)[None, :]
    shade = 4 * np.sin(x * 3.1 + y * 1.7) + 3 * np.cos(y * 2.3)
    base = np.stack([40 + 0 * x * y, 96 + 0 * x * y, 66 + 0 * x * y], -1)
    return Image.fromarray(np.clip(base + (fib + shade)[..., None], 0, 255).astype(np.uint8))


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


def make_spread(out="spread", names=SPREAD, upside=UPSIDE_DOWN):
    rng = np.random.default_rng(1)
    cw = 360
    ch = round(cw * 936 / 672)
    cols, sx, sy = 3, 430, 560
    rows = math.ceil(len(names) / cols)
    tw, th = 80 + cols * sx, 80 + rows * sy
    table = wood(tw, th, 1).convert("RGBA")
    random.seed(3)
    for i, name in enumerate(names):
        img = rounded(card_image(name).resize((cw, ch), Image.LANCZOS), 18)
        rot = random.uniform(-5, 5) + (180 if i in upside else 0)
        img = img.rotate(rot, expand=True, resample=Image.BICUBIC)
        x = 60 + (i % cols) * sx + random.randint(-8, 8)
        y = 50 + (i // cols) * sy + random.randint(-8, 8)
        table.alpha_composite(img, (x, y))
    table = table.convert("RGB")
    table.save(OUT / f"{out}-table.jpg", quality=85)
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
    write_y4m(OUT / f"{out}.y4m", frames)
    (OUT / f"{out}.expected.json").write_text(json.dumps(expected(names), indent=1))
    (OUT / f"{out}.duration.json").write_text(json.dumps({"content_s": len(frames) / FPS, "total_s": len(frames) / FPS}))
    print(f"{out}:", len(frames), "Frames,", len(frames) / FPS, "s")


def make_spread_close():
    # Karten in einer Reihe, 1,4 Kartenbreiten Abstand, auf schwach
    # strukturiertem Filz; die Kamera sieht nur ~1,3 Kartenbreiten und fährt
    # zweimal hin und zurück (zwischen den Karten kaum Tracking-Punkte)
    rng = np.random.default_rng(6)
    cw = 360
    ch = round(cw * 936 / 672)
    sx = round(cw * 2.4)
    vw = 480
    vh = round(vw * H / W)
    tw, th = 2 * 200 + (len(CLOSE) - 1) * sx + cw, ch + 600
    table = felt(tw, th, 9, 1.0).convert("RGBA")
    random.seed(7)
    for i, n in enumerate(CLOSE):
        img = rounded(card_image(n).resize((cw, ch), Image.LANCZOS), 18)
        img = img.rotate(random.uniform(-3, 3), expand=True, resample=Image.BICUBIC)
        table.alpha_composite(img, (200 + i * sx, 300 + random.randint(-10, 10)))
    table = table.convert("RGB")
    table.save(OUT / "spread-close-table.jpg", quality=85)
    xs = np.arange(200 + cw / 2, tw - 200 - cw / 2 + 1, 24.0)
    path = list(xs) + list(xs[::-1][1:-1])
    yc = 300 + vh / 2 - 40
    frames = [camera_frame(table, xc, yc + 10 * math.sin(j / 8), 0.02 * math.sin(j / 6), vw, rng) for j, xc in enumerate(path)]
    write_y4m(OUT / "spread-close.y4m", frames)
    (OUT / "spread-close.expected.json").write_text(json.dumps(expected(CLOSE), indent=1))
    (OUT / "spread-close.duration.json").write_text(json.dumps({"content_s": len(frames) / FPS, "total_s": len(frames) / FPS}))
    print("spread-close:", len(frames), "Frames,", len(frames) / FPS, "s")


def camera_frame(table, xc, yc, ang, vw, rng):
    # affine Abbildung Ausgabepixel -> Tischpixel (Kamera sieht vw Tischpixel breit)
    s = vw / W
    c, si = math.cos(ang) * s, math.sin(ang) * s
    a, b, d, e = c, -si, si, c
    cx, cy = xc - (a * W / 2 + b * H / 2), yc - (d * W / 2 + e * H / 2)
    return finish(table.transform((W, H), Image.AFFINE, (a, b, cx, d, e, cy), resample=Image.BILINEAR), rng)


def make_spread_gap(name, sigma):
    # Gruppe A links, Gruppe B rechts, dazwischen 1,5 Bildbreiten leerer Filz.
    # Kamera fährt A -> Lücke -> B -> zurück (Video-Schleife beginnt wieder bei A)
    rng = np.random.default_rng(4)
    cw = 360
    ch = round(cw * 936 / 672)
    sx, sy = 430, 560
    vw, vh = 900, 1600
    gw = 2 * sx + cw  # Breite einer Gruppe
    gap = round(1.5 * vw)
    tw, th = 60 + gw + gap + gw + 60, 1700
    gy = (th - (sy + ch)) // 2
    table = felt(tw, th, 7, sigma).convert("RGBA")
    random.seed(5)
    for g, (names, gx) in enumerate([(GAP_A, 60), (GAP_B, 60 + gw + gap)]):
        for i, n in enumerate(names):
            img = rounded(card_image(n).resize((cw, ch), Image.LANCZOS), 18)
            img = img.rotate(random.uniform(-4, 4), expand=True, resample=Image.BICUBIC)
            table.alpha_composite(img, (gx + (i % 3) * sx + random.randint(-8, 8), gy + (i // 3) * sy + random.randint(-8, 8)))
    table = table.convert("RGB")
    table.save(OUT / f"{name}-table.jpg", quality=85)
    xs = np.arange(vw / 2 + 20, tw - vw / 2 - 20, 30.0)
    path = list(xs) + list(xs[::-1][1:-1])
    frames = [camera_frame(table, xc, th / 2 + 15 * math.sin(j / 9), 0.02 * math.sin(j / 7), vw, rng) for j, xc in enumerate(path)]
    write_y4m(OUT / f"{name}.y4m", frames)
    (OUT / f"{name}.expected.json").write_text(json.dumps(expected(GAP_A + GAP_B), indent=1))
    (OUT / f"{name}.duration.json").write_text(json.dumps({"content_s": len(frames) / FPS, "total_s": len(frames) / FPS}))
    print(f"{name}:", len(frames), "Frames,", len(frames) / FPS, "s")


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
    only = sys.argv[2:]  # optional: nur bestimmte Videos erzeugen
    jobs = {
        "spread": make_spread,
        "stack": make_stack,
        "spread-gap": lambda: make_spread_gap("spread-gap", 2.5),
        "spread-blank": lambda: make_spread_gap("spread-blank", 0.0),
        "lands": lambda: make_spread("lands", LANDS, LANDS_UPSIDE_DOWN),
        "spread-close": make_spread_close,
    }
    for key, job in jobs.items():
        if not only or key in only:
            job()
