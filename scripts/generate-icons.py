#!/usr/bin/env python3
"""Generate the ResiDine PWA icons from the brand mark (RD-165).

The mark is the same cloche (serving dome) the top bar draws as
inline SVG: a white dome + base line + knob on the deep-green
brand disc, gold steam curls. Rendered with PIL at install sizes —
no external artwork, no downloads. Re-run after a brand change:

    python3 scripts/generate-icons.py

Outputs public/icons/icon-192.png, icon-512.png (purpose "any")
and icon-maskable-512.png (extra padding for maskable safe zone).
"""
from PIL import Image, ImageDraw

GREEN = (29, 59, 42, 255)        # #1d3b2a — matches theme_color
GOLD = (255, 217, 138, 255)      # #ffd98a — the steam color
WHITE = (255, 255, 255, 255)


def draw_mark(size, pad_ratio):
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    # Brand disc (full-bleed for the maskable variant).
    d.ellipse([0, 0, size - 1, size - 1], fill=GREEN)
    pad = size * pad_ratio
    inner = size - 2 * pad
    cx = size / 2
    # Cloche dome: a half-ellipse sitting on its base line.
    dome_top = pad + inner * 0.30
    dome_bottom = pad + inner * 0.68
    d.pieslice([pad + inner * 0.14, dome_top, pad + inner * 0.86, dome_bottom + (dome_bottom - dome_top)], start=180, end=360, fill=WHITE)
    d.rectangle([pad + inner * 0.14, dome_bottom - 2, pad + inner * 0.86, dome_bottom], fill=WHITE)
    # Base line.
    base_y = pad + inner * 0.74
    lw = max(3, int(size * 0.02))
    d.rounded_rectangle([pad + inner * 0.08, base_y, pad + inner * 0.92, base_y + lw * 1.6], radius=lw, fill=WHITE)
    # Knob.
    kr = inner * 0.045
    d.ellipse([cx - kr, dome_top - kr * 0.4, cx + kr, dome_top + kr * 1.6], fill=WHITE)
    # Steam curls (three short arcs above the dome).
    sw = max(3, int(size * 0.018))
    for fx in (0.36, 0.50, 0.64):
        x = pad + inner * fx
        y0 = pad + inner * 0.10
        y1 = pad + inner * 0.24
        d.arc([x - inner * 0.035, y0, x + inner * 0.035, y1], start=270, end=90, fill=GOLD, width=sw)
    return img


def main():
    import os
    out = os.path.join(os.path.dirname(__file__), "..", "public", "icons")
    os.makedirs(out, exist_ok=True)
    draw_mark(192, 0.10).save(os.path.join(out, "icon-192.png"))
    draw_mark(512, 0.10).save(os.path.join(out, "icon-512.png"))
    draw_mark(512, 0.20).save(os.path.join(out, "icon-maskable-512.png"))
    print("icons written to", os.path.normpath(out))


if __name__ == "__main__":
    main()
