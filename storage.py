import asyncio
from contextlib import closing
from contextvars import ContextVar
from functools import lru_cache
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import tempfile

from aiohttp import web
from comfy.cli_args import args
from comfy_execution.utils import get_executing_context
import folder_paths
from server import PromptServer

if os.name == "nt":
    import winreg


@lru_cache(maxsize=1)
def root():
    documents = Path.home() / "Documents"
    if os.name == "nt":
        try:
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders") as key:
                documents = Path(os.path.expandvars(winreg.QueryValueEx(key, "Personal")[0]))
        except FileNotFoundError:
            pass
    elif os.name == "posix":
        config = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config") / "user-dirs.dirs"
        if config.is_file():
            for line in config.read_text(encoding="utf-8").splitlines():
                key, _, value = line.strip().partition("=")
                if key == "XDG_DOCUMENTS_DIR":
                    path = Path(os.path.expandvars(value.strip('"')))
                    if path.is_absolute():
                        documents = path
                    break
    return documents / "Comfyui Light_x02" / "LoRA Discovery Hub"


def user_hash(user):
    return hashlib.sha256(user.encode()).hexdigest()


def register_job_users(server):
    if not args.multi_user:
        return
    submitting = ContextVar("ldh_submitting_request", default=None)

    @web.middleware
    async def prompt_user(request, handler):
        if request.method != "POST" or request.path.rstrip("/") not in ("/prompt", "/api/prompt"):
            return await handler(request)
        token = submitting.set(request)
        try:
            return await handler(request)
        finally:
            submitting.reset(token)

    def attach_user(data):
        extra = data.get("extra_data")
        if isinstance(extra, dict):
            extra.pop("ldh_card_owner", None)
        request = submitting.get()
        if request is not None and any(n.get("class_type") == "LoRADiscoveryHub"
                                       for n in (data.get("prompt") or {}).values() if isinstance(n, dict)):
            user = server.user_manager.get_request_user_id(request)
            data.setdefault("extra_data", {})["ldh_card_owner"] = user_hash(user)
        return data

    server.app.middlewares.append(prompt_user)
    server.add_on_prompt_handler(attach_user)


def execution_database():
    if not args.multi_user:
        return root() / (user_hash("default") + ".sqlite3")
    ctx = get_executing_context()
    if ctx:
        running, _ = PromptServer.instance.prompt_queue.get_current_queue_volatile()
        for job in running:
            if job[1] == ctx.prompt_id:
                owner = job[3].get("ldh_card_owner")
                if isinstance(owner, str) and re.fullmatch(r"[a-f0-9]{64}", owner):
                    return root() / (owner + ".sqlite3")
    return None


def combination_dir(base, user):
    return (base if user == "default" else base / "users" / user_hash(user)) / "combinations"


def create_file(path, write):
    """Publish a complete file without replacing an existing user's copy."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        temp = Path(f.name)
    try:
        write(temp)
        if os.name == "nt":
            temp.rename(path)
        else:
            os.link(temp, path)
    finally:
        temp.unlink(missing_ok=True)


def backup_database(source, dest):
    with closing(sqlite3.connect(source.as_uri() + "?mode=ro", uri=True)) as src, closing(sqlite3.connect(dest)) as dst:
        src.backup(dst)


def migrate():
    dest = root()
    dest.mkdir(parents=True, exist_ok=True)
    old = Path(folder_paths.get_system_user_directory("lora_discovery_hub"))
    users = Path(folder_paths.get_user_directory())
    def copy(source, target, writer):
        if target.exists() or not source.resolve().is_relative_to(users.resolve()):
            return
        try:
            create_file(target, lambda tmp: writer(source, tmp))
        except FileExistsError:
            pass  # Another ComfyUI instance finished the same migration.
    for source in old.glob("*.sqlite3"):
        if re.fullmatch(r"(?:[a-f0-9]{64}|fingerprints)\.sqlite3", source.name):
            copy(source, dest / source.name, backup_database)
    for source in users.glob("*/LoRA-Discovery-Hub/combinations/mix-*.json"):
        user = source.parents[2]
        if not user.name.startswith("__") and source.resolve().is_relative_to(user.resolve()):
            copy(source, combination_dir(dest, user.name) / source.name, shutil.copyfile)


def register_routes(routes):
    def directory(request):
        return combination_dir(root(), PromptServer.instance.user_manager.get_request_user_id(request))

    def mix_path(request):
        name = request.query.get("name", "")
        if not name.strip() or re.search(r'[%<>:"/\\|?*\x00-\x1f]', name):
            raise web.HTTPBadRequest(text="Nom de combinaison invalide.")
        folder = directory(request)
        path = folder / ("mix-" + name + ".json")
        if not path.resolve().is_relative_to(folder.resolve()):
            raise web.HTTPBadRequest(text="Chemin de combinaison invalide.")
        return path

    @routes.get("/lora-discovery-hub/combinations")
    async def get_combinations(request):
        if "name" not in request.query:
            return web.json_response(sorted(p.stem[4:] for p in directory(request).glob("mix-*.json") if p.is_file()))
        path = mix_path(request)
        try:
            content = await asyncio.to_thread(path.read_text, encoding="utf-8-sig")
        except FileNotFoundError:
            raise web.HTTPNotFound()
        return web.Response(text=content, content_type="application/json")

    @routes.post("/lora-discovery-hub/combinations")
    async def save_combination(request):
        path = mix_path(request)
        stack = await request.json()
        if not isinstance(stack, dict) or not isinstance(stack.get("rows"), list):
            raise web.HTTPBadRequest(text="Combinaison invalide.")
        try:
            await asyncio.to_thread(create_file, path, lambda tmp: tmp.write_text(json.dumps(stack, ensure_ascii=False), encoding="utf-8"))
        except FileExistsError:
            raise web.HTTPConflict(text="Ce nom existe déjà.")
        return web.json_response({"ok": True})
