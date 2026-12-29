import json
import os
from contextlib import closing
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zipfile

from app import SessionStore
from scripts.backup_runtime import create_backup, verify_backup


class BackupTests(unittest.TestCase):
    def test_backup_contains_consistent_database_video_and_verified_manifest(self):
        with tempfile.TemporaryDirectory() as temporary:
            runtime = Path(temporary) / "runtime"
            backups = Path(temporary) / "external-backups"
            data = runtime / "data"
            store = SessionStore(data)
            with closing(store.connect()) as conn, conn:
                store._audit(conn, "operator", "inspection.saved", "record", {"v": 1})
            video = data / "videos" / "inspection" / "recording.webm"
            video.parent.mkdir(parents=True)
            video.write_bytes(b"\x1a\x45\xdf\xa3video")
            with patch.dict(os.environ, {"PREOP_RUNTIME_DIR": str(runtime)}):
                archive = create_backup(backups)
            manifest = verify_backup(archive)
            self.assertTrue(manifest["audit"]["valid"])
            self.assertIn("data/inspections.sqlite3", manifest["files"])
            self.assertIn("data/videos/inspection/recording.webm", manifest["files"])
            with zipfile.ZipFile(archive) as bundle:
                self.assertEqual(json.loads(bundle.read("manifest.json"))["format"], 1)


if __name__ == "__main__":
    unittest.main()
