import re
import sqlite3
from contextlib import closing, contextmanager
from itertools import chain
from pathlib import Path

import folder_paths
from aiohttp import web

from . import civitai, records, storage


@contextmanager
def index():
    root = storage.root()
    root.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(root / "fingerprints.sqlite3", isolation_level=None, timeout=15)) as db:
        db.execute("""CREATE TABLE IF NOT EXISTS files (
            name TEXT PRIMARY KEY, stamp TEXT NOT NULL, sha256 TEXT NOT NULL, size INTEGER NOT NULL)""")
        db.execute("CREATE INDEX IF NOT EXISTS files_sha256 ON files(sha256)")
        db.execute("""CREATE TABLE IF NOT EXISTS prior_files (
            name TEXT NOT NULL, sha256 TEXT NOT NULL, size INTEGER NOT NULL, PRIMARY KEY(name,sha256))""")
        db.execute("""CREATE TRIGGER IF NOT EXISTS retain_prior_file BEFORE UPDATE ON files
            WHEN OLD.sha256 <> NEW.sha256 AND NOT EXISTS
            (SELECT 1 FROM prior_files WHERE name=OLD.name AND sha256=OLD.sha256) BEGIN
            INSERT INTO prior_files VALUES(OLD.name,OLD.sha256,OLD.size); END""")
        yield db


def identify(db, name, path):
    stamp = records.stamp(path)
    saved = db.execute("SELECT sha256,size FROM files WHERE name=? AND stamp=?", (name, stamp)).fetchone()
    if saved:
        return {"name": name, "sha256": saved[0], "size": saved[1]}
    digest = civitai.sha256(path)
    size = path.stat().st_size
    if records.stamp(path) != stamp:
        raise ValueError(f"Le fichier a changé pendant le calcul de son empreinte : {name}")
    db.execute("""INSERT INTO files VALUES (?,?,?,?) ON CONFLICT(name) DO UPDATE SET
        stamp=excluded.stamp,sha256=excluded.sha256,size=excluded.size""", (name, stamp, digest, size))
    return {"name": name, "sha256": digest, "size": size}


def locate(db, row, previous=None, *, indexed_only=False):
    name = row["name"]
    digest, size = row.get("sha256"), row.get("size")
    if digest is not None and (not isinstance(digest, str) or not re.fullmatch(r"[a-fA-F0-9]{64}", digest)):
        raise ValueError(f"Empreinte SHA-256 invalide pour {name}.")
    digest = digest.lower() if digest else None
    if not digest and not row.get("current"):
        history = db.execute("SELECT sha256,size FROM prior_files WHERE name=?", (name,)).fetchall()
        if len(history) > 1:
            raise ValueError(f"Plusieurs LoRA ont porté ce nom. Sélectionne à nouveau le fichier : {name}")
        if history:
            digest, size = history[0]
        elif previous and previous.get("digest"):
            digest = previous["digest"]
            size = int(previous["stamp"].split(":")[-2])
        else:
            last = db.execute("SELECT sha256,size FROM files WHERE name=?", (name,)).fetchone()
            if last:
                digest, size = last
    try:
        canonical, path = records.resolve(name)
        current = identify(db, canonical, path)
        if not digest or current["sha256"] == digest:
            return current
    except (web.HTTPNotFound, FileNotFoundError):
        pass
    if not digest:
        return None
    known = [r[0] for r in db.execute("SELECT name FROM files WHERE sha256=? ORDER BY name", (digest,))]
    candidates = () if indexed_only else (Path(n).as_posix() for n in folder_paths.get_filename_list("loras"))
    seen = {name}
    for candidate in chain(known, candidates):
        if candidate in seen:
            continue
        seen.add(candidate)
        try:
            _, path = records.resolve(candidate)
            if type(size) is int and path.stat().st_size != size:
                continue
            current = identify(db, candidate, path)
        except (web.HTTPNotFound, FileNotFoundError, PermissionError):
            continue
        if current["sha256"] == digest:
            return current
    return None
