"""Generate MandiMate's Android launcher icons and splash screens.

    uv run --with pillow python scripts/make_app_icons.py

A saffron rupee tile on MandiMate green, matching the app header.
"""

from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

RES = Path(__file__).resolve().parents[1] / "app" / "android" / "app" / "src" / "main" / "res"
GREEN, SAFFRON, INK = (20, 83, 45), (245, 158, 11), (17, 17, 17)
FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
DENSITIES = {"mdpi": 1, "hdpi": 1.5, "xhdpi": 2, "xxhdpi": 3, "xxxhdpi": 4}


def rupee_tile(size: int, tile_frac: float, background) -> Image.Image:
    img = Image.new("RGBA", (size, size), background)
    d = ImageDraw.Draw(img)
    tile = int(size * tile_frac)
    off = (size - tile) // 2
    d.rounded_rectangle([off, off, off + tile, off + tile], radius=tile // 4, fill=SAFFRON)
    font = ImageFont.truetype(FONT, int(tile * 0.62))
    box = d.textbbox((0, 0), "₹", font=font)
    w, h = box[2] - box[0], box[3] - box[1]
    d.text(((size - w) / 2 - box[0], (size - h) / 2 - box[1]), "₹", font=font, fill=INK)
    return img


def circle(img: Image.Image) -> Image.Image:
    mask = Image.new("L", img.size, 0)
    ImageDraw.Draw(mask).ellipse([0, 0, *img.size], fill=255)
    out = Image.new("RGBA", img.size, (0, 0, 0, 0))
    out.paste(img, mask=mask)
    return out


def main() -> None:
    for name, scale in DENSITIES.items():
        folder = RES / f"mipmap-{name}"
        legacy = int(48 * scale)
        rupee_tile(legacy, 0.7, GREEN + (255,)).save(folder / "ic_launcher.png")
        circle(rupee_tile(legacy, 0.62, GREEN + (255,))).save(folder / "ic_launcher_round.png")
        # adaptive icon foreground: 108dp canvas, art inside the 66dp safe zone
        rupee_tile(int(108 * scale), 0.5, (0, 0, 0, 0)).save(folder / "ic_launcher_foreground.png")
    (RES / "values" / "ic_launcher_background.xml").write_text(
        '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n'
        '    <color name="ic_launcher_background">#14532D</color>\n</resources>\n'
    )
    for splash in RES.glob("drawable*/splash.png"):
        w, h = Image.open(splash).size
        img = Image.new("RGBA", (w, h), GREEN + (255,))
        tile = rupee_tile(min(w, h) // 3, 0.9, (0, 0, 0, 0))
        img.paste(tile, ((w - tile.width) // 2, (h - tile.height) // 2), tile)
        img.convert("RGB").save(splash)
    print("icons and splash screens written under", RES)


if __name__ == "__main__":
    main()
