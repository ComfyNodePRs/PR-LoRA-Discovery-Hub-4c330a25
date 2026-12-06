from contextlib import closing, contextmanager
from functools import lru_cache
import json
import os
from pathlib import Path
import sqlite3
import uuid

from aiohttp import web
import folder_paths
from server import PromptServer

from . import civitai, storage


def database(request):
    user = PromptServer.instance.user_manager.get_request_user_id(request)
    return storage.root() / (storage.user_hash(user) + ".sqlite3")


@contextmanager
def connection(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(path)) as db, db:
        db.row_factory = sqlite3.Row
        db.execute("""CREATE TABLE IF NOT EXISTS cards (
            name TEXT PRIMARY KEY, stamp TEXT NOT NULL, digest TEXT, remote TEXT,
            personal TEXT, cover BLOB, cover_id TEXT)""")
        db.execute("CREATE INDEX IF NOT EXISTS cards_digest ON cards(digest)")
        yield db


def stamp(path):
    st = path.stat()
    return f"{st.st_dev}:{st.st_ino}:{st.st_size}:{st.st_mtime_ns}"


def resolve(name):
    if not isinstance(name, str) or not name or "\x00" in name:
        raise web.HTTPBadRequest(text="Nom de LoRA invalide.")
    relative = Path(name)
    if relative.anchor or ".." in relative.parts or relative.suffix.lower() not in folder_paths.folder_names_and_paths["loras"][1]:
        raise web.HTTPNotFound(text="LoRA introuvable.")
    full = folder_paths.get_full_path("loras", relative.as_posix())
    if not full or not any(folder_paths.is_within_directory(root, full) for root in folder_paths.get_folder_paths("loras")):
        raise web.HTTPNotFound(text="LoRA introuvable.")
    return relative.as_posix(), Path(full)


def records(dbpath, name=None):
    if not dbpath.exists():
        return {}
    with connection(dbpath) as db:
        query = "SELECT name,stamp,digest,remote,personal,cover_id FROM cards"
        rows = db.execute(query) if name is None else db.execute(query + " WHERE name=?", (name,))
        return {r["name"]: {"stamp": r["stamp"], "digest": r["digest"], "remote": json.loads(r["remote"] or "{}"),
                            "personal": json.loads(r["personal"] or "{}"), "coverId": r["cover_id"]} for r in rows}


def displaced_digests(dbpath):
    if not dbpath.exists():
        return {}
    with connection(dbpath) as db:
        if not db.execute("SELECT 1 FROM sqlite_master WHERE name='displaced_cards'").fetchone():
            return {}
        by_size = {}
        for size, digest in db.execute("SELECT size,digest FROM displaced_cards"):
            by_size.setdefault(size, set()).add(digest)
        return by_size


def synced_metadata(dbpath, name, digest):
    if not dbpath or not dbpath.is_file():
        return {}
    with connection(dbpath) as db:
        row = db.execute("""SELECT remote FROM cards WHERE digest=? AND remote IS NOT NULL
            ORDER BY (name=?) DESC, name LIMIT 1""", (digest, name)).fetchone()
        if not row and db.execute("SELECT 1 FROM sqlite_master WHERE name='displaced_cards'").fetchone():
            row = db.execute("SELECT remote FROM displaced_cards WHERE digest=?", (digest,)).fetchone()
        return json.loads(row[0]) if row and row[0] else {}


def bind_card(db, name, expected, digest):
    """Keep edits with the verified contents even if another file takes this name."""
    row = db.execute("SELECT stamp,digest FROM cards WHERE name=?", (name,)).fetchone()
    if row and row["stamp"] == expected:
        return
    if row and digest and row["digest"] == digest:
        db.execute("UPDATE cards SET stamp=? WHERE name=?", (expected, name))
        return
    if row:
        if row["digest"]:
            db.execute("""CREATE TABLE IF NOT EXISTS displaced_cards (
                digest TEXT PRIMARY KEY, size INTEGER, remote TEXT, personal TEXT, cover BLOB, cover_id TEXT)""")
            db.execute("""INSERT OR REPLACE INTO displaced_cards
                SELECT digest,?,remote,personal,cover,cover_id FROM cards WHERE name=?""",
                       (int(row["stamp"].split(":")[-2]), name))
        db.execute("DELETE FROM cards WHERE name=?", (name,))
    if digest and db.execute("SELECT 1 FROM sqlite_master WHERE name='displaced_cards'").fetchone():
        db.execute("""INSERT INTO cards(name,stamp,digest,remote,personal,cover,cover_id)
            SELECT ?,?,digest,remote,personal,cover,cover_id FROM displaced_cards WHERE digest=?""",
                   (name, expected, digest))
        db.execute("DELETE FROM displaced_cards WHERE digest=?", (digest,))


def update(dbpath, name, model, expected, *, remote=None, digest=None, personal=None, cover=None, automatic=False):
    with connection(dbpath) as db:
        db.execute("BEGIN IMMEDIATE")
        if stamp(model) != expected:
            raise web.HTTPConflict(text="Le fichier LoRA a changé. Actualise la bibliothèque.")
        bind_card(db, name, expected, digest)
        db.execute("INSERT OR IGNORE INTO cards(name,stamp) VALUES(?,?)", (name, expected))
        if digest is not None:
            db.execute("UPDATE cards SET digest=? WHERE name=?", (digest, name))
        if remote is not None:
            db.execute("UPDATE cards SET remote=? WHERE name=?", (json.dumps(remote), name))
        if personal is not None:
            saved = json.loads(db.execute("SELECT personal FROM cards WHERE name=?", (name,)).fetchone()[0] or "{}")
            saved.update(personal)
            db.execute("UPDATE cards SET personal=? WHERE name=?", (json.dumps(saved), name))
        if cover is not None:
            clause = " AND cover_id IS NULL" if automatic else ""
            db.execute("UPDATE cards SET cover=?,cover_id=? WHERE name=?" + clause, (cover, uuid.uuid4().hex, name))


def cover_bytes(dbpath, name, expected, revision):
    if dbpath.exists():
        with connection(dbpath) as db:
            row = db.execute("SELECT cover FROM cards WHERE name=? AND stamp=? AND cover_id=?", (name, expected, revision)).fetchone()
            if row:
                return row[0]
    raise web.HTTPNotFound(text="Couverture introuvable.")


def relocate_card(dbpath, old_name, new_name, path, digest):
    expected = stamp(path)
    with connection(dbpath) as db:
        db.execute("BEGIN IMMEDIATE")
        bind_card(db, new_name, expected, digest)
        if old_name and old_name != new_name:
            db.execute("""UPDATE OR IGNORE cards SET name=?,stamp=?,digest=?
                WHERE name=? AND (digest=? OR (digest IS NULL AND stamp=?))""",
                       (new_name, expected, digest, old_name, digest, expected))


@lru_cache(maxsize=1024)
def local_info(path, mtime, size):
    if size > 8 * 1024 * 1024:
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return {}
    if not isinstance(data, dict):
        return {}
    version = data.get("civitai", data)
    if not isinstance(version, dict):
        version = {}
    parent = version.get("model")
    parent = dict(parent) if isinstance(parent, dict) else {}
    parent.update(tags=data.get("tags") or parent.get("tags"), description=data.get("modelDescription") or parent.get("description"))
    info = civitai.version_info(version, parent)
    info["base"] = info["base"] or data.get("base_model") or ""
    info["title"] = info["title"] or data.get("model_name") or ""
    return info


def sidecar(model, siblings, category="loras"):
    merged = {}
    for suffix in (".metadata.json", ".civitai.info"):
        filename = model.stem + suffix
        if siblings is not None and os.path.normcase(filename) not in siblings:
            continue
        path = model.with_name(filename)
        if not any(folder_paths.is_within_directory(root, path) for root in folder_paths.get_folder_paths(category)):
            continue
        try:
            st = path.stat()
            info = local_info(path, st.st_mtime_ns, st.st_size)
        except FileNotFoundError:
            continue
        if any(merged.get(k) and info.get(k) and merged[k] != info[k] for k in ("versionId", "modelId")):
            continue
        for key, value in info.items():
            if key == "weights":
                merged[key] = {**value, **merged.get(key, {})}
            elif value and not merged.get(key):
                merged[key] = value
    return merged


def family(base, name):
    known_folder = name.partition("/")[0] if "/" in name else ""
    value = base if isinstance(base, str) and base.lower() not in ("unknown", "other", "") else ""
    key = (value or known_folder).casefold().replace("-", "").replace("_", "").replace(" ", "")
    for prefix, label in (("illustrious","Illustrious"), ("pony","Pony"), ("sdxl","SDXL"), ("sd1.5","SD 1.5"),
                          ("sd15","SD 1.5"), ("flux.2","Flux.2"), ("flux2","Flux.2"), ("flux","Flux.1"),
                          ("kontext","Flux.1"), ("krea2","Krea 2"), ("zimage","Z-Image"),
                          ("qwen","Qwen Image"), ("wan","Wan")):
        if key.startswith(prefix):
            return label
    return value or "Non classée"


def card(name, model, siblings, stored, *, detail=False):
    saved = stored if stored and stored["stamp"] == stamp(model) else {}
    local = sidecar(model, siblings)
    info = saved.get("remote") or local
    personal = saved.get("personal", {})
    tags = civitai.words(info.get("tags")) + civitai.words(personal.get("tags"))
    result = {"name": name, "family": personal.get("family") or family(info.get("base"), name),
              "triggers": info.get("triggers", []), "versionId": info.get("versionId"),
              "tags": list(dict.fromkeys(tags)), "favorite": bool(personal.get("favorite")),
              "strength": personal.get("strength"), "weights": {**info.get("weights", {}), **personal.get("weights", {})},
              "hasInfo": bool(info.get("versionId") and info.get("modelId")), "coverId": saved.get("coverId")}
    if detail:
        result.update(info=info, personal=personal, synced=bool(saved.get("remote")))
    return result
