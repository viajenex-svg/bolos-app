# Gera o conjunto de ícones do app de bolos (PWA + WebAPK + monochrome).
# Composição: fundo laranja da marca, círculo creme com a arte do bolo.
from PIL import Image, ImageDraw, ImageFilter
import math

import os
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'img/logo-bolos-mark.png')
OUT = os.path.join(ROOT, 'icons')
S = 4096                    # master supersample
mark = Image.open(SRC).convert('RGB').resize((S, S), Image.LANCZOS)

def gradient(size, top=(242, 145, 79), bottom=(208, 78, 28)):
    g = Image.new('RGB', (1, size))
    d = ImageDraw.Draw(g)
    for y in range(size):
        t = y / max(1, size - 1)
        d.point((0, y), tuple(round(top[i] + (bottom[i] - top[i]) * t) for i in range(3)))
    return g.resize((size, size))

def logo_circle(diameter):
    """Círculo creme com a arte do bolo, recortado no próprio círculo."""
    d = int(diameter)
    disc = Image.new('L', (d, d), 0)
    ImageDraw.Draw(disc).ellipse((0, 0, d - 1, d - 1), fill=255)
    ad = int(d * 0.86)
    art = mark.resize((ad, ad), Image.LANCZOS)
    tmp = Image.new('RGB', (d, d), (253, 246, 239))
    tmp.paste(art, ((d - ad) // 2, (d - ad) // 2 - int(d * 0.035)))
    circ = Image.new('RGB', (d, d), (253, 246, 239))
    circ.paste(tmp, (0, 0), disc)
    return circ, disc

def compose(size, circle_frac, shadow=True, flat=None):
    img = (Image.new('RGB', (size, size), flat) if flat else gradient(size)).convert('RGBA')
    d = int(size * circle_frac)
    circ, disc = logo_circle(d)
    x = (size - d) // 2
    y = (size - d) // 2 - int(size * 0.01)
    if shadow:
        sh = Image.new('L', (size, size), 0)
        ImageDraw.Draw(sh).ellipse((x, y + int(size * 0.02), x + d, y + d + int(size * 0.02)), fill=90)
        sh = sh.filter(ImageFilter.GaussianBlur(size * 0.018))
        dark = Image.new('RGBA', (size, size), (70, 30, 5, 255))
        img.paste(dark, (0, 0), sh)
    img.paste(circ, (x, y), disc)
    return img.convert('RGB')

def monochrome(size):
    """Silhueta de bolo para launchers com ícones temáticos."""
    img = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    W = size * 0.62                       # largura do bolo (dentro da safe zone)
    cx = size / 2
    top = size * 0.30
    body_h = size * 0.34
    left, right = cx - W / 2, cx + W / 2
    # corpo
    d.rounded_rectangle([left, top + size * 0.06, right, top + body_h + size * 0.06],
                        radius=size * 0.045, fill=(255, 255, 255, 255))
    # cobertura (bolhas)
    r = W / 8
    for i in range(7):
        bx = left + r + i * (W - 2 * r) / 6
        d.ellipse([bx - r, top - r * 0.25, bx + r, top + r * 1.75], fill=(255, 255, 255, 255))
    # cereja + cabinho
    cr = size * 0.075
    cy = top - r * 1.1
    d.ellipse([cx - cr, cy - cr, cx + cr, cy + cr], fill=(255, 255, 255, 255))
    d.line([(cx, cy - cr * 0.6), (cx + cr * 1.6, cy - cr * 3.2)], fill=(255, 255, 255, 255),
           width=int(size * 0.028))
    # prato (linha grossa)
    d.rounded_rectangle([cx - W * 0.62, top + body_h + size * 0.055, cx + W * 0.62, top + body_h + size * 0.095],
                        radius=size * 0.02, fill=(255, 255, 255, 255))
    return img

# masters
any512 = compose(1024, 0.86).resize((512, 512), Image.LANCZOS)
any192 = compose(768, 0.86).resize((192, 192), Image.LANCZOS)
mask512 = compose(1024, 0.78, flat=(232, 98, 44)).resize((512, 512), Image.LANCZOS)
apple180 = compose(512, 0.86).resize((180, 180), Image.LANCZOS)
mono512 = monochrome(1024).resize((512, 512), Image.LANCZOS)

any512.save(f'{OUT}/icon-512.png')
any192.save(f'{OUT}/icon-192.png')
mask512.save(f'{OUT}/maskable-512.png')
apple180.save(f'{OUT}/apple-touch-icon.png')
mono512.save(f'{OUT}/monochrome-512.png')
print('ok')
