import asyncio
import os
from collections import defaultdict
from contextlib import nullcontext
from pathlib import Path
from sys import float_info

import aiohttp
from aiohttp import web
import folder_paths

from . import civitai, fingerprints, records

MEDIA_TYPES = {
    ".webp": "image/webp", ".png": "image/png", ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg", ".avif": "image/avif", ".gif": "image/gif",
    ".webm": "video/webm", ".mp4": "video/mp4",
}
PREVIEW_SUFFIXES = {prefix + ext: mime for prefix in (".preview", "") for ext, mime in MEDIA_TYPES.items()}

def valid_weight(value):
    return type(value) in (float, int) and -float_info.max <= value <= float_info.max


def build_card(name, model, siblings, stored, *, detail=False):
    preview = next((suffix for suffix in PREVIEW_SUFFIXES
                    if os.path.normcase(model.stem + suffix) in siblings), None)
    return {**records.card(name, model, siblings, stored, detail=detail), "preview": preview}


def catalog(dbpath):
    directories = {}
    items = []
    saved = records.records(dbpath)
    paths = {}
    for filename in folder_paths.get_filename_list("loras"):
        full = folder_paths.get_full_path("loras", filename)
        if full is None:
            continue
        model = Path(full)
        if model.parent not in directories:
            try:
                directories[model.parent] = {os.path.normcase(name) for name in os.listdir(model.parent)}
            except FileNotFoundError:
                continue
        paths[Path(filename).as_posix()] = model

    moved = defaultdict(dict)
    for old_name, entry in saved.items():
        if not entry["digest"]:
            continue
        try:
            if old_name in paths and records.stamp(paths[old_name]) == entry["stamp"]:
                continue
        except FileNotFoundError:
            pass
        size = int(entry["stamp"].split(":")[-2])
        moved[size][entry["digest"]] = old_name
    archived = records.displaced_digests(dbpath)
    with fingerprints.index() if moved or archived else nullcontext() as db:
        if moved:
            db.executemany("INSERT OR IGNORE INTO prior_files VALUES(?,?,?)",
                           ((name, digest, size) for size, by_digest in moved.items() for digest, name in by_digest.items()))
        for name, model in paths.items():
            try:
                if db and (name not in saved or saved[name]["stamp"] != records.stamp(model)):
                    size = model.stat().st_size
                    candidates = moved.get(size, {})
                    if candidates or size in archived:
                        canonical, path = records.resolve(name)
                        digest = fingerprints.identify(db, canonical, path)["sha256"]
                        old_name = candidates.get(digest)
                        if old_name or digest in archived.get(size, ()):
                            records.relocate_card(dbpath, old_name, name, path, digest)
                            saved.pop(name, None)
                            saved.update(records.records(dbpath, name))
                items.append(build_card(name, model, directories[model.parent], saved.get(name)))
            except (FileNotFoundError, web.HTTPNotFound):
                continue
    return items


def detail(dbpath, name, model):
    siblings = {os.path.normcase(n) for n in os.listdir(model.parent)}
    saved = records.records(dbpath, name).get(name)
    if ((saved and saved["stamp"] != records.stamp(model))
            or (not saved and model.stat().st_size in records.displaced_digests(dbpath))):
        with fingerprints.index() as db:
            digest = fingerprints.identify(db, name, model)["sha256"]
        records.relocate_card(dbpath, None, name, model, digest)
        saved = records.records(dbpath, name).get(name)
    return build_card(name, model, siblings, saved, detail=True)


def resolve_selection(dbpath, rows):
    results = []
    with fingerprints.index() as db:
        for row in rows:
            name = row["name"]
            previous = records.records(dbpath, name).get(name)
            found = fingerprints.locate(db, row, previous)
            if found:
                new_name = found["name"]
                _, path = records.resolve(new_name)
                if new_name != name and previous:
                    records.relocate_card(dbpath, name, new_name, path, found["sha256"])
                elif previous and not previous["digest"] and previous["stamp"] == records.stamp(path):
                    records.update(dbpath, name, path, previous["stamp"], digest=found["sha256"])
                card = detail(dbpath, new_name, path)
                found.update(triggers=card["triggers"], versionId=card["versionId"])
            results.append(found)
    return results


def save_card(dbpath, name, model, expected, **changes):
    with fingerprints.index() as db:
        digest = fingerprints.identify(db, name, model)["sha256"]
        previous = records.records(dbpath, name).get(name)
        if previous and previous["digest"] and previous["digest"] != digest:
            db.execute("INSERT OR IGNORE INTO prior_files VALUES(?,?,?)",
                       (name, previous["digest"], int(previous["stamp"].split(":")[-2])))
    records.update(dbpath, name, model, expected, digest=digest, **changes)


async def sync_card(dbpath, name, model):
    expected = records.stamp(model)
    def fingerprint():
        with fingerprints.index() as db:
            return fingerprints.identify(db, name, model)["sha256"]
    digest = await asyncio.to_thread(fingerprint)
    current = await asyncio.to_thread(detail, dbpath, name, model)
    warning = ""
    pause = False
    cover = None
    async with civitai.session() as client:
        info = await civitai.fetch_info(client, digest)
        if not info["images"]:
            try:
                gallery = await civitai.fetch(client, f"{civitai.API}/images?modelVersionId={info['versionId']}&limit=12&type=image")
                info["images"] = civitai.version_info({"images": gallery.get("items")}, {})["images"]
            except (web.HTTPException, aiohttp.ClientError, asyncio.TimeoutError) as exc:
                warning = "Fiche synchronisée. La galerie Civitai est indisponible."
                pause = not isinstance(exc, web.HTTPNotFound)
        if not current["preview"] and not current["coverId"] and info["images"]:
            for url in info["images"][:3]:
                try:
                    cover = await asyncio.to_thread(civitai.thumbnail, await civitai.fetch(client, url, image=True))
                    break
                except web.HTTPTooManyRequests:
                    warning = "Fiche synchronisée. Civitai a limité le téléchargement de la couverture."
                    pause = True
                    break
                except (web.HTTPException, aiohttp.ClientError, asyncio.TimeoutError):
                    warning = "La couverture est indisponible."
        elif not current["preview"] and not current["coverId"] and not warning:
            warning = "Fiche synchronisée. Aucune image disponible sur Civitai."
    await asyncio.to_thread(records.update, dbpath, name, model, expected, remote=info, digest=digest,
                            cover=cover, automatic=True)
    return {"card": await asyncio.to_thread(detail, dbpath, name, model), "warning": "" if cover else warning, "pause": pause}


def register_routes(routes):
    @routes.post("/lora-discovery-hub/resolve")
    async def resolve_files(request):
        rows = await request.json()
        if not isinstance(rows, list) or not all(isinstance(r, dict) and isinstance(r.get("name"), str) for r in rows):
            raise web.HTTPBadRequest(text="Sélection de LoRA invalide.")
        try:
            result = await asyncio.to_thread(resolve_selection, records.database(request), rows)
        except ValueError as exc:
            raise web.HTTPBadRequest(text=str(exc)) from exc
        return web.json_response(result)

    @routes.get("/lora-discovery-hub/catalog")
    async def get_catalog(request):
        return web.json_response(await asyncio.to_thread(catalog, records.database(request)))

    @routes.get("/lora-discovery-hub/card")
    async def get_card(request):
        name, model = records.resolve(request.query.get("name"))
        return web.json_response(await asyncio.to_thread(detail, records.database(request), name, model))

    @routes.post("/lora-discovery-hub/sync")
    async def sync(request):
        name, model = records.resolve(request.query.get("name"))
        try:
            return web.json_response(await sync_card(records.database(request), name, model))
        except (aiohttp.ClientError, asyncio.TimeoutError) as exc:
            raise web.HTTPBadGateway(text="Connexion à Civitai impossible. Réessaie plus tard.") from exc

    @routes.post("/lora-discovery-hub/personal")
    async def personal(request):
        name, model = records.resolve(request.query.get("name"))
        dbpath = records.database(request)
        data = await request.json()
        if not isinstance(data, dict) or set(data) - {"favorite", "strength", "weights", "tags", "family"}:
            raise web.HTTPBadRequest(text="Réglages de fiche invalides.")
        if "favorite" in data and type(data["favorite"]) is not bool:
            raise web.HTTPBadRequest(text="Favori invalide.")
        strength = data.get("strength")
        if strength is not None and not valid_weight(strength):
            raise web.HTTPBadRequest(text="Force personnelle invalide.")
        if "weights" in data:
            weights = data["weights"]
            if (not isinstance(weights, dict) or set(weights) - {"min", "recommended", "max"}
                    or not all(valid_weight(v) for v in weights.values())):
                raise web.HTTPBadRequest(text="Les poids conseillés doivent être des nombres finis.")
            if "min" in weights and "max" in weights and weights["min"] > weights["max"]:
                raise web.HTTPBadRequest(text="Le minimum doit être inférieur ou égal au maximum.")
        if "family" in data and not isinstance(data["family"], str):
            raise web.HTTPBadRequest(text="Famille invalide.")
        if "tags" in data:
            if not isinstance(data["tags"], list) or not all(isinstance(t, str) for t in data["tags"]):
                raise web.HTTPBadRequest(text="Tags invalides.")
            data["tags"] = civitai.words(data["tags"])
        await asyncio.to_thread(save_card, dbpath, name, model, records.stamp(model), personal=data)
        return web.json_response(await asyncio.to_thread(detail, dbpath, name, model))

    @routes.get("/lora-discovery-hub/cover")
    async def get_cover(request):
        name, model = records.resolve(request.query.get("name"))
        data = await asyncio.to_thread(records.cover_bytes, records.database(request), name, records.stamp(model),
                                       request.query.get("rev"))
        return web.Response(body=data, content_type="image/webp", headers={"Cache-Control": "private, no-cache", "Vary": "Comfy-User"})

    @routes.post("/lora-discovery-hub/cover")
    async def choose_cover(request):
        name, model = records.resolve(request.query.get("name"))
        expected, dbpath = records.stamp(model), records.database(request)
        if request.content_type == "application/json":
            url = (await request.json()).get("url")
            card = await asyncio.to_thread(detail, dbpath, name, model)
            if url not in card["info"].get("images", []):
                raise web.HTTPBadRequest(text="Image absente de cette version.")
            try:
                async with civitai.session() as client:
                    data = await civitai.fetch(client, url, image=True)
            except (aiohttp.ClientError, asyncio.TimeoutError) as exc:
                raise web.HTTPBadGateway(text="Téléchargement de la couverture impossible.") from exc
        else:
            data = bytearray()
            async for chunk in request.content.iter_chunked(65536):
                if len(data) + len(chunk) > civitai.IMAGE_LIMIT:
                    raise web.HTTPRequestEntityTooLarge(max_size=civitai.IMAGE_LIMIT, actual_size=len(data)+len(chunk))
                data.extend(chunk)
        image = await asyncio.to_thread(civitai.thumbnail, data)
        await asyncio.to_thread(save_card, dbpath, name, model, expected, cover=image)
        return web.json_response(await asyncio.to_thread(detail, dbpath, name, model))

    @routes.get("/lora-discovery-hub/preview")
    async def get_preview(request):
        name = request.query.get("name", "").replace("/", os.sep)
        suffix = request.query.get("suffix", "")
        relative = Path(name)
        if (suffix not in PREVIEW_SUFFIXES or relative.anchor or ".." in relative.parts
                or relative.suffix.lower() not in folder_paths.folder_names_and_paths["loras"][1]):
            raise web.HTTPNotFound()
        full = folder_paths.get_full_path("loras", name)
        if full is None:
            raise web.HTTPNotFound()
        model = Path(full)
        preview = model.with_name(model.stem + suffix)
        if not any(folder_paths.is_within_directory(root, preview) for root in folder_paths.get_folder_paths("loras")):
            raise web.HTTPNotFound()
        if not preview.is_file():
            raise web.HTTPNotFound()
        return web.FileResponse(preview, headers={
            "Content-Type": PREVIEW_SUFFIXES[suffix],
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "private, no-cache",
        })
