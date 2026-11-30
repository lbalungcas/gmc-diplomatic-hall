"""
Builds the Youth Media Hub event gallery (the photo wall pop-up in the foyer) from the event photo drop.

Run:  python scripts/build_gallery.py ["<photo folder>" ...]
      (default: ~/Downloads/Photos assets/resources)

Every photo in the given folders is used, in file-name order (camera order). The 17 organizer photos in
public/attract/ (the kiosk idle slideshow) are small exports of the same shoot: one is added (first) only
when the folders do not already hold its full-resolution original, so nothing shows twice. Burst shots a
moment apart in the folders are all kept.

Outputs (WebP, metadata stripped (no GPS or camera EXIF), orientation baked in):
  public/gallery/photo-NNN-sm.webp   grid thumbnail, 320 px short edge (about 20 KB)
  public/gallery/photo-NNN.webp      full-screen viewer, 1280 px long edge (about 100 KB)
  public/gallery/manifest.json       { photos: [{ sm, lg, w, h }] }, fetched when the gallery is opened

The kiosk slideshow (public/attract/manifest.json) is left as it is.
"""

import json
import os
import shutil
import sys
from multiprocessing import Pool

from PIL import Image, ImageOps

try:
    import pillow_heif

    pillow_heif.register_heif_opener()
except ImportError:
    pass

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ATTRACT = os.path.join(ROOT, "public", "attract")
OUT_DIR = os.path.join(ROOT, "public", "gallery")
URL_BASE = "/gallery"
EXT = (".jpg", ".jpeg", ".png", ".heic", ".webp")

LG, SM_SHORT, SM_LONG = 1280, 320, 640
Q_LG, Q_SM = 72, 62
SAME_PHOTO_BITS = 2  # dHash distance at or under which an attract export is the same photo as an original


def load(path, size_hint):
    im = Image.open(path)
    if im.format == "JPEG":
        im.draft("RGB", (size_hint, size_hint))  # decode big camera JPEGs at a reduced scale
    im = ImageOps.exif_transpose(im)
    return im.convert("RGB")


def dhash(path):
    im = load(path, 64).convert("L").resize((9, 8), Image.LANCZOS)
    px = list(im.getdata())
    return sum(1 << i for i in range(64) if px[(i // 8) * 9 + i % 8] > px[(i // 8) * 9 + i % 8 + 1])


def encode(job):
    k, path = job
    im = load(path, LG)
    lg = im.copy()
    lg.thumbnail((LG, LG), Image.LANCZOS)
    w, h = im.size
    scale = min(SM_SHORT / min(w, h), SM_LONG / max(w, h))
    sm = im.resize((max(1, round(w * scale)), max(1, round(h * scale))), Image.LANCZOS)
    name = f"photo-{k:03d}"
    lg.save(os.path.join(OUT_DIR, f"{name}.webp"), "WEBP", quality=Q_LG, method=6)
    sm.save(os.path.join(OUT_DIR, f"{name}-sm.webp"), "WEBP", quality=Q_SM, method=6)
    return {"sm": f"{URL_BASE}/{name}-sm.webp", "lg": f"{URL_BASE}/{name}.webp", "w": lg.width, "h": lg.height}


def main():
    folders = sys.argv[1:] or [os.path.join(os.path.expanduser("~"), "Downloads", "Photos assets", "resources")]
    with open(os.path.join(ATTRACT, "manifest.json"), encoding="utf8") as f:
        attract = [os.path.join(ROOT, "public", s.lstrip("/").replace("/", os.sep)) for s in json.load(f)["slides"]]
    attract = [p for p in attract if os.path.isfile(p)]
    drop = []
    for folder in folders:
        if not os.path.isdir(folder):
            raise SystemExit(f"Photo folder not found: {folder}")
        drop += [os.path.join(folder, f) for f in sorted(os.listdir(folder)) if f.lower().endswith(EXT)]

    with Pool() as pool:
        drop_hashes = pool.map(dhash, drop)
        attract_hashes = pool.map(dhash, attract)
        extra = [p for p, h in zip(attract, attract_hashes)
                 if not any(bin(h ^ d).count("1") <= SAME_PHOTO_BITS for d in drop_hashes)]
        dups = len(attract) - len(extra)
        kept = extra + drop

        shutil.rmtree(OUT_DIR, ignore_errors=True)
        os.makedirs(OUT_DIR)
        photos = pool.map(encode, list(enumerate(kept, 1)))

    with open(os.path.join(OUT_DIR, "manifest.json"), "w", encoding="utf8") as f:
        json.dump({"_comment": "Youth Media Hub gallery; built by scripts/build_gallery.py.", "photos": photos}, f, indent=1)
        f.write("\n")
    sizes = [os.path.getsize(os.path.join(OUT_DIR, n)) for n in os.listdir(OUT_DIR) if n.endswith(".webp")]
    sm = [os.path.getsize(os.path.join(OUT_DIR, n)) for n in os.listdir(OUT_DIR) if n.endswith("-sm.webp")]
    print(f"{len(photos)} photos ({len(drop)} from the folders, {len(extra)} attract-only; {dups} attract copies skipped); {sum(sizes) / 1024 / 1024:.1f} MB total, "
          f"thumbnails {sum(sm) / len(sm) / 1024:.0f} KB on average -> {OUT_DIR}")


if __name__ == "__main__":
    main()
