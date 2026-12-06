import hashlib
import json
import math
from pathlib import Path

from comfy_api.latest import io
from nodes import LoraLoader
from . import fingerprints, records, storage
from .profiles import execution_family, execution_stack, local_profiles, model_identity


def selected_file(index, dbpath, row, *, indexed_only=False):
    previous = None
    if dbpath and not row.get("sha256") and not row.get("current"):
        previous = records.records(dbpath, row["name"]).get(row["name"])
    return fingerprints.locate(index, row, previous, indexed_only=indexed_only)


def stored_metadata(dbpath, found):
    synced = records.synced_metadata(dbpath, found["name"], found["sha256"])
    if synced:
        return synced
    _, path = records.resolve(found["name"])
    return records.sidecar(path, None)


def patch_changed(before, after):
    return (before.patches_uuid != after.patches_uuid or
            any(before.object_patches.get(k) is not v for k, v in after.object_patches.items()))


class LoRADiscoveryHub(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="LoRADiscoveryHub",
            display_name="🧩 LoRA Discovery Hub",
            category="Lightx02/Discovery Hub",
            inputs=[
                io.Model.Input("model"),
                io.Clip.Input("clip", optional=True),
                io.String.Input("selection", default='{"rows":[],"solo":null}', socketless=True),
            ],
            outputs=[io.Model.Output(display_name="MODEL"), io.Clip.Output(display_name="CLIP"),
                     io.String.Output(display_name="mots_déclencheurs", tooltip="À relier à Prompt Studio."),
                     io.String.Output(display_name="loras_appliqués", tooltip="Liste JSON pour Export Studio, dans l’ordre de chargement.")],
            hidden=[io.Hidden.prompt, io.Hidden.unique_id],
        )

    @classmethod
    def fingerprint_inputs(cls, selection, **kwargs):
        state = json.loads(selection)
        auto = state.get("auto") or {}
        dbpath = storage.execution_database()
        profiles = local_profiles(dbpath) if auto.get("localProfiles") else {}
        profiles.update(auto.get("profiles", {}))
        stamps = [profiles] if auto.get("localProfiles") else []
        with fingerprints.index() as db:
            for stack in [state, *profiles.values()]:
                for row in stack["rows"]:
                    if not (row["name"] == stack["solo"] if stack.get("solo") else row.get("enabled", True)):
                        continue
                    if not row["strength"] and not row.get("clipStrength"):
                        continue
                    try:
                        found = selected_file(db, dbpath, row, indexed_only=True)
                    except ValueError as exc:
                        # The active selection reports this on execution. An unused profile can stay cached.
                        stamps.append(str(exc))
                        continue
                    if not found:
                        stamps.append(None)
                        continue
                    stamps.append((found["name"], found["sha256"]))
                    if row.get("triggers") is None or "versionId" not in row:
                        meta = stored_metadata(dbpath, found)
                        stamps.append((meta.get("triggers"), meta.get("versionId")))
        # ComfyUI may include the fingerprint in the exported prompt.
        return hashlib.sha256(json.dumps(stamps, sort_keys=True).encode()).hexdigest()

    @classmethod
    def execute(cls, model, selection, clip=None):
        stack = json.loads(selection)
        hidden = cls.hidden
        key = model_identity(model, hidden.prompt if hidden else None, hidden.unique_id if hidden else None)
        family = execution_family(model, key)
        dbpath = storage.execution_database()
        stack = execution_stack(stack, key, family, dbpath)
        rows, solo = stack["rows"], stack.get("solo")
        if solo is not None and not any(row["name"] == solo for row in rows):
            raise ValueError("Le LoRA en solo est absent de la sélection.")
        loader = LoraLoader()
        applied, words = [], {}
        with fingerprints.index() as db:
            for row in rows:
                name = row["name"]
                active = name == solo if solo is not None else row.get("enabled", True)
                if not active:
                    continue
                strength = float(row["strength"])
                clip_strength = 0.0 if clip is None else float(row.get("clipStrength", strength))
                if not math.isfinite(strength) or not math.isfinite(clip_strength):
                    raise ValueError(f"Force non valide pour {name}.")
                if strength == 0 and clip_strength == 0:
                    continue
                found = selected_file(db, dbpath, row)
                if not found:
                    raise ValueError(f"LoRA introuvable dans la bibliothèque : {name}")
                filename = found["name"]
                loaded_model, loaded_clip = loader.load_lora(model, clip, str(Path(filename)), strength, clip_strength)
                if strength and not patch_changed(model, loaded_model):
                    strength = 0.0
                if clip_strength and not patch_changed(clip.patcher, loaded_clip.patcher):
                    clip_strength = 0.0
                model, clip = loaded_model, loaded_clip
                if not strength and not clip_strength:
                    continue
                item = dict(name=filename, hash=found["sha256"], weight=strength, clip_weight=clip_strength)
                triggers, version = row.get("triggers"), row.get("versionId")
                if triggers is None or "versionId" not in row:
                    info = stored_metadata(dbpath, found)
                    if triggers is None:
                        triggers = info.get("triggers", [])
                    version = version or info.get("versionId")
                if version:
                    item["modelVersionId"] = version
                applied.append(item)
                for word in triggers:
                    if word.strip():
                        words.setdefault(word.strip().casefold(), word.strip())
        return io.NodeOutput(model, clip, ", ".join(words.values()), json.dumps(applied, ensure_ascii=False),
                             ui={"ldh_model": [key], "ldh_family": [family]})
