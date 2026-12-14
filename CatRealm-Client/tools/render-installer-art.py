"""Render the dark CatRealm installer artwork for Sparky and Sushi.

The custom NSIS pages (see build/installer/catrealm-installer-ui.nsh) draw each
page as one full-window background bitmap with a few live controls on top. This
script renders those bitmaps at several DPI scales, plus the stock MUI2 sidebar
and header bitmaps that the uninstallers still use.

Design source: docs/installer-mockups/nsis-installer-mockup.html

Usage (from the repo root, Windows, Pillow installed):
    python CatRealm-Client/tools/render-installer-art.py

Outputs are committed; rerun only when the design changes. Layout numbers are
mirrored in catrealm-installer-ui.nsh (CRUI_* defines), so change both together.
"""

from __future__ import annotations

import math
import os
import random
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

REPO = Path(__file__).resolve().parents[2]
ICON = REPO / "CatRealm-Client" / "public" / "CatRealm-512.png"
FONTS = Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts"

OUT = {
    "sparky": REPO / "CatRealm-Client" / "build" / "installer" / "sparky",
    "sushi": REPO / "CatRealm-Client-Tauri2-Rust" / "src-tauri" / "installer",
}

SCALES = [100, 125, 150, 175, 200]
SS = 3  # supersampling factor for anti-aliased shapes

# ── Layout at 100% (client pixels). Mirrored in the .nsh. ────────────────
W, H = 720, 480
SIDE = 228
FOOT_Y = 416
X0, X1 = 262, 686
BTN_Y, BTN_H = 430, 36
BTN_PRIMARY = (600, 100)  # x, width
BTN_GHOST = (498, 92)
CARD_Y = 170
ROW1_H, ROW2_H = 62, 84
PATH_FIELD = (318, 264, 584, 294)  # x0, y0, x1, y1
BROWSE = (592, 264, 670, 294)
CHECK1_Y, CHECK2_Y = 334, 362
READY_CHECK_Y = 230
PROG_STATUS_Y = 156
BAR_Y = 182
LOG_BOX = (262, 206, 686, 342)
BADGE_W = 136
UPDATE_BADGE_W = 232  # live "UPDATING  1.9.7 → 1.9.8" text sits inside

BG = (0x15, 0x11, 0x1F)
TEXT = (0xF2, 0xF3, 0xF5)
TEXT2 = (0xB5, 0xBA, 0xC1)
MUTED = (0x6D, 0x6F, 0x78)

THEMES = {
    "sparky": dict(
        name="Sparky",
        accent=(0x7C, 0x5C, 0xFF),
        soft=(0xB9, 0xA6, 0xFF),
        ink=(0xFF, 0xFF, 0xFF),
        side_top=(0x3A, 0x24, 0x70),
        side_bot=(0x1A, 0x12, 0x33),
        orb2=(103, 232, 249, 0.16),
        tagline="The familiar CatRealm desktop experience, with everything built in.",
    ),
    "sushi": dict(
        name="Sushi",
        accent=(0xFF, 0x8A, 0x3D),
        soft=(0xFF, 0xC0, 0x8A),
        ink=(0x2A, 0x12, 0x06),
        side_top=(0x6A, 0x2F, 0x14),
        side_bot=(0x22, 0x12, 0x0F),
        orb2=(255, 196, 92, 0.18),
        tagline="A lighter, faster CatRealm desktop experience.",
    ),
}


def font(name: str, size: float) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(str(FONTS / name), max(1, round(size)))


def mix(a, b, t):
    return tuple(round(a[i] * (1 - t) + b[i] * t) for i in range(3))


def rgba(c, a):
    return (c[0], c[1], c[2], round(255 * a))


class Canvas:
    """RGBA canvas in supersampled pixels; all public coords are 100% px."""

    def __init__(self, w, h, scale):
        self.k = scale / 100 * SS
        self.img = Image.new("RGBA", (round(w * self.k), round(h * self.k)), rgba(BG, 1))

    def p(self, v):
        return round(v * self.k)

    def box(self, b):
        return [self.p(b[0]), self.p(b[1]), self.p(b[2]) - 1, self.p(b[3]) - 1]

    def layer(self):
        return Image.new("RGBA", self.img.size, (0, 0, 0, 0))

    def put(self, layer):
        self.img = Image.alpha_composite(self.img, layer)

    def rrect(self, b, r, fill=None, outline=None, width=1):
        lay = self.layer()
        d = ImageDraw.Draw(lay)
        d.rounded_rectangle(self.box(b), radius=self.p(r), fill=fill, outline=outline,
                            width=max(1, self.p(width)) if outline else 0)
        self.put(lay)

    def ellipse(self, b, fill=None, outline=None, width=1):
        lay = self.layer()
        d = ImageDraw.Draw(lay)
        d.ellipse(self.box(b), fill=fill, outline=outline, width=max(1, self.p(width)) if outline else 0)
        self.put(lay)

    def glow(self, b, r, color, blur):
        lay = self.layer()
        ImageDraw.Draw(lay).rounded_rectangle(self.box(b), radius=self.p(r), fill=color)
        self.put(lay.filter(ImageFilter.GaussianBlur(self.p(blur) / 2)))

    def radial(self, cx, cy, rx, ry, color, alpha, stop, clip=None):
        """CSS-style radial gradient: alpha at centre fading to 0 at `stop`."""
        w, h = self.img.size
        small = 4  # compute at reduced resolution, then upscale (smooth anyway)
        sw, sh = max(1, w // small), max(1, h // small)
        mask = Image.new("L", (sw, sh), 0)
        px = mask.load()
        for y in range(sh):
            fy = ((y + 0.5) * small / self.k - cy) / ry
            for x in range(sw):
                fx = ((x + 0.5) * small / self.k - cx) / rx
                dist = math.sqrt(fx * fx + fy * fy)
                t = max(0.0, 1 - dist / stop)
                px[x, y] = round(255 * alpha * t)
        mask = mask.resize((w, h), Image.BILINEAR)
        lay = Image.new("RGBA", (w, h), rgba(color, 1))
        lay.putalpha(mask)
        if clip:
            cm = Image.new("L", (w, h), 0)
            ImageDraw.Draw(cm).rectangle(self.box(clip), fill=255)
            lay.putalpha(Image.composite(lay.getchannel("A"), Image.new("L", (w, h), 0), cm))
        self.put(lay)

    def text(self, xy, s, fnt_name, size, color, tracking=0.0, anchor="la"):
        f = font(fnt_name, size * self.k)
        lay = self.layer()
        d = ImageDraw.Draw(lay)
        x, y = self.p(xy[0]), self.p(xy[1])
        if anchor == "ra":
            x -= self.text_width(s, fnt_name, size, tracking)
        elif anchor == "ma":
            x -= self.text_width(s, fnt_name, size, tracking) // 2
        if tracking:
            for ch in s:
                d.text((x, y), ch, font=f, fill=color)
                x += f.getlength(ch) + tracking * size * self.k
        else:
            d.text((x, y), s, font=f, fill=color)
        self.put(lay)

    def text_width(self, s, fnt_name, size, tracking=0.0):
        f = font(fnt_name, size * self.k)
        return round(f.getlength(s) + (tracking * size * self.k * len(s) if tracking else 0))

    def wrap(self, xy, s, fnt_name, size, color, max_w, line_h):
        f = font(fnt_name, size * self.k)
        words, line, y = s.split(), "", xy[1]
        for wd in words:
            test = (line + " " + wd).strip()
            if f.getlength(test) > self.p(max_w) and line:
                self.text((xy[0], y), line, fnt_name, size, color)
                line, y = wd, y + line_h
            else:
                line = test
        if line:
            self.text((xy[0], y), line, fnt_name, size, color)

    def image(self, im, b):
        im = im.resize((self.p(b[2]) - self.p(b[0]), self.p(b[3]) - self.p(b[1])), Image.LANCZOS)
        lay = self.layer()
        lay.paste(im, (self.p(b[0]), self.p(b[1])), im)
        self.put(lay)

    def final(self):
        w, h = self.img.size
        return self.img.resize((round(w / SS), round(h / SS)), Image.LANCZOS).convert("RGB")


def stars(c: Canvas, b, seed, density=1.0):
    rnd = random.Random(seed)
    x0, y0, x1, y1 = b
    n = int((x1 - x0) * (y1 - y0) / 1400 * density)
    tints = [(255, 255, 255), (222, 229, 255), (214, 195, 255), (197, 241, 255)]
    lay = c.layer()
    d = ImageDraw.Draw(lay)
    for _ in range(n):
        x = rnd.uniform(x0, x1)
        y = rnd.uniform(y0, y1)
        r = rnd.choice([0.5, 0.6, 0.7, 0.8, 1.0, 1.2])
        a = rnd.uniform(0.35, 0.85)
        col = rgba(rnd.choice(tints), a)
        d.ellipse([c.p(x - r), c.p(y - r), c.p(x + r), c.p(y + r)], fill=col)
    c.put(lay.filter(ImageFilter.GaussianBlur(c.p(0.35))))


def linear(c: Canvas, b, top, bot, angle_deg=170, stop=0.78):
    x0, y0, x1, y1 = b
    w, h = x1 - x0, y1 - y0
    a = math.radians(angle_deg)
    vx, vy = math.sin(a), -math.cos(a)
    length = abs(w * vx) + abs(h * vy)
    # compute at 1 px per CSS px, then upscale (the gradient is smooth)
    gw, gh = max(1, round(w)), max(1, round(h))
    grad = Image.new("RGBA", (gw, gh))
    px = grad.load()
    for yy in range(gh):
        for xx in range(gw):
            fx = xx + 0.5 - w / 2
            fy = yy + 0.5 - h / 2
            t = (fx * vx + fy * vy) / length + 0.5
            t = min(1.0, max(0.0, t / stop))
            px[xx, yy] = rgba(mix(top, bot, t), 1)
    grad = grad.resize((c.p(w), c.p(h)), Image.BILINEAR)
    lay = c.layer()
    lay.paste(grad, (c.p(x0), c.p(y0)))
    c.put(lay)


def check_mark(c: Canvas, b, color, width):
    x0, y0, x1, y1 = b
    w, h = x1 - x0, y1 - y0
    pts = [(x0 + w * 0.17, y0 + h * 0.54), (x0 + w * 0.40, y0 + h * 0.76), (x0 + w * 0.84, y0 + h * 0.29)]
    lay = c.layer()
    ImageDraw.Draw(lay).line([(c.p(x), c.p(y)) for x, y in pts], fill=color, width=max(1, c.p(width)), joint="curve")
    c.put(lay)


def icon_glyph(c: Canvas, kind, b, color):
    """Tiny line icons for the card rows (person / folder)."""
    x0, y0, x1, y1 = b
    lay = c.layer()
    d = ImageDraw.Draw(lay)
    lw = max(1, c.p(1.6))
    if kind == "person":
        cx = (x0 + x1) / 2
        d.ellipse([c.p(cx - 3), c.p(y0 + 2), c.p(cx + 3), c.p(y0 + 8)], outline=color, width=lw)
        d.arc([c.p(cx - 6), c.p(y0 + 10), c.p(cx + 6), c.p(y0 + 22)], 180, 360, fill=color, width=lw)
    else:
        d.rounded_rectangle([c.p(x0 + 1), c.p(y0 + 3), c.p(x1 - 1), c.p(y1 - 2)], radius=c.p(2), outline=color, width=lw)
        d.line([c.p(x0 + 1), c.p(y0 + 6), c.p(x0 + 6), c.p(y0 + 6)], fill=color, width=lw)
    c.put(lay)


# ── Shared pieces ────────────────────────────────────────────────────────

def sidebar(c: Canvas, t, step, icon, labels=("Welcome", "Installing", "Ready")):
    linear(c, (0, 0, SIDE, H), t["side_top"], t["side_bot"])
    c.radial(30, 80, 150, 150, t["accent"], 0.35, 0.68, clip=(0, 0, SIDE, H))
    c.radial(SIDE + 10, H - 40, 120, 120, t["orb2"][:3], t["orb2"][3], 0.70, clip=(0, 0, SIDE, H))
    stars(c, (0, 0, SIDE, H), seed=7, density=1.1)
    # app icon tile
    tile = (22, 28, 126, 132)
    c.glow((tile[0] + 4, tile[1] + 10, tile[2] - 4, tile[3] + 6), 26, (0, 0, 0, 150), 30)
    c.glow(tile, 26, rgba(t["accent"], 0.35), 30)
    c.rrect(tile, 26, fill=(255, 255, 255, 18), outline=(255, 255, 255, 36), width=1)
    c.image(icon, (32, 38, 116, 122))
    c.text((22, 150), t["name"], "segoeuib.ttf", 26, rgba(TEXT, 1))
    c.text((22, 186), "CATREALM DESKTOP", "segoeuib.ttf", 11, rgba(t["soft"], 1), tracking=0.18)
    # steps
    top = H - 22 - (3 * 36 + 8)
    for i, label in enumerate(labels):
        y = top + i * 40
        state = "active" if i == step else ("done" if i < step else "todo")
        if state == "active":
            c.rrect((22, y, SIDE - 22, y + 36), 8, fill=(255, 255, 255, 18))
        circ = (30, y + 7, 52, y + 29)
        if state == "active":
            c.glow(circ, 11, rgba(t["accent"], 0.35), 12)
            c.ellipse(circ, fill=rgba(t["accent"], 1))
            c.text((41, y + 10.5), str(i + 1), "segoeuib.ttf", 11, rgba(t["ink"], 1), anchor="ma")
            col = rgba(TEXT, 1)
            fnt = "seguisb.ttf"
        elif state == "done":
            c.ellipse(circ, fill=(255, 255, 255, 31))
            check_mark(c, (35, y + 12, 47, y + 24), rgba(t["soft"], 1), 1.8)
            col, fnt = (255, 255, 255, 204), "segoeui.ttf"
        else:
            c.ellipse(circ, outline=(255, 255, 255, 72), width=1.5)
            c.text((41, y + 10.5), str(i + 1), "segoeuib.ttf", 11, (255, 255, 255, 150), anchor="ma")
            col, fnt = (255, 255, 255, 140), "segoeui.ttf"
        c.text((62, y + 8.5), label, fnt, 13.5, col)
    # divider
    c.rrect((SIDE - 1, 0, SIDE, H), 0, fill=(255, 255, 255, 18))


def main_bg(c: Canvas, t):
    c.radial(W, 0, 520, 260, t["accent"], 0.12, 0.70, clip=(SIDE, 0, W, H))


def badge(c: Canvas, t, y, text=None, x=X0, width=None):
    flat = mix(BG, t["accent"], 0.12)
    if text is not None:
        width = 10 + 6 + 6 + c.text_width(text, "segoeuib.ttf", 11, 0.06) / c.k + 10
    c.rrect((x, y, x + width, y + 24), 12, fill=rgba(flat, 1), outline=rgba(t["accent"], 0.20), width=1)
    c.ellipse((x + 10, y + 9, x + 16, y + 15), fill=rgba(t["accent"], 1))
    if text:
        c.text((x + 22, y + 5), text, "segoeuib.ttf", 11, rgba(t["soft"], 1), tracking=0.06)
    return flat


def footer(c: Canvas, t, buttons):
    c.rrect((SIDE, FOOT_Y, W, H), 0, fill=(9, 7, 15, 64))
    c.rrect((SIDE, FOOT_Y, W, FOOT_Y + 1), 0, fill=(255, 255, 255, 18))
    c.text((X0, FOOT_Y + 25), f"CatRealm · {t['name']}", "segoeui.ttf", 12, rgba(MUTED, 1))
    for kind, label, (x, w), enabled in buttons:
        b = (x, BTN_Y, x + w, BTN_Y + BTN_H)
        op = 1.0 if enabled else 0.4
        if kind == "primary":
            if enabled:
                c.glow((b[0] + 4, b[1] + 6, b[2] - 4, b[3] + 4), 9, rgba(t["accent"], 0.35), 18)
            c.rrect(b, 9, fill=rgba(mix(BG, t["accent"], op), 1))
            col = rgba(mix(BG, t["ink"], op), 1)
        else:
            c.rrect(b, 9, fill=(255, 255, 255, round(10 * op)), outline=(255, 255, 255, round(31 * op)), width=1)
            col = rgba(mix(BG, TEXT, op), 1)
        c.text(((b[0] + b[2]) / 2, BTN_Y + 9), label, "segoeuib.ttf", 13, col, anchor="ma")


def checkbox_label(c: Canvas, y, label):
    c.text((X0 + 28, y), label, "segoeui.ttf", 13.5, rgba(TEXT, 1))


# ── Pages ────────────────────────────────────────────────────────────────

def page_welcome(t, scale, icon):
    c = Canvas(W, H, scale)
    main_bg(c, t)
    sidebar(c, t, 0, icon)
    badge(c, t, 30, x=X0, width=BADGE_W)
    c.text((X0, 62), f"Install {t['name']}", "segoeuib.ttf", 30, rgba(TEXT, 1))
    c.wrap((X0, 112), t["tagline"], "segoeui.ttf", 14.5, rgba(TEXT2, 1), X1 - X0, 22)
    # card
    card_fill = (30, 25, 48, 158)
    c.rrect((X0, CARD_Y, X1, CARD_Y + ROW1_H + ROW2_H), 12, fill=card_fill, outline=(255, 255, 255, 20), width=1)
    c.rrect((X0 + 1, CARD_Y + ROW1_H, X1 - 1, CARD_Y + ROW1_H + 1), 0, fill=(255, 255, 255, 15))
    for i, (kind, ty) in enumerate([("person", CARD_Y + 14), ("folder", CARD_Y + ROW1_H + 14)]):
        ib = (X0 + 16, ty, X0 + 44, ty + 28)
        c.rrect(ib, 8, fill=rgba(t["accent"], 0.20))
        icon_glyph(c, kind, (ib[0] + 7, ib[1] + 5, ib[2] - 7, ib[3] - 5), rgba(t["soft"], 1))
    c.text((X0 + 56, CARD_Y + 13), "Install for your Windows account", "segoeuib.ttf", 13.5, rgba(TEXT, 1))
    c.text((X0 + 56, CARD_Y + 33), "No administrator access needed", "segoeui.ttf", 12.5, rgba(TEXT2, 1))
    c.text((X0 + 56, CARD_Y + ROW1_H + 12), "Install location", "segoeuib.ttf", 13.5, rgba(TEXT, 1))
    c.rrect(PATH_FIELD, 7, fill=rgba(path_field_color(), 1), outline=(255, 255, 255, 18), width=1)
    c.rrect(BROWSE, 7, fill=(255, 255, 255, 15), outline=(255, 255, 255, 26), width=1)
    c.text(((BROWSE[0] + BROWSE[2]) / 2, BROWSE[1] + 6.5), "Browse…", "seguisb.ttf", 12, rgba(TEXT, 1), anchor="ma")
    checkbox_label(c, CHECK1_Y - 0.5, "Create a desktop shortcut")
    checkbox_label(c, CHECK2_Y - 0.5, f"Start {t['name']} when I sign in")
    footer(c, t, [("ghost", "Cancel", BTN_GHOST, True), ("primary", "Install", BTN_PRIMARY, True)])
    return c.final()


def path_field_color():
    # rgba(9,7,15,.5) over the card over the page
    card = mix(BG, (30, 25, 48), 158 / 255)
    return mix(card, (9, 7, 15), 0.5)


def log_color():
    return mix(BG, (9, 7, 15), 0.5)


def page_installing(t, scale, icon):
    c = Canvas(W, H, scale)
    main_bg(c, t)
    sidebar(c, t, 1, icon)
    badge(c, t, 30, "INSTALLING")
    c.text((X0, 62), f"Setting up {t['name']}", "segoeuib.ttf", 30, rgba(TEXT, 1))
    c.text((X0, 112), "Your settings stay in place. This only takes a moment.", "segoeui.ttf", 14.5, rgba(TEXT2, 1))
    # progress track (the live bar is a native control placed on top)
    c.rrect((X0, BAR_Y, X1, BAR_Y + 8), 4, fill=(255, 255, 255, 18))
    c.rrect(LOG_BOX, 10, fill=rgba(log_color(), 1), outline=(255, 255, 255, 15), width=1)
    footer(c, t, [("ghost", "Cancel", BTN_GHOST, False), ("primary", "Next", BTN_PRIMARY, False)])
    return c.final()


def page_updating(t, scale, icon):
    """Shown instead of Installing when the app updates itself (no buttons)."""
    c = Canvas(W, H, scale)
    main_bg(c, t)
    sidebar(c, t, 1, icon, labels=("Downloaded", "Updating", "Reopening"))
    badge(c, t, 30, x=X0, width=UPDATE_BADGE_W)
    c.text((X0, 62), f"Updating {t['name']}", "segoeuib.ttf", 30, rgba(TEXT, 1))
    c.text((X0, 112), f"Your settings stay in place. {t['name']} reopens when it's done.",
           "segoeui.ttf", 14.5, rgba(TEXT2, 1))
    c.rrect((X0, BAR_Y, X1, BAR_Y + 8), 4, fill=(255, 255, 255, 18))
    c.rrect(LOG_BOX, 10, fill=rgba(log_color(), 1), outline=(255, 255, 255, 15), width=1)
    footer(c, t, [])
    c.text((X1 + 14, FOOT_Y + 25), "This window closes on its own", "segoeui.ttf", 12, rgba(MUTED, 1), anchor="ra")
    return c.final()


def page_ready(t, scale, icon):
    c = Canvas(W, H, scale)
    main_bg(c, t)
    sidebar(c, t, 2, icon)
    circ = (X0, 30, X0 + 46, 76)
    c.glow(circ, 23, rgba(t["accent"], 0.20), 24)
    c.ellipse(circ, fill=rgba(mix(BG, t["accent"], 0.20), 1), outline=rgba(t["accent"], 0.35), width=1)
    check_mark(c, (X0 + 12, 42, X0 + 34, 64), rgba(t["soft"], 1), 2.6)
    badge(c, t, 26, "INSTALLED", x=X0 + 60)
    c.text((X0 + 60, 50), f"{t['name']} is ready", "segoeuib.ttf", 30, rgba(TEXT, 1))
    c.wrap((X0, 100), "You'll find it in the Start menu. Updates install quietly in the background.",
           "segoeui.ttf", 14.5, rgba(TEXT2, 1), X1 - X0, 22)
    tips = ["Sign in or create your CatRealm account", "Join a realm or add a friend to get started"]
    for i, tip in enumerate(tips):
        y = 162 + i * 30
        c.rrect((X0, y, X0 + 20, y + 20), 5, fill=(255, 255, 255, 18), outline=(255, 255, 255, 31), width=1)
        c.text((X0 + 10, y + 2.5), str(i + 1), "segoeuib.ttf", 11, rgba(TEXT, 1), anchor="ma")
        c.text((X0 + 30, y + 1), tip, "segoeui.ttf", 13, rgba(TEXT2, 1))
    checkbox_label(c, READY_CHECK_Y - 0.5, f"Launch {t['name']} now")
    footer(c, t, [("primary", "Finish", BTN_PRIMARY, True)])
    return c.final()


def checkbox(t, scale, on):
    c = Canvas(18, 18, scale)
    if on:
        c.rrect((0, 0, 18, 18), 5, fill=rgba(t["accent"], 1))
        check_mark(c, (3.5, 3.5, 14.5, 14.5), rgba(t["ink"], 1), 2.2)
    else:
        c.rrect((0, 0, 18, 18), 5, outline=(255, 255, 255, 77), width=1.5)
    return c.final()


def mui_sidebar(t, icon):
    c = Canvas(164, 314, 100)
    linear(c, (0, 0, 164, 314), t["side_top"], t["side_bot"], stop=0.8)
    c.radial(20, 60, 110, 110, t["accent"], 0.35, 0.68)
    c.radial(154, 314, 90, 90, t["orb2"][:3], t["orb2"][3], 0.70)
    stars(c, (0, 0, 164, 314), seed=11)
    c.image(icon, (16, 22, 80, 86))
    c.text((16, 94), t["name"], "segoeuib.ttf", 20, rgba(TEXT, 1))
    c.text((16, 122), "CATREALM DESKTOP", "segoeuib.ttf", 8.5, rgba(t["soft"], 1), tracking=0.18)
    c.text((16, 290), "catrealm.app", "segoeui.ttf", 9, (255, 255, 255, 115))
    return c.final()


def mui_header(t, icon):
    c = Canvas(150, 57, 100)
    linear(c, (0, 0, 150, 57), t["side_bot"], t["side_top"], angle_deg=100, stop=1.0)
    stars(c, (0, 0, 150, 57), seed=13)
    name_w = c.text_width(t["name"], "segoeuib.ttf", 13) / c.k
    x = 150 - 10 - name_w
    c.text((x, 18.5), t["name"], "segoeuib.ttf", 13, rgba(TEXT, 1))
    c.image(icon, (x - 7 - 34, 11.5, x - 7, 45.5))
    return c.final()


def hexcolor(c):
    return "0x%02X%02X%02X" % c


def main():
    icon = Image.open(ICON).convert("RGBA")
    for key, t in THEMES.items():
        out = OUT[key]
        (out / "ui").mkdir(parents=True, exist_ok=True)
        for s in SCALES:
            page_welcome(t, s, icon).save(out / "ui" / f"welcome-{s}.bmp")
            page_installing(t, s, icon).save(out / "ui" / f"installing-{s}.bmp")
            page_updating(t, s, icon).save(out / "ui" / f"updating-{s}.bmp")
            page_ready(t, s, icon).save(out / "ui" / f"ready-{s}.bmp")
            checkbox(t, s, True).save(out / "ui" / f"check-on-{s}.bmp")
            checkbox(t, s, False).save(out / "ui" / f"check-off-{s}.bmp")
        sidebar_name = "installerSidebar.bmp" if key == "sparky" else "installer-sidebar.bmp"
        header_name = "installerHeader.bmp" if key == "sparky" else "installer-header.bmp"
        mui_sidebar(t, icon).save(out / sidebar_name)
        mui_header(t, icon).save(out / header_name)
        # colours the .nsh needs for live controls (printed for reference)
        flat_badge = mix(BG, t["accent"], 0.12)
        print(key, "badge", hexcolor(flat_badge), "soft", hexcolor(t["soft"]), "accent", hexcolor(t["accent"]))
    print("path field", hexcolor(path_field_color()), "log", hexcolor(log_color()), "bg", hexcolor(BG))


if __name__ == "__main__":
    main()
