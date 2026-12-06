import asyncio
import json
import os
from pathlib import Path

from aiohttp import web
import folder_paths
from safetensors import SafetensorError, safe_open

from . import records
from .catalog import valid_weight


CATEGORIES = ("checkpoints", "diffusion_models")


def model_key(category, name):
    if category not in CATEGORIES or not isinstance(name, str) or not name:
        return ""
    name = name.replace("\\", "/")
    if any(p in ("", ".", "..") for p in name.split("/")) or ":" in name or "\x00" in name:
        return ""
    return category + "/" + name


def model_identity(model, prompt, node_id):
    candidates = []
    recipe = getattr(model, "cached_patcher_init", None)
    if recipe and len(recipe) >= 2 and getattr(recipe[0], "__name__", "") in ("load_checkpoint_guess_config", "load_diffusion_model"):
        if recipe[1] and isinstance(recipe[1][0], (str, os.PathLike)):
            path = Path(recipe[1][0]).absolute()
            for category in CATEGORIES:
                for root in folder_paths.get_folder_paths(category):
                    base = Path(root).absolute()
                    if path.is_relative_to(base):
                        candidates.append(model_key(category, path.relative_to(base).as_posix()))
            if len(candidates) == 1:
                return candidates[0]
    key = graph_model(prompt, node_id)
    if not candidates or key in candidates:
        return key
    preferred = "diffusion_models/" if recipe[0].__name__ == "load_diffusion_model" else "checkpoints/"
    return next((k for k in candidates if k.startswith(preferred)), candidates[0])


def graph_model(prompt, node_id):
    graph = prompt or {}
    link = graph.get(str(node_id), {}).get("inputs", {}).get("model")
    seen = set()
    while isinstance(link, (tuple, list)) and len(link) == 2 and str(link[0]) not in seen:
        seen.add(str(link[0]))
        source = graph.get(str(link[0]), {})
        inputs = source.get("inputs", {})
        if source.get("class_type") == "CheckpointDiscoveryHub":
            try:
                name = json.loads(inputs["selection_data"])["ckpt"].replace("\\", "/")
            except (ValueError, KeyError, TypeError, AttributeError):
                return ""
            return (model_key("checkpoints", name.removeprefix("/checkpoints/")) if name.startswith("/checkpoints/")
                    else model_key("diffusion_models", name))
        for field, category in (("ckpt_name", "checkpoints"), ("unet_name", "diffusion_models")):
            if field in inputs and isinstance(inputs[field], str):
                return model_key(category, inputs[field])
        link = inputs.get("model")
    return ""


def model_family(key, directories=None):
    category, _, name = key.partition("/")
    if not model_key(category, name):
        return ""
    full = folder_paths.get_full_path(category, name)
    if not full or not any(folder_paths.is_within_directory(root, full) for root in folder_paths.get_folder_paths(category)):
        return ""
    model = Path(full)
    dirs = {} if directories is None else directories
    try:
        if model.parent not in dirs:
            dirs[model.parent] = {os.path.normcase(n) for n in os.listdir(model.parent)}
        info = records.sidecar(model, dirs[model.parent], category)
        family = records.family(info.get("base"), name)
        if family != "Non classée":
            return family
        if model.suffix.lower() == ".safetensors":
            with safe_open(full, framework="pt", device="cpu") as f:
                meta = f.metadata() or {}
            arch = meta.get("modelspec.architecture", "").lower()
            for prefix, label in (("stable-diffusion-xl", "SDXL"), ("stable-diffusion-v1", "SD 1.5")):
                if arch.startswith(prefix):
                    return label
            family = records.family(meta.get("ss_base_model_version") or arch, name)
            return family if family != "Non classée" else ""
    except (OSError, SafetensorError):
        pass
    return ""


def registry(dbpath):
    directories = {}
    models = {}
    for category in CATEGORIES:
        for filename in folder_paths.get_filename_list(category):
            key = model_key(category, filename)
            if key:
                models[key] = model_family(key, directories)
    with records.connection(dbpath) as db:
        db.execute("CREATE TABLE IF NOT EXISTS profiles (key TEXT PRIMARY KEY, stack TEXT NOT NULL)")
        entries = {r["key"]: json.loads(r["stack"]) for r in db.execute("SELECT key,stack FROM profiles")}
    return {"models": models, "profiles": {k: v for k, v in entries.items() if v is not None},
            "deleted": [k for k, v in entries.items() if v is None]}


def valid_profile(stack):
    if not isinstance(stack, dict) or not isinstance(stack.get("rows"), list):
        return False
    names = set()
    for row in stack["rows"]:
        if not isinstance(row, dict):
            return False
        name = row.get("name")
        if (not isinstance(name, str) or not name or name in names or type(row.get("enabled")) is not bool
                or not valid_weight(row.get("strength")) or "clipStrength" in row and not valid_weight(row["clipStrength"])
                or not isinstance(row.get("triggers", []), list) or not all(isinstance(t, str) for t in row.get("triggers", []))):
            return False
        names.add(name)
    return stack.get("solo") is None or isinstance(stack["solo"], str) and stack["solo"] in names


def update_profile(dbpath, key, stack):
    with records.connection(dbpath) as db:
        db.execute("CREATE TABLE IF NOT EXISTS profiles (key TEXT PRIMARY KEY, stack TEXT NOT NULL)")
        # A saved workflow can carry an older copy of a profile deleted in this installation.
        db.execute("INSERT OR REPLACE INTO profiles(key,stack) VALUES(?,?)", (key, json.dumps(stack)))


def register_routes(routes):
    @routes.route("*", "/lora-discovery-hub/profiles/manual/{key:[0-9a-f]{32}}")
    async def manual_selection(request):
        key = request.match_info["key"]
        dbpath = records.database(request)
        if request.method not in ("GET", "PUT"):
            raise web.HTTPMethodNotAllowed(request.method, ["GET", "PUT"])
        stack = await request.json() if request.method == "PUT" else None
        if request.method == "PUT" and not valid_profile(stack):
            raise web.HTTPBadRequest(text="Sélection de profil invalide.")
        def access():
            with records.connection(dbpath) as db:
                db.execute("CREATE TABLE IF NOT EXISTS manual_selections (key TEXT PRIMARY KEY, stack TEXT NOT NULL)")
                if stack is not None:
                    db.execute("INSERT OR REPLACE INTO manual_selections VALUES (?,?)", (key, json.dumps(stack)))
                    return True
                saved = db.execute("SELECT stack FROM manual_selections WHERE key=?", (key,)).fetchone()
                return json.loads(saved[0]) if saved else None
        return web.json_response(await asyncio.to_thread(access))

    @routes.get("/lora-discovery-hub/profiles")
    async def get_registry(request):
        return web.json_response(await asyncio.to_thread(registry, records.database(request)))

    @routes.put("/lora-discovery-hub/profiles")
    async def put_profile(request):
        data = await request.json()
        key = data.get("key") if isinstance(data, dict) else None
        if not isinstance(key, str) or not key.partition("/")[2] or key.partition("/")[0] not in (*CATEGORIES, "family"):
            raise web.HTTPBadRequest(text="Cible de profil invalide.")
        if "stack" not in data or (data["stack"] is not None and not valid_profile(data["stack"])):
            raise web.HTTPBadRequest(text="Sélection de profil invalide.")
        await asyncio.to_thread(update_profile, records.database(request), key, data["stack"])
        return web.json_response({"ok": True})


def execution_family(model, key):
    family = model_family(key)
    if family:
        return family
    config = getattr(getattr(model, "model", None), "model_config", None)
    return records.family(type(config).__name__, "") if config is not None else ""


def local_profiles(dbpath, keys=None):
    if not dbpath or not dbpath.is_file():
        return {}
    with records.connection(dbpath) as db:
        if not db.execute("SELECT 1 FROM sqlite_master WHERE name='profiles'").fetchone():
            return {}
        sql = "SELECT key,stack FROM profiles WHERE stack <> 'null'"
        if keys is not None:
            sql += " AND key IN (?,?)"
        return {r["key"]: json.loads(r["stack"]) for r in db.execute(sql, keys or ())}


def execution_stack(stack, key, family=None, dbpath=None):
    auto = stack.get("auto")
    if not auto:
        return stack
    profiles = auto.get("profiles", {})
    if family is None:
        family = model_family(key)
    if auto.get("localProfiles") and (not key or key != auto.get("model")):
        profiles = {**local_profiles(dbpath, (key, "family/" + family)), **profiles}
    match = key if key in profiles else ""
    if not match and family and "family/" + family in profiles:
        match = "family/" + family
    if key and key == auto.get("model") and match == auto.get("profile"):
        return stack
    profile = profiles.get(match, {})
    pins = {r["name"]: r for r in stack["rows"] if r.get("pinned")}
    rows, solo = [], profile.get("solo")
    for row in profile.get("rows", []):
        name = row["name"]
        if name not in pins and row.get("sha256"):
            name = next((n for n, p in pins.items() if p.get("sha256") == row["sha256"]), name)
        if solo == row["name"]:
            solo = name
        rows.append(pins.pop(name, row))
    return {"rows": rows + list(pins.values()), "solo": solo}
