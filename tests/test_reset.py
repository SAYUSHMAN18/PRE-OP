import copy
from contextlib import closing
import sqlite3
import tempfile
import unittest
import uuid
from pathlib import Path
from app import Application, AppError
from test_app import ROOT, FakeTranscriber, FakeMicrophone


class InspectionResetTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.app = Application(
            ROOT,
            Path(self.temp.name),
            transcriber=FakeTranscriber(),
            microphone=FakeMicrophone(),
        )

    def record(self, machine="motorcycle-demo", version=0):
        record = {
            "id": str(uuid.uuid4()),
            "machineId": machine,
            "checklistVersion": self.app.definition["version"],
            "activeIndex": 0,
            "startedAt": "2026-10-09T10:00:00Z",
            "entries": {},
            "resetVersion": version,
        }
        self.app.dispatch("POST", "/api/session", {}, record)
        return record

    def reset(self, record):
        return self.app.dispatch(
            "POST",
            "/api/inspections/reset",
            {},
            {
                "machineId": record["machineId"],
                "inspectionId": record["id"],
                "resetVersion": record.get("resetVersion", 0),
            },
        )

    def test_reset_removes_all_machine_records_events_and_video_only_for_that_machine(
        self,
    ):
        record = self.record()
        older = self.record()
        other = self.record("cat-966m")
        video_id = str(uuid.uuid4())
        self.app.save_video(
            record["id"], video_id, "video/webm", b"\x1a\x45\xdf\xa3video"
        )
        result = self.reset(record)
        self.assertEqual(result["deletedRecords"], 2)
        self.assertFalse((self.app.video_directory / record["id"]).exists())
        self.assertIsNone(self.app.store.latest("motorcycle-demo"))
        self.assertEqual(self.app.store.latest("cat-966m")["id"], other["id"])
        with closing(sqlite3.connect(self.app.store.path)) as conn:
            self.assertEqual(
                conn.execute(
                    "SELECT COUNT(*) FROM events WHERE inspection_id IN (?,?)",
                    (record["id"], older["id"]),
                ).fetchone()[0],
                0,
            )

    def test_stale_autosave_and_video_upload_cannot_restore_deleted_evidence(self):
        record = self.record()
        self.reset(record)
        with self.assertRaises(AppError) as error:
            self.app.dispatch("POST", "/api/session", {}, record)
        self.assertEqual(error.exception.status, 409)
        raw = b"\x1a\x45\xdf\xa3video"
        with self.assertRaises(AppError):
            self.app.save_video(record["id"], str(uuid.uuid4()), "video/webm", raw)
        # An offline old tab cannot use a new ID to bypass the generation check.
        stale = copy.deepcopy(record)
        stale["id"] = str(uuid.uuid4())
        with self.assertRaises(AppError):
            self.app.dispatch("POST", "/api/session", {}, stale)
        with self.assertRaises(AppError):
            self.app.save_video(
                stale["id"], str(uuid.uuid4()), "video/webm", raw, "motorcycle-demo", 0
            )
        fresh = self.record(version=1)
        self.app.save_video(
            fresh["id"], str(uuid.uuid4()), "video/webm", raw, "motorcycle-demo", 1
        )
        self.assertEqual(self.app.store.latest("motorcycle-demo")["id"], fresh["id"])

    def test_stale_reset_and_cross_machine_id_are_rejected(self):
        record = self.record()
        other = self.record("cat-966m")
        wrong = {**record, "id": other["id"]}
        with self.assertRaises(AppError):
            self.reset(wrong)
        self.reset(record)
        with self.assertRaises(AppError) as error:
            self.reset(record)
        self.assertEqual(error.exception.status, 409)
        self.assertEqual(self.app.store.latest("cat-966m")["id"], other["id"])

    def test_reset_removes_unsubmitted_video_and_publishes_phone_cleanup_state(self):
        record = {
            "machineId": "motorcycle-demo",
            "id": str(uuid.uuid4()),
            "resetVersion": 0,
        }
        self.app.save_video(
            record["id"], str(uuid.uuid4()), "video/webm", b"\x1a\x45\xdf\xa3video"
        )
        self.reset(record)
        state = self.app.dispatch("GET", "/api/inspection-state", {}, None)
        self.assertEqual(state["resetVersions"]["motorcycle-demo"], 1)
        self.assertIn(record["id"], state["deletedInspectionIds"])
        self.assertFalse((self.app.video_directory / record["id"]).exists())
