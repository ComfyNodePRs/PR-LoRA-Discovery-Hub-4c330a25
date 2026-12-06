import importlib
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch


package = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(package.parent.parent), str(package.parent)]
from comfy.cli_args import args
import folder_paths

with patch.object(args, "cpu", True):
    catalog = importlib.import_module(package.name + ".catalog")
records = catalog.records


class CardTests(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.models = root / "models"
        self.models.mkdir()
        self.db = root / "cards.sqlite3"
        self.enterContext(patch.object(records.storage, "root", return_value=root))
        self.enterContext(patch.dict(folder_paths.folder_names_and_paths, {"loras": ([str(self.models)], {".safetensors"})}))
        self.enterContext(patch.object(folder_paths, "get_filename_list",
                                      side_effect=lambda _: sorted(p.name for p in self.models.glob("*.safetensors"))))
        self.a = self.models / "a.safetensors"
        self.b = self.models / "b.safetensors"
        self.a.write_bytes(b"first")
        catalog.save_card(self.db, self.a.name, self.a, records.stamp(self.a), cover=b"preview",
                          personal={"favorite": True, "weights": {"recommended": 0.55}},
                          remote={"versionId": 123, "modelId": 12, "triggers": ["example"]})

    def listed(self):
        return {card["name"]: card for card in catalog.catalog(self.db)}

    def test_same_contents_keep_edits(self):
        stat = self.a.stat()
        os.utime(self.a, ns=(stat.st_atime_ns, stat.st_mtime_ns + 2_000_000_000))
        self.assertTrue(self.listed()[self.a.name]["favorite"])
        catalog.save_card(self.db, self.a.name, self.a, records.stamp(self.a), personal={"tags": ["test"]})
        record = self.listed()[self.a.name]
        self.assertEqual((record["versionId"], record["weights"]["recommended"]), (123, 0.55))
        self.assertEqual(records.cover_bytes(self.db, self.a.name, records.stamp(self.a), record["coverId"]), b"preview")

    def test_move_back_preserves_latest_edit(self):
        self.a.rename(self.b)
        self.assertTrue(self.listed()[self.b.name]["favorite"])
        catalog.save_card(self.db, self.b.name, self.b, records.stamp(self.b), personal={"favorite": False})
        self.b.rename(self.a)
        self.assertFalse(self.listed()[self.a.name]["favorite"])

    def test_edit_replacement_before_scanning(self):
        self.a.rename(self.b)
        self.a.write_bytes(b"other")
        catalog.save_card(self.db, self.a.name, self.a, records.stamp(self.a), personal={"tags": ["replacement"]})
        cards = self.listed()
        self.assertTrue(cards[self.b.name]["favorite"])
        self.assertFalse(cards[self.a.name]["favorite"])
        restored, picked = catalog.resolve_selection(self.db, [{"name": self.a.name}, {"name": self.a.name, "current": True}])
        self.assertEqual((restored["name"], picked["name"]), (self.b.name, self.a.name))

    def test_sidecars_complement_each_other(self):
        self.a.with_suffix(".civitai.info").write_text(json.dumps({"id": 33, "trainedWords": ["portrait"]}))
        meta = self.a.with_suffix(".metadata.json")
        for data in ({}, {"base_model": "SDXL"}):
            meta.write_text(json.dumps(data))
            info = records.sidecar(self.a, None)
            self.assertEqual((info["triggers"], info["versionId"]), (["portrait"], 33))
        self.assertEqual(info["base"], "SDXL")
        meta.write_text('{"id":44}')
        self.assertFalse(records.sidecar(self.a, None).get("triggers"))


if __name__ == "__main__":
    unittest.main()
