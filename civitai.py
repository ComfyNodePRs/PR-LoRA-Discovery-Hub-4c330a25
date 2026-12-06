import hashlib
import html
from io import BytesIO
import json
import math
import re
from urllib.parse import urljoin, urlsplit

import aiohttp
from aiohttp import web
from PIL import Image, ImageOps


API = "https://civitai.com/api/v1"
API_HOSTS = {"civitai.com", "www.civitai.com", "civitai.red", "civitai.green"}
MEDIA_HOSTS = {"image.civitai.com", "images.civitai.com", "image-b2.civitai.com", "blobs-b2.civitai.com",
               "image.civitai.red", "image.civitai.green", "image.civitai.work"}
IMAGE_LIMIT = 24 * 1024 * 1024
NUMBER = r"[-+]?(?:\d+(?:[.,]\d+)?|[.,]\d+)"
LABEL = r"(?:(?:recommended|suggested|optimal|best|preferred)\s+(?:lora\s+)?(?:weight|strength)|(?:lora\s+)?(?:weight|strength)(?:\s+(?:range|recommended))?|(?:force|poids)(?:\s+(?:du\s+lora|conseill[ée]e?|recommand[ée]e?))?)"
WEIGHT_TEXT = re.compile(rf"\b{LABEL}\s*(?:[:=]|is|of|at|around|between|de)?\s*({NUMBER})(?:\s*(?:[-–—~]|\bto\b|\band\b|à)\s*({NUMBER}))?(?!\w|[.,]\d)", re.I)


def trusted(url, hosts):
    if not isinstance(url, str) or "\\" in url or any(c.isspace() or ord(c) < 32 for c in url):
        return False
    try:
        p = urlsplit(url)
        return p.scheme == "https" and p.hostname in hosts and p.port in (None, 443) and p.username is None
    except ValueError:
        return False


def words(values):
    return list(dict.fromkeys(v.strip() for v in values if isinstance(v, str) and v.strip())) if isinstance(values, list) else []


def recommendations(version, parent):
    weights = {}
    settings = version.get("recommendedSettings") or version.get("settings") or {}
    if isinstance(settings, dict):
        for field, keys in (("min", ("minStrength", "strengthMin")), ("max", ("maxStrength", "strengthMax")),
                            ("recommended", ("strength", "recommendedStrength"))):
            for key in keys:
                v = settings.get(key)
                if type(v) in (float, int) and math.isfinite(v):
                    weights[field] = v
                    break
    if weights:
        return weights, "Paramètres de la version Civitai"
    for desc in (version.get("description"), parent.get("description")):
        if not isinstance(desc, str):
            continue
        plain = html.unescape(re.sub(r"<[^>]*>", " ", desc[:100000]))
        for match in WEIGHT_TEXT.finditer(plain):
            # Denoising, ControlNet and text-encoder weights are different settings.
            prefix = plain[max(0,match.start()-28):match.start()]
            if re.search(r"(?:denois(?:e|ing)|controlnet|clip|cfg|guidance|reference|ip.adapter)\s*$", prefix, re.I) or plain[match.end():].lstrip().startswith("%"):
                continue
            a = float(match[1].replace(",", "."))
            if match[2]:
                b = float(match[2].replace(",", "."))
                if a <= b and math.isfinite(a) and math.isfinite(b):
                    weights.update(min=a, max=b)
            elif math.isfinite(a):
                bound = re.search(r"\b(min(?:imum)?|max(?:imum)?)\s*$", prefix, re.I)
                weights.setdefault(bound[1][:3].lower() if bound else "recommended", a)
        if weights:
            return weights, "Description de la version Civitai" if desc == version.get("description") else "Description du modèle Civitai"
    return {}, ""


def version_info(version, parent):
    weights, source = recommendations(version, parent)
    entries = version.get("images")
    images = [im["url"] for im in (entries if isinstance(entries, list) else []) if isinstance(im, dict)
              and im.get("type", "image") == "image" and trusted(im.get("url"), MEDIA_HOSTS)]
    return {"modelId": version.get("modelId"), "versionId": version.get("id"), "title": parent.get("name") or "",
            "version": version.get("name") or "", "base": version.get("baseModel") or "",
            "tags": words(parent.get("tags")), "triggers": words(version.get("trainedWords")),
            "images": list(dict.fromkeys(images)), "weights": weights, "weightSource": source}


def sha256(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


async def fetch(session, url, *, image=False):
    hosts = MEDIA_HOSTS if image else API_HOSTS
    limit = IMAGE_LIMIT if image else 8 * 1024 * 1024
    for _ in range(4):
        if not trusted(url, hosts):
            raise web.HTTPBadGateway(text="Adresse Civitai non reconnue.")
        async with session.get(url, allow_redirects=False) as response:
            if response.status in (301, 302, 303, 307, 308):
                url = urljoin(url, response.headers.get("Location", ""))
                continue
            if response.status == 404:
                raise web.HTTPNotFound(text="Ressource introuvable sur Civitai.")
            if response.status == 429:
                raise web.HTTPTooManyRequests(text="Limite de requêtes Civitai atteinte. Réessaie plus tard.")
            if response.status != 200:
                raise web.HTTPBadGateway(text=f"Civitai a répondu HTTP {response.status}.")
            data = bytearray()
            async for chunk in response.content.iter_chunked(65536):
                if len(data) + len(chunk) > limit:
                    raise web.HTTPBadGateway(text="Réponse Civitai trop volumineuse.")
                data.extend(chunk)
            if image:
                return bytes(data)
            try:
                result = json.loads(data)
            except (UnicodeError, ValueError):
                result = None
            if isinstance(result, dict):
                return result
            raise web.HTTPBadGateway(text="Réponse Civitai illisible.")
    raise web.HTTPBadGateway(text="Trop de redirections Civitai.")


async def fetch_info(session, digest):
    version = await fetch(session, f"{API}/model-versions/by-hash/{digest}")
    model_id = version.get("modelId")
    if not all(type(v) is int and v > 0 for v in (model_id, version.get("id"))):
        raise web.HTTPBadGateway(text="Version Civitai incomplète.")
    parent = await fetch(session, f"{API}/models/{model_id}")
    return version_info(version, parent)


def thumbnail(data):
    try:
        with Image.open(BytesIO(data), formats=["JPEG", "PNG", "WEBP", "GIF", "AVIF"]) as img:
            if img.width * img.height > 32_000_000:
                raise ValueError("Choisis une image de moins de 32 mégapixels.")
            img.thumbnail((640, 640), Image.Resampling.LANCZOS)
            thumb = ImageOps.exif_transpose(img).convert("RGB")
            buf = BytesIO()
            thumb.save(buf, "WEBP", quality=86)
            return buf.getvalue()
    except (OSError, ValueError, SyntaxError, Image.DecompressionBombError) as exc:
        raise web.HTTPBadRequest(text="Image illisible ou trop grande (32 mégapixels maximum).") from exc


def session():
    return aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=40, connect=10),
                                 headers={"User-Agent": "ComfyUI-LoRA-Discovery-Hub"})
