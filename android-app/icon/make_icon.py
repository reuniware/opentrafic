"""Generates the OpenTrafic launcher icon (original design) and resizes it for Android."""
import math
import os
from PIL import Image, ImageDraw, ImageFilter

S = 1024
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RES = os.path.join(ROOT, "app", "src", "main", "res")


def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))


def gradient():
    c1, c2, c3 = (16, 32, 64), (30, 107, 255), (56, 180, 255)
    g = Image.new("RGB", (S, S))
    px = g.load()
    for y in range(S):
        for x in range(S):
            t = (x + y) / (2.0 * S)
            px[x, y] = lerp(c1, c2, t / 0.55) if t < 0.55 else lerp(c2, c3, (t - 0.55) / 0.45)
    return g


def bezier(p0, p1, p2, p3, n=240):
    pts = []
    for i in range(n + 1):
        t = i / n
        u = 1 - t
        x = u ** 3 * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t ** 3 * p3[0]
        y = u ** 3 * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t ** 3 * p3[1]
        pts.append((x, y))
    return pts


def main():
    bg = gradient()
    img = bg.convert("RGBA")

    # ---- épingle de localisation blanche (originale) ----
    cx, cy, r = 512, 438, 282
    tip = (512, 872)
    d = tip[1] - cy
    a = math.asin(r / d)
    L = math.sqrt(d * d - r * r)
    tx = L * math.sin(a)
    ty = L * math.cos(a)
    p_left = (cx - tx, tip[1] - ty)
    p_right = (cx + tx, tip[1] - ty)

    shadow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    sd = ImageDraw.Draw(shadow)
    sd.ellipse([cx - r, cy - r + 26, cx + r, cy + r + 26], fill=(5, 15, 45, 110))
    sd.polygon([(tip[0], tip[1] + 26), (p_right[0], p_right[1] + 26), (p_left[0], p_left[1] + 26)],
               fill=(5, 15, 45, 110))
    shadow = shadow.filter(ImageFilter.GaussianBlur(22))
    img = Image.alpha_composite(img, shadow)

    d0 = ImageDraw.Draw(img)
    d0.ellipse([cx - r, cy - r, cx + r, cy + r], fill=(255, 255, 255, 255))
    d0.polygon([tip, p_right, p_left], fill=(255, 255, 255, 255))

    # ---- creux bleu dans l'épingle ----
    ir = 186
    d0.ellipse([cx - ir, cy - ir, cx + ir, cy + ir], fill=(22, 92, 235, 255))
    # léger dégradé clair en haut du creux
    disc = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    dd = ImageDraw.Draw(disc)
    for i in range(60):
        rr = ir - i * 2
        if rr <= 0:
            break
        col = (70, 150, 255, int(120 * (1 - i / 60.0)))
        dd.ellipse([cx - rr, cy - ir - 26, cx + rr, cy - ir + rr], fill=col)
    mask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(mask).ellipse([cx - ir, cy - ir, cx + ir, cy + ir], fill=255)
    img.paste(disc, (0, 0), Image.composite(disc.getchannel("A"), Image.new("L", (S, S), 0), mask))
    d0 = ImageDraw.Draw(img)

    # ---- tracé d'itinéraire blanc en S avec pointillés ----
    p0 = (512, 596)
    p1 = (336, 536)
    p2 = (688, 386)
    p3 = (512, 286)
    pts = bezier(p0, p1, p2, p3)
    lw = 46
    d0.line(pts, fill=(255, 255, 255, 255), width=lw, joint="curve")
    for p in (pts[0], pts[-1]):
        d0.ellipse([p[0] - lw // 2, p[1] - lw // 2, p[0] + lw // 2, p[1] + lw // 2],
                   fill=(255, 255, 255, 255))
    # pointillés bleus au centre du tracé
    n = len(pts)
    for start in range(0, n - 8, 26):
        seg = pts[start:start + 10]
        if len(seg) > 1:
            d0.line(seg, fill=(22, 92, 235, 255), width=8, joint="curve")
    # points de départ (vert) et d'arrivée (rouge)
    for p, col in ((p0, (34, 197, 94, 255)), (p3, (239, 68, 68, 255))):
        d0.ellipse([p[0] - 30, p[1] - 30, p[0] + 30, p[1] + 30], fill=(255, 255, 255, 255))
        d0.ellipse([p[0] - 20, p[1] - 20, p[0] + 20, p[1] + 20], fill=col)

    # ---- coins arrondis ----
    mask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, S - 1, S - 1], radius=232, fill=255)
    out = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    out.paste(img, (0, 0), mask)

    icon_dir = os.path.join(ROOT, "icon")
    os.makedirs(icon_dir, exist_ok=True)
    out.save(os.path.join(icon_dir, "icon-1024.png"))
    out.resize((256, 256), Image.LANCZOS).save(os.path.join(icon_dir, "icon-256.png"))

    densities = {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}
    for dens, size in densities.items():
        d = os.path.join(RES, "mipmap-" + dens)
        os.makedirs(d, exist_ok=True)
        out.resize((size, size), Image.LANCZOS).save(os.path.join(d, "ic_launcher.png"))
    print("icons ok")


if __name__ == "__main__":
    main()
