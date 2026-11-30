"""
Turns the teams' booth asset drop into light, web-ready media for the booth pop-ups.

Run:  python scripts/build_booth_media.py ["<path to 'For the booths'>"] [--only 7,21]
      (default: ~/Downloads/For the booths; needs Pillow and pillow-heif for the iPhone .HEIC photos)

Source: one folder per team as downloaded from Google Drive (`<Team folder>-<timestamp>-1-001/`), plus
the teams' response sheet. The curated picks per hall booth are in BOOTHS below. Hall booth numbers
are the official ones (src/data/booths.json); the Drive folders and spreadsheet rows use other orders.

Outputs (all WebP, metadata stripped (no GPS or camera EXIF), orientation baked in):
  public/booths/media/<NN>/logo.webp            team logo, trimmed, max 320 px
  public/booths/media/<NN>/partner-<k>.webp     supporting organisation logos, max 240 x 120 px
  public/booths/media/<NN>/poster-<k>[-sm].webp the team's screen posters: 1600 px / 480 px wide
  public/booths/media/<NN>/photo-<k>[-sm].webp  gallery photos: 1280 px long edge / 320 px short edge
  src/data/boothMedia.json                      booth number -> the files above, with pixel sizes
  src/data/booths.json                          `logo` and `images` (large photo URLs) kept in step,
                                                so the admin dashboard sees the same media

Nothing here is drawn in the 3D hall: the pop-up loads the small files when a booth is opened and the
large ones only when a visitor enlarges a photo or poster, so tablets stay light.
"""

import glob
import io
import json
import os
import shutil
import sys
import zipfile

from PIL import Image, ImageChops, ImageOps

try:
    import pillow_heif

    pillow_heif.register_heif_opener()
except ImportError:  # HEIC photos are skipped without it
    pillow_heif = None

Image.MAX_IMAGE_PIXELS = None  # the teams' org logos are up to 18750 px wide

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, "public", "booths", "media")
MEDIA_JSON = os.path.join(ROOT, "src", "data", "boothMedia.json")
BOOTHS_JSON = os.path.join(ROOT, "src", "data", "booths.json")
URL_BASE = "/booths/media"

PHOTO_EXT = (".jpg", ".jpeg", ".png", ".heic", ".webp")
MAX_PHOTOS = 15
MAX_POSTERS = 3

# Sizes and quality: thumbnails for a phone/tablet grid at 2x, large for a full-screen lightbox.
PHOTO_LG = 1280
PHOTO_SM_SHORT = 320
PHOTO_SM_LONG = 640
POSTER_LG = 1600
POSTER_SM = 480
LOGO_MAX = 320
PARTNER_BOX = (240, 120)
Q_PHOTO_LG, Q_PHOTO_SM, Q_POSTER_LG, Q_POSTER_SM, Q_LOGO = 72, 62, 80, 68, 88


def team_dir(base, prefix):
    hits = sorted(glob.glob(os.path.join(base, glob.escape(prefix) + "*")))
    hits = [h for h in hits if os.path.isdir(h)]
    if not hits:
        raise SystemExit(f"Team folder not found: {prefix!r} in {base}")
    return hits[0]


# Per hall booth: Drive folder prefix, then paths inside it. Lists of photo folders are interleaved so a
# booth with two countries or cities shows both. `photos_take` picks an even spread when a folder holds
# more than the booth shows. Partner names are given where the file name does not say.
BOOTHS = {
    1: {
        "dir": "Youth Innovation Marketplace - D-Kawach",
        "logo": "Youth Innovation Marketplace - D-Kawach/LOGO/D-KAWACH Logo.png",
        "partners": [("Youth Innovation Marketplace - D-Kawach/LOGO/VOC Logo png.png", "Voice of Children")],
        "posters": ["Youth Innovation Marketplace - D-Kawach/Posters"],
        "photos": [["Youth Innovation Marketplace - D-Kawach/Project Images"]],
    },
    2: {
        "dir": "Voice 4 Change Assets",
        "logo": "Voice 4 Change Assets/Logo/Voice 4 Change Logo/Asset 11@4x.png",
        "partners": [
            ("Voice 4 Change Assets/Logo/Partner Logo/Plan International Logo1.png", "Plan International"),
            ("Voice 4 Change Assets/Logo/Partner Logo/UNICEF Laos.png", "UNICEF Laos"),
            ("Voice 4 Change Assets/Logo/Partner Logo/Child Right Coalition Logo.png", "Child Rights Coalition Asia"),
            ("Voice 4 Change Assets/Logo/Partner Logo/EduRise_Logo.png", "EduRise"),
            ("Voice 4 Change Assets/Logo/Partner Logo/LYU logo.jpg", "Lao Youth Union"),
            ("Voice 4 Change Assets/Logo/Violences Ends With Us/Copy of (dark) Horizontal VEWU Log (2).png", "Violence Ends With Us"),
        ],
        "posters": ["Voice 4 Change Assets/Screen Posters"],
        "photos": [["Voice 4 Change Assets/Project Gallery"]],
    },
    3: {
        "dir": "safe steps and respond",
        "logo": "MINCOM/EDUCO/Project Logo/Project STEPS.png",
        "partners": [("MINCOM/EDUCO/ENG educationheals-Color 5.png", "Educo")],
        "posters": ["MINCOM/Poster"],
        "photos": [["MINCOM/Best photos"]],
    },
    4: {
        "dir": "screensafe stories - YIM",
        "logo": "Assets - YIM/Logos/ScreenSafe Stories Logo.png",
        "partners": [
            ("Assets - YIM/Logos/VEWU Logo.png", "Violence Ends With Us"),
            ("Assets - YIM/Logos/KNH Philippines Logo.jpg", "Kindernothilfe Philippines"),
            ("Assets - YIM/Logos/PKPA Indonesia Logo.jpg", "PKPA Indonesia"),
            ("Assets - YIM/Logos/Sun PAC.png", "Sunway Performing Arts Club"),
        ],
        "posters": ["Assets - YIM/Screen Poster"],
        "photos": [["Assets - YIM/Project Gallery/Philippines"]],
    },
    5: {
        "dir": "her life her choice",
        "logo": "Booth Assets Youth Marketplace/Logo/Logo HLHC fiks.jpeg",
        "partners": [
            ("Booth Assets Youth Marketplace/Logo/VEWU.PNG", "Violence Ends With Us"),
            ("Booth Assets Youth Marketplace/Logo/1.png", "Consuelo Zobel Alger Foundation"),
            ("Booth Assets Youth Marketplace/Logo/2.png", "Kindernothilfe"),
            ("Booth Assets Youth Marketplace/Logo/6.png", "PKPA"),
            ("Booth Assets Youth Marketplace/Logo/3.png", "Calatrava Children & Youth Group"),
            ("Booth Assets Youth Marketplace/Logo/4.png", "GAS Mataram"),
            ("Booth Assets Youth Marketplace/Logo/5.png", "Bakyas Community Development Center"),
        ],
        "posters": ["Booth Assets Youth Marketplace/Screen Posters"],
        "photos": [[
            "Booth Assets Youth Marketplace/The Project Gallery/15 best pictures of your project implementation/Indonesia (8 Photos)",
            "Booth Assets Youth Marketplace/The Project Gallery/15 best pictures of your project implementation/Philippines (7 Photos)",
        ]],
    },
    6: {
        "dir": "eco scouts",
        "logo": None,
        "partners": [
            ("YIM 2026 Booth Assets/Org Logos/ChildFund.png", "ChildFund Philippines"),
            ("YIM 2026 Booth Assets/Org Logos/FACE.png", "FACE"),
            ("YIM 2026 Booth Assets/Org Logos/REINA.png", "REINA"),
        ],
        "posters": ["YIM 2026 Booth Assets/Screen Poster"],
        "photos": [["YIM 2026 Booth Assets/Photo Gallery"]],
    },
    7: {
        "dir": "Secure Shield",
        "logo": "Secure Shield/Logo/Secure Shield.png",
        "partners": [
            ("Secure Shield/Logo/KNH.png", "Kindernothilfe"),
            ("Secure Shield/Logo/logo pkpa 30.png", "PKPA"),
            ("Secure Shield/Logo/bmz_logo.png", "BMZ"),
            ("Secure Shield/Logo/DIGSAF.png", "Digital Safety Task Force (Palu)"),
            ("Secure Shield/Logo/HEDIPRO.png", "Hero of Digital Protection (Medan)"),
            ("Secure Shield/Logo/GAS_MATARAM.png", "Garda Asa Sasambo (Mataram)"),
        ],
        "posters": ["Secure Shield/Screen Posters"],
        "photos": [[
            "Secure Shield/The project Gallery/SATGAS DIGITALSAFETY",
            "Secure Shield/The project Gallery/HEDIPRO MEDAN",
            "Secure Shield/The project Gallery/GAS MATARAM",
        ]],
    },
    9: {
        "dir": "Gain Line Booth Assets",
        "logo": "Gain Line Booth Assets/Logos/Gain Line logo.jpg",
        "partners": "Gain Line Booth Assets/Logos/Logo_ *",
        "posters": ["Gain Line Booth Assets/Screen Poster"],
        "photos": [["Gain Line Booth Assets/Gallery Photos"]],
    },
    10: {
        "dir": "project safe",
        "logo": "GLOBAL MINISTERIAL CONFERENCE/LOGO/SAFE SCAN logo.png",
        "partners": [
            ("GLOBAL MINISTERIAL CONFERENCE/LOGO/CPTCSA LOGO.jpg", "CPTCSA"),
            ("GLOBAL MINISTERIAL CONFERENCE/LOGO/KNH_logo.jpg", "Kindernothilfe"),
            ("GLOBAL MINISTERIAL CONFERENCE/LOGO/German Cooperation Logo.jpg", "German Cooperation"),
            ("GLOBAL MINISTERIAL CONFERENCE/LOGO/LGU Liloy_logo.png", "LGU Liloy"),
        ],
        "posters": ["GLOBAL MINISTERIAL CONFERENCE/POSTER"],
        "photos": [["GLOBAL MINISTERIAL CONFERENCE/15 photos"]],
    },
    11: {
        # Plan International's booth gathers its country teams. Indonesia's entry is Voice 4 Change,
        # which has its own booth (2), so it is left out here.
        "dir": "plan international (13-20 Nov 2026)",
        "logo": "2nd GMC - Manila (13-20 Nov 2026)/Nepal/Plan and Partner Logo-Nepal/image (4).jpg",
        "partners": [
            ("2nd GMC - Manila (13-20 Nov 2026)/Nepal/Plan and Partner Logo-Nepal/Final-Logo Design HANDS - Edited Aug 13-03.jpg", "HANDS Nepal"),
            ("2nd GMC - Manila (13-20 Nov 2026)/The Philippines (completed)/Project Logo & Plan Indonesia Logo/WSYAP Logo.jpeg", "Western Samar Youth Advisory Panel"),
            ("2nd GMC - Manila (13-20 Nov 2026)/The Philippines (completed)/Project Logo & Plan Indonesia Logo/Young Hearts Media org.jpeg", "Young Hearts Media"),
            ("2nd GMC - Manila (13-20 Nov 2026)/Jordan/Project Logo & Plan Jordan Logo/Jordan project logo.jpg", "Edmajni | KULNA (Jordan)"),
        ],
        "posters": [
            "2nd GMC - Manila (13-20 Nov 2026)/Nepal/Project Poster (2-3 Posters)",
            "2nd GMC - Manila (13-20 Nov 2026)/The Philippines (completed)/Project Poster (2-3 Posters)",
            "2nd GMC - Manila (13-20 Nov 2026)/Jordan/Project Poster (2-3 Posters)",
        ],
        "max_posters": 9,
        "photos": [[
            "2nd GMC - Manila (13-20 Nov 2026)/Nepal/15 Project Photos/Project Photo-Nepal/Key Event Photographs",
            "2nd GMC - Manila (13-20 Nov 2026)/The Philippines (completed)/15 Project Photos",
            "2nd GMC - Manila (13-20 Nov 2026)/Jordan/15 Project Photos",
        ]],
    },
    15: {
        "dir": "balmanch",
        "logo": None,  # the Balmanch network logo was supplied as a PDF only
        "partners": [
            ("SGMC Display contents Child Labour (Jharkhand, India)/Logos/CIF Logo.jpg", "Children of India Foundation"),
            ("SGMC Display contents Child Labour (Jharkhand, India)/Logos/Logo of Terre des Hommes Netherlands New and Correct logo of TdH-NL .png", "Terre des Hommes Netherlands"),
        ],
        "posters": ["SGMC Display contents Child Labour (Jharkhand, India)/SGMC Posters"],
        "photos": [["SGMC Display contents Child Labour (Jharkhand, India)/SGMC Display Photographs and Logos from Mica (Jharkhand)"]],
    },
    18: {
        "dir": "RED ANT MOVEMENT_WYESHR_TdHNL_SMGC",
        "logo": "RED ANT MOVEMENT_WYESHR_TdHNL_SMGC/Logos/RED ANT MOVEMENT_LOGO.jpg",
        "partners": [
            ("RED ANT MOVEMENT_WYESHR_TdHNL_SMGC/Logos/WYESHR_ LOGO .png", "WYESHR"),
            ("RED ANT MOVEMENT_WYESHR_TdHNL_SMGC/Logos/TdH_Logo.png", "Terre des Hommes Netherlands"),
        ],
        "posters": ["RED ANT MOVEMENT_WYESHR_TdHNL_SMGC/poster"],
        "photos": [["RED ANT MOVEMENT_WYESHR_TdHNL_SMGC/15 Photos"]],
    },
    19: {
        "dir": "YOUNG Hands BOOTH",
        "logo": "YOUNG Hands BOOTH/YOUNG Hands Logo/YH hd logo.jpg",
        "logo_flatten_checker": True,  # the JPG has a transparency checkerboard drawn into it
        "partners": [
            ("YOUNG Hands BOOTH/CoPE Inc. logo/CoPE Inc. Logo PNG.png", "CoPE Inc."),
            ("YOUNG Hands BOOTH/TdH Logos/Copy of Logo_TdH-NL_Orange-RGB (2).png", "Terre des Hommes Netherlands"),
        ],
        "posters": ["YOUNG Hands BOOTH/Screen Poster"],
        "photos": [["YOUNG Hands BOOTH/Photo Gallery"]],
    },
    20: {
        "dir": "positive discipline-PTCH CFSL",
        "logo": "Youth Innovation marketplace-PTCH CFSL/LOGOS/AYEVAC logo.png",
        "partners": [("Youth Innovation marketplace-PTCH CFSL/LOGOS/Sri-Lanka-White-on-Green (JPG Web-MSOffice).jpg.jpeg", "ChildFund Sri Lanka")],
        "posters": ["Youth Innovation marketplace-PTCH CFSL/BANNERS CFSL"],
        "photos": [["Youth Innovation marketplace-PTCH CFSL/PROJECT PHOTOS"]],
    },
    21: {
        "dir": "Tiger empower chatbot Youth Marketplace",
        "logo": "Tiger ET Youth Marketplace/Tiger Logo.jpg",
        "partners": [],
        "posters": ["Tiger ET Youth Marketplace/tiger poster.jpg"],
        "photos": [["Tiger ET Youth Marketplace/tiger [0-9].JPG"]],
    },
    22: {
        "dir": "SIMBA TEAM KENYA",
        "logo": "SIMBA TEAM KENYA/logo.png",
        "partners": [
            ("SIMBA TEAM KENYA/Terre des Hommes Netherlands Logo.png", "Terre des Hommes Netherlands"),
            ("SIMBA TEAM KENYA/Terre des Hommes Germany Logo.png", "Terre des Hommes Germany"),
            ("SIMBA TEAM KENYA/Volkswagen Logo.png", "Volkswagen Group Works Council"),
            ("SIMBA TEAM KENYA/DKA-Logo (1).png", "Dreikönigsaktion"),
            ("SIMBA TEAM KENYA/Fondazione Beta Logo.png", "Fondazione Beta"),
            ("SIMBA TEAM KENYA/Gesundes Afrika Logo.png", "Gesundes Afrika"),
        ],
        "posters": ["SIMBA TEAM KENYA/Call to Action.jpeg"],
        "photos": [[
            "SIMBA TEAM KENYA/1. children enjoying creative art at St. Patrick_s.jpg",
            "SIMBA TEAM KENYA/3. Reflection session with Duty Bearers.jpg",
            "SIMBA TEAM KENYA/IMG_*.JPG",
        ]],
    },
    23: {
        "dir": "World Vision C4C_Innvoation",
        "logo": "World Vision C4C_Innvoation/C4C logo.png",
        "partners": [
            ("World Vision C4C_Innvoation/WV logo.png", "World Vision"),
            ("World Vision C4C_Innvoation/Final CHAMP logo.png", "CHAMP"),
            ("World Vision C4C_Innvoation/YMC Logo.png", "Young Minds Camp"),
        ],
        "posters": ["World Vision C4C_Innvoation/Child led Research Poster.png"],
        "photos": [["World Vision C4C_Innvoation/Gallery"]],
    },
    24: {
        "dir": "restless development",
        "logo": "Logos & Photos - Innovation Market Place/Copy of restless logo (1) (1) (2) (1).png",
        "partners": [("Logos & Photos - Innovation Market Place/Global Youth-Led Movement.png", "Global Youth-Led Movement on Ending Violence Against Children")],
        "posters": [],
        # The team sent its photos inside a Word document.
        "photos": [["docx:Logos & Photos - Innovation Market Place/Photos.docx"]],
    },
}


# --- sources -------------------------------------------------------------------------------------

def list_images(base, spec):
    """A file, a folder (its images, sorted), a glob, or `docx:<file>` (the images inside it)."""
    if spec.startswith("docx:"):
        path = os.path.join(base, spec[5:])
        with zipfile.ZipFile(path) as z:
            names = sorted(n for n in z.namelist() if n.startswith("word/media/") and n.lower().endswith(PHOTO_EXT))
            return [("docx", path, n) for n in names]
    path = os.path.join(base, spec)
    if os.path.isdir(path):
        files = sorted(f for f in os.listdir(path) if f.lower().endswith(PHOTO_EXT) and not f.startswith("."))
        return [("file", os.path.join(path, f), None) for f in files]
    if any(ch in spec for ch in "*?["):
        return [("file", p, None) for p in sorted(glob.glob(path)) if p.lower().endswith(PHOTO_EXT)]
    if os.path.isfile(path):
        return [("file", path, None)]
    raise SystemExit(f"Missing source: {path}")


def open_image(src):
    kind, path, member = src
    if kind == "docx":
        with zipfile.ZipFile(path) as z:
            im = Image.open(io.BytesIO(z.read(member)))
            im.load()
    else:
        if path.lower().endswith(".heic") and pillow_heif is None:
            return None
        im = Image.open(path)
    try:
        im = ImageOps.exif_transpose(im)
    except Exception:
        pass
    return im


def spread(items, n):
    """n items evenly spread across the list (keeps the first and the last)."""
    if len(items) <= n:
        return items
    step = (len(items) - 1) / (n - 1)
    return [items[round(i * step)] for i in range(n)]


def interleave(groups, n):
    """Round-robin across groups (cities, countries) so each is represented, n at most."""
    quotas = [0] * len(groups)
    left = n
    while left > 0 and any(quotas[i] < len(g) for i, g in enumerate(groups)):
        for i, g in enumerate(groups):
            if left and quotas[i] < len(g):
                quotas[i] += 1
                left -= 1
    picked = [spread(g, q) for g, q in zip(groups, quotas)]
    out = []
    for k in range(max((len(p) for p in picked), default=0)):
        for p in picked:
            if k < len(p):
                out.append(p[k])
    return out


# --- encoding ------------------------------------------------------------------------------------

def to_rgb(im, bg=(255, 255, 255)):
    if im.mode in ("RGBA", "LA", "P"):
        im = im.convert("RGBA")
        canvas = Image.new("RGBA", im.size, bg + (255,))
        canvas.alpha_composite(im)
        return canvas.convert("RGB")
    return im.convert("RGB")


def fit(im, max_w, max_h):
    im = im.copy()
    im.thumbnail((max_w, max_h), Image.LANCZOS)
    return im


def save_webp(im, path, quality, alpha=False):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    if not alpha:
        im = to_rgb(im)
    im.save(path, "WEBP", quality=quality, method=6)
    return im.size


def trim(im):
    """Crop a logo to its content: transparent margins, or a flat border the colour of the corner."""
    rgba = im.convert("RGBA")
    alpha_box = rgba.getchannel("A").point(lambda a: 255 if a > 8 else 0).getbbox()
    if alpha_box and alpha_box != (0, 0) + rgba.size:
        rgba = rgba.crop(alpha_box)
    rgb = to_rgb(rgba)
    corner = rgb.getpixel((0, 0))
    diff = ImageChops.difference(rgb, Image.new("RGB", rgb.size, corner)).convert("L").point(lambda v: 255 if v > 24 else 0)
    box = diff.getbbox()
    if box:
        pad = max(4, round(0.04 * max(box[2] - box[0], box[3] - box[1])))
        box = (max(0, box[0] - pad), max(0, box[1] - pad), min(rgb.width, box[2] + pad), min(rgb.height, box[3] + pad))
        rgba = rgba.crop(box)
    return rgba


def has_alpha(im):
    return im.mode in ("RGBA", "LA") and im.getchannel("A").getextrema()[0] < 250


def url(booth_id, name):
    return f"{URL_BASE}/{booth_id:02d}/{name}"


def flatten_checker(im):
    """Whiten the grey/white squares of a 'transparent' background that was saved into a JPG."""
    rgb = to_rgb(im)
    hsv = rgb.convert("HSV")
    sat, val = hsv.getchannel("S"), hsv.getchannel("V")
    mask = ImageChops.multiply(sat.point(lambda v: 255 if v < 22 else 0), val.point(lambda v: 255 if v > 180 else 0))
    rgb.paste((255, 255, 255), mask=mask)
    return rgb


def needs_dark_chip(im):
    """A logo drawn in white or pale colours on transparency disappears on the pop-up's white chip."""
    if not has_alpha(im):
        return False
    rgba = im.convert("RGBA")
    a = rgba.getchannel("A")
    lum = rgba.convert("L")
    solid = a.point(lambda v: 255 if v > 128 else 0)
    n = sum(solid.histogram()[255:])
    if not n:
        return False
    hist = lum.histogram(mask=solid)
    mean = sum(i * c for i, c in enumerate(hist)) / n
    pale = sum(hist[205:]) / n
    return mean > 175 or pale > 0.55 or (mean > 165 and pale > 0.35)


def build_logo(src, booth_id, name, box, checker=False):
    im = open_image(src)
    if im is None:
        return None
    if checker:
        im = flatten_checker(im)
    im = trim(im)
    im = fit(im, *box)
    alpha = has_alpha(im)
    path = os.path.join(OUT_DIR, f"{booth_id:02d}", name)
    w, h = save_webp(im if alpha else to_rgb(im), path, Q_LOGO, alpha=alpha)
    item = {"src": url(booth_id, name), "w": w, "h": h}
    if needs_dark_chip(im):
        item["chip"] = "dark"
    return item


def build_pair(src, booth_id, stem, lg_box, sm_size, q_lg, q_sm, sm_mode):
    im = open_image(src)
    if im is None:
        return None
    if hasattr(im, "draft") and im.format == "JPEG":
        im.draft("RGB", (lg_box[0], lg_box[1]))
    im = to_rgb(im)
    lg = fit(im, *lg_box)
    if sm_mode == "width":
        sm = fit(im, sm_size, sm_size * 4)
    else:  # short edge >= sm_size, long edge capped
        w, h = im.size
        scale = max(sm_size / min(w, h), 0)
        scale = min(scale, PHOTO_SM_LONG / max(w, h))
        sm = im.resize((max(1, round(w * scale)), max(1, round(h * scale))), Image.LANCZOS)
    d = os.path.join(OUT_DIR, f"{booth_id:02d}")
    lw, lh = save_webp(lg, os.path.join(d, f"{stem}.webp"), q_lg)
    sw, sh = save_webp(sm, os.path.join(d, f"{stem}-sm.webp"), q_sm)
    return {"lg": url(booth_id, f"{stem}.webp"), "sm": url(booth_id, f"{stem}-sm.webp"), "w": lw, "h": lh}


NAME_FIXES = {"Mery Help of Christian Parish": "Mary Help of Christians Parish", "Salesian of Don Bosco": "Salesians of Don Bosco"}


def name_from_file(path):
    base = os.path.splitext(os.path.basename(path))[0]
    for junk in ("Logo_ ", "Logo_", "Logo ", " logo", " Logo", "_logo", "Copy of "):
        base = base.replace(junk, "")
    base = base.strip(" _-")
    return NAME_FIXES.get(base, base)


# --- main ----------------------------------------------------------------------------------------

def main():
    args = [a for a in sys.argv[1:]]
    only = None
    if "--only" in args:
        i = args.index("--only")
        only = {int(x) for x in args[i + 1].split(",")}
        del args[i:i + 2]
    base = args[0] if args else os.path.join(os.path.expanduser("~"), "Downloads", "For the booths")
    if not os.path.isdir(base):
        raise SystemExit(f"Source folder not found: {base}")
    if pillow_heif is None:
        print("note: pillow-heif is not installed; .HEIC photos are skipped (pip install pillow-heif)")

    media = {}
    if only and os.path.exists(MEDIA_JSON):
        with open(MEDIA_JSON, encoding="utf8") as f:
            media = json.load(f)
    total = 0
    for booth_id, spec in sorted(BOOTHS.items()):
        if only and booth_id not in only:
            continue
        tdir = team_dir(base, spec["dir"])
        out = os.path.join(OUT_DIR, f"{booth_id:02d}")
        shutil.rmtree(out, ignore_errors=True)
        entry = {}

        if spec.get("logo"):
            logo = build_logo(list_images(tdir, spec["logo"])[0], booth_id, "logo.webp", (LOGO_MAX, LOGO_MAX),
                              checker=spec.get("logo_flatten_checker", False))
            if logo:
                entry["logo"] = logo

        partner_specs = spec.get("partners") or []
        if isinstance(partner_specs, str):
            partner_specs = [(s[1], name_from_file(s[1])) for s in list_images(tdir, partner_specs)]
            partner_srcs = [(("file", p, None), n) for p, n in partner_specs]
        else:
            partner_srcs = [(list_images(tdir, p)[0], n) for p, n in partner_specs]
        partners = []
        for k, (src, pname) in enumerate(partner_srcs, 1):
            item = build_logo(src, booth_id, f"partner-{k}.webp", PARTNER_BOX)
            if item:
                item["name"] = pname
                partners.append(item)
        if partners:
            entry["partners"] = partners

        poster_srcs = [s for p in spec.get("posters", []) for s in list_images(tdir, p)]
        poster_srcs = poster_srcs[: spec.get("max_posters", MAX_POSTERS)]
        posters = []
        for k, src in enumerate(poster_srcs, 1):
            item = build_pair(src, booth_id, f"poster-{k}", (POSTER_LG, POSTER_LG), POSTER_SM, Q_POSTER_LG, Q_POSTER_SM, "width")
            if item:
                posters.append(item)
        if posters:
            entry["posters"] = posters

        photo_srcs = []
        for group in spec.get("photos", []):
            lists = [[s for s in list_images(tdir, p) if not (s[1].lower().endswith(".heic") and pillow_heif is None)] for p in group]
            photo_srcs += interleave(lists, MAX_PHOTOS)
        photos = []
        for k, src in enumerate(photo_srcs[:MAX_PHOTOS], 1):
            item = build_pair(src, booth_id, f"photo-{k:02d}", (PHOTO_LG, PHOTO_LG), PHOTO_SM_SHORT, Q_PHOTO_LG, Q_PHOTO_SM, "short")
            if item:
                photos.append(item)
        if photos:
            entry["photos"] = photos

        size = sum(os.path.getsize(os.path.join(out, f)) for f in os.listdir(out)) if os.path.isdir(out) else 0
        total += size
        print(f"booth {booth_id:2d}: logo={'yes' if 'logo' in entry else 'no ':3} partners={len(partners):2d} "
              f"posters={len(posters)} photos={len(photos):2d}  {size / 1024:7.0f} KB")
        media[str(booth_id)] = entry
    media = dict(sorted(media.items(), key=lambda kv: int(kv[0])))

    with open(MEDIA_JSON, "w", encoding="utf8") as f:
        json.dump(media, f, indent=2, ensure_ascii=False)
        f.write("\n")

    # Keep booths.json's own media fields (read by the admin dashboard) in step.
    with open(BOOTHS_JSON, encoding="utf8") as f:
        booths = json.load(f)
    for b in booths:
        m = media.get(str(b["id"]), {})
        b["logo"] = m.get("logo", {}).get("src", "")
        b["images"] = [p["lg"] for p in m.get("photos", [])]
    with open(BOOTHS_JSON, "w", encoding="utf8") as f:
        json.dump(booths, f, indent=2, ensure_ascii=False)
        f.write("\n")

    print(f"total {total / 1024 / 1024:.1f} MB in {OUT_DIR}; wrote {MEDIA_JSON}")


if __name__ == "__main__":
    main()
