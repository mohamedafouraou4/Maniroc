"""Normalise an uploaded picture. Runs inside the sandbox, like runtime.py: Pillow and the
standard library only.

``input`` (any format Pillow reads) -> ``out.webp``: upright (phone photos store their
rotation apart), sRGB, 8 bits, transparency kept, no metadata (a photo can hold where it
was taken), at most MAX_SIDE pixels. Writes result.json {"width": w, "height": h}.
"""

import io
import json
import sys

from PIL import Image, ImageCms, ImageOps

MAX_SIDE = 2560
Image.MAX_IMAGE_PIXELS = 60_000_000  # Pillow refuses above twice this


def to_rgba(im: Image.Image) -> Image.Image:
    if im.mode.startswith("I;16") or im.mode in ("I", "F"):
        deep = im.mode.startswith("I;16") or im.convert("F").getextrema()[1] > 255
        im = im.convert("F").point(lambda v: v * (255 / 65535 if deep else 1)).convert("L")
    profile = im.info.get("icc_profile")
    alpha = im.convert("RGBA").getchannel("A") if im.mode in ("RGBA", "LA", "PA") or "transparency" in im.info else None
    rgb = None
    if profile and im.mode in ("RGB", "RGBA", "CMYK"):
        try:
            source = im.convert("RGB") if im.mode == "RGBA" else im
            rgb = ImageCms.profileToProfile(source, ImageCms.ImageCmsProfile(io.BytesIO(profile)),
                                            ImageCms.createProfile("sRGB"), outputMode="RGB")
        except (ImageCms.PyCMSError, OSError, ValueError):
            rgb = None  # a broken profile: use the colours as they are
    if rgb is None:
        rgb = im.convert("RGBA").convert("RGB") if im.mode in ("P", "PA", "LA") else im.convert("RGB")
    out = rgb.convert("RGBA")
    if alpha is not None:
        out.putalpha(alpha)
    return out


def main() -> int:
    try:
        with Image.open("input") as im:
            im.draft("RGB", (MAX_SIDE, MAX_SIDE))  # big JPEGs are decoded smaller
            im.load()  # the first image of an animation
            info = dict(im.info)
            im = ImageOps.exif_transpose(im)
            im.info = {**info, **im.info}
            out = to_rgba(im)
    except Exception as e:  # damaged or hostile file: whatever Pillow raises
        print(type(e).__name__, e)
        return 1
    out.thumbnail((MAX_SIDE, MAX_SIDE), Image.Resampling.LANCZOS)
    if out.getchannel("A").getextrema()[0] == 255:
        out = out.convert("RGB")
    out.save("out.webp", quality=90, method=4)
    with open("result.json", "w") as f:
        json.dump({"width": out.width, "height": out.height}, f)
    return 0


if __name__ == "__main__":
    sys.exit(main())
