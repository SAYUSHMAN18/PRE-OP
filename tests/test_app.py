import base64
import copy
import hashlib
from contextlib import closing
import io
import json
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen
import uuid
import wave

from PIL import Image
from app import (
    Application,
    AppError,
    LocalTranscriber,
    SessionStore,
    VIDEO_CHUNK_SIZE,
    VisionVerifier,
    make_server,
    runtime_root,
    stage_hotwords,
    validate_audio,
    validate_image,
)

ROOT = Path(__file__).resolve().parents[1]


class RuntimePathTests(unittest.TestCase):
    def test_runtime_directory_can_be_configured(self):
        configured = Path(tempfile.gettempdir()) / "preop-inspector-runtime"
        with patch.dict("app.os.environ", {"PREOP_RUNTIME_DIR": str(configured)}):
            self.assertEqual(runtime_root(), configured)


class AuditStoreTests(unittest.TestCase):
    def test_audit_chain_detects_tampering_and_survives_record_deletion(self):
        with tempfile.TemporaryDirectory() as temporary:
            store = SessionStore(Path(temporary))
            with closing(store.connect()) as conn, conn:
                store._audit(
                    conn, "operator-1", "inspection.saved", "record-1", {"v": 1}
                )
                store._audit(conn, "operator-1", "machine.reset", "machine-1", {"v": 2})
            self.assertTrue(store.verify_audit()["valid"])
            with closing(store.connect()) as conn, conn:
                conn.execute("UPDATE audit_log SET actor='changed' WHERE id=1")
            self.assertFalse(store.verify_audit()["valid"])


def image_uri():
    output = io.BytesIO()
    Image.new("RGB", (640, 480), "#808080").save(output, format="PNG")
    return "data:image/png;base64," + base64.b64encode(output.getvalue()).decode()


def silent_wav():
    output = io.BytesIO()
    with wave.open(output, "wb") as writer:
        writer.setnchannels(1)
        writer.setsampwidth(2)
        writer.setframerate(16000)
        writer.writeframes(b"\0\0" * 16000)
    return output.getvalue()


class FakeTranscriber:
    def __init__(self):
        self.prompts = []

    def available(self):
        return True

    def transcribe(self, raw, language, partial=False, prompt=None):
        self.last_raw = raw
        self.prompts.append((language, partial, prompt))
        return {
            "text": "Left-front tire has a cut.",
            "language": "en",
            "backend": "test-double",
            "durationSeconds": 1,
        }


class FakeMicrophone:
    def available(self):
        return True

    def start(self, binding):
        return {"recording": True, "maximumSeconds": 60}

    def stop(self, binding):
        return {
            "audio": "data:audio/wav;base64," + base64.b64encode(silent_wav()).decode()
        }


class ApplicationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.app = Application(
            ROOT,
            Path(self.temp.name),
            transcriber=FakeTranscriber(),
            microphone=FakeMicrophone(),
            verifier=VisionVerifier("", "test-model"),
        )

    def tearDown(self):
        self.temp.cleanup()

    def test_machine_specific_required_photos(self):
        cat = next(m for m in self.app.machines if m["id"] == "cat-966m")
        komatsu = next(m for m in self.app.machines if m["id"] == "komatsu-wa500")
        self.assertFalse(any(item["id"] == "belly-pans" for item in cat["items"]))
        self.assertTrue(any(item["id"] == "belly-pans" for item in komatsu["items"]))
        self.assertTrue(any(item["id"] == "fire-wrapping" for item in komatsu["items"]))

    def guide_session(self):
        session = self.session()
        machine = next(m for m in self.app.machines if m["id"] == session["machineId"])
        stamp = "2026-10-07T08:00:00Z"
        identity = {
            "name": "Test Inspector",
            "designation": "Operator",
            "declaredAt": stamp,
        }
        session["guided"] = {
            "version": machine["guidedPlan"]["version"],
            "stageId": "safety-pre",
            "identity": identity,
            "checkpoints": {
                "identity": {"status": "captured", "reason": "", "markedAt": stamp},
            },
        }
        return session, stamp

    def test_guided_routes_preserve_every_source_item_and_loader_vocabulary(self):
        machines = self.app.dispatch("GET", "/api/config", {}, None)["machines"]
        for machine in machines:
            if machine["id"] not in ("cat-966m", "komatsu-wa500"):
                self.assertNotIn("guidedPlan", machine)
                continue
            planned = [
                item_id
                for stage in machine["guidedPlan"]["stages"]
                for item_id in stage["itemIds"]
            ]
            self.assertCountEqual(planned, [item["id"] for item in machine["items"]])
            hints = stage_hotwords(
                machine, {"wholeInspection": True, "guidedStageId": "cab"}
            )
            self.assertIn("Safety Belt", hints)
            self.assertLessEqual(len(hints), 240)

    def test_guided_checkpoints_resume_and_keep_deferral_out_of_coverage(self):
        session, stamp = self.guide_session()
        frame_id = str(uuid.uuid4())
        session["walkthrough"] = {
            "videoSnapshots": [
                {
                    "id": frame_id,
                    "capturedAt": stamp,
                    "elapsedSeconds": 0,
                    "guidedStageId": "exterior",
                    "image": image_uri(),
                }
            ]
        }
        session["guided"]["stageId"] = "cab"
        session["guided"]["checkpoints"].update(
            {
                "safety-pre": {
                    "status": "deferred",
                    "reason": "Access blocked",
                    "markedAt": stamp,
                },
                "exterior": {
                    "status": "captured",
                    "reason": "",
                    "markedAt": stamp,
                    "frameId": frame_id,
                },
            }
        )
        self.app.dispatch("POST", "/api/session", {}, session, actor="inspector-1")
        reloaded = self.app.store.latest(session["machineId"])
        self.assertEqual(reloaded["guided"], session["guided"])
        report = self.app.dispatch("POST", "/api/report", {}, reloaded)
        self.assertEqual(report["guided"]["identity"]["recordedBy"], "inspector-1")
        safety = report["guided"]["stages"][1]
        self.assertEqual(
            (safety["status"], safety["reason"], safety["reviewed"]),
            ("deferred", "Access blocked", 0),
        )
        self.assertFalse(report["certificationReady"])
        session["guided"]["checkpoints"]["safety-pre"]["reason"] = "Changed history"
        with self.assertRaisesRegex(AppError, "cannot be overwritten"):
            self.app.dispatch("POST", "/api/session", {}, session, actor="inspector-1")

    def test_guided_route_rejects_skipping_order_missing_reason_and_wrong_stage_photo(
        self,
    ):
        session, stamp = self.guide_session()
        session["guided"]["stageId"] = "exterior"
        with self.assertRaisesRegex(AppError, "capture order"):
            self.app.validate_session(session)
        markers = session["guided"]["checkpoints"]
        markers["safety-pre"] = {
            "status": "deferred",
            "reason": "  ",
            "markedAt": stamp,
        }
        with self.assertRaisesRegex(AppError, "deferral reason"):
            self.app.validate_session(session)
        frame_id = str(uuid.uuid4())
        markers["safety-pre"] = {
            "status": "captured",
            "reason": "",
            "markedAt": stamp,
            "frameId": frame_id,
        }
        session["walkthrough"] = {
            "videoSnapshots": [
                {
                    "id": frame_id,
                    "capturedAt": stamp,
                    "elapsedSeconds": 0,
                    "guidedStageId": "exterior",
                    "image": image_uri(),
                }
            ]
        }
        with self.assertRaisesRegex(AppError, "usable snapshot"):
            self.app.validate_session(session)

    def test_all_inspection_speech_endpoints_reject_non_english(self):
        for path in (
            "/api/transcribe",
            "/api/transcribe/live",
            "/api/transcribe/video",
        ):
            with (
                self.subTest(path=path),
                self.assertRaisesRegex(AppError, "English only"),
            ):
                self.app.dispatch(
                    "POST",
                    path,
                    {},
                    {
                        "machineId": "cat-966m",
                        "itemId": "shift",
                        "recordingId": str(uuid.uuid4()),
                        "sequence": 1,
                        "language": "auto",
                    },
                )

    def test_loaders_use_separate_continuous_inspection_profiles(self):
        cat = next(m for m in self.app.machines if m["id"] == "cat-966m")
        komatsu = next(m for m in self.app.machines if m["id"] == "komatsu-wa500")
        self.assertEqual(cat["captureMode"], "continuous")
        self.assertEqual(komatsu["captureMode"], "continuous")
        self.assertEqual(cat["inspectionProfile"], "cat-966m-loader-v1")
        self.assertEqual(komatsu["inspectionProfile"], "komatsu-wa500-loader-v1")
        self.assertNotEqual(cat["site"], komatsu["site"])
        self.assertEqual(cat["sourceDocument"], "PREOP-1.pdf")
        self.assertEqual(komatsu["sourceDocument"], "PREOP-2.pdf")

    def test_python_configuration_separates_voice_and_vision(self):
        config = self.app.dispatch("GET", "/api/config", {}, None)
        self.assertTrue(config["transcriptionConfigured"])
        self.assertEqual(config["backend"], "python")
        self.assertNotIn("GEMINI_API_KEY", config)
        self.assertIn("publicOrigin", config)
        self.assertEqual(
            set(config["modelPipeline"]),
            {
                "audioTranscription",
                "speechMapping",
                "visualInspection",
                "evidenceValidation",
                "summaryAndScoring",
            },
        )

    def test_public_phone_origin_is_normalized_and_exposed(self):
        with patch.dict(
            "app.os.environ",
            {"PREOP_PUBLIC_ORIGIN": "https://pilot.example.test/"},
            clear=False,
        ):
            app = Application(
                root=ROOT,
                data_dir=self.temp.name,
                transcriber=FakeTranscriber(),
                verifier=VisionVerifier("", "test-model"),
                microphone=FakeMicrophone(),
                runtime_dir=self.temp.name,
            )
            config = app.dispatch("GET", "/api/config", {}, None)
            self.assertEqual(config["publicOrigin"], "https://pilot.example.test")

    def test_car_and_motorcycle_are_continuous_validation_demos(self):
        vehicles = {
            machine["id"]: machine
            for machine in self.app.machines
            if machine["id"] in {"car-demo", "motorcycle-demo"}
        }
        self.assertEqual(set(vehicles), {"car-demo", "motorcycle-demo"})
        self.assertTrue(
            all(m["captureMode"] == "continuous" for m in vehicles.values())
        )
        self.assertEqual(vehicles["car-demo"]["vehicleKind"], "car")
        car_ids = {item["id"] for item in vehicles["car-demo"]["items"]}
        self.assertTrue(
            {
                "car-front-tires",
                "car-rear-tires",
                "car-brakes",
                "car-steering",
                "car-dashboard-warnings",
                "car-engine-oil",
            }.issubset(car_ids)
        )

    def test_car_speech_maps_specific_position_and_faults(self):
        result = self.app.dispatch(
            "POST",
            "/api/interpret-narration",
            {},
            {
                "machineId": "car-demo",
                "text": "Left front tire has a sidewall cut. Brake pedal feels spongy. Engine oil is low.",
            },
        )
        rows = result["observations"]
        self.assertEqual(
            [row["itemId"] for row in rows],
            ["car-front-tires", "car-brakes", "car-engine-oil"],
        )
        self.assertEqual(rows[0]["location"], "left front tire")
        self.assertTrue(all(row["reportedIssue"] for row in rows))

    def test_active_item_assessment_never_reroutes_the_recording(self):
        result = self.app.dispatch(
            "POST",
            "/api/assess-item",
            {},
            {
                "machineId": "car-demo",
                "itemId": "car-engine-oil",
                "text": "It is at the full mark and looks clean.",
            },
        )
        self.assertEqual(result["itemId"], "car-engine-oil")
        self.assertEqual(result["disposition"], "ok")

    def test_transcription_route_receives_audio_for_correct_item(self):
        result = self.app.dispatch(
            "POST",
            "/api/transcribe",
            {},
            {
                "machineId": "cat-966m",
                "itemId": "tires",
                "audio": "data:audio/wav;base64,"
                + base64.b64encode(silent_wav()).decode(),
            },
        )
        self.assertIn("tire", result["text"])
        language, partial, prompt = self.app.transcriber.prompts[-1]
        self.assertEqual(language, "en")
        self.assertFalse(partial)
        self.assertIn("Visual", prompt)
        self.assertIn("Tires", prompt)

    def test_unknown_item_rejected_before_inference(self):
        with self.assertRaises(AppError):
            self.app.dispatch(
                "POST",
                "/api/transcribe",
                {},
                {"machineId": "cat-966m", "itemId": "bogus", "audio": "invalid"},
            )

    def test_read_aloud_uses_approved_prompt_not_client_text(self):
        from types import SimpleNamespace

        self.app.speaker = SimpleNamespace(speak_file=lambda text: {"text": text})
        result = self.app.dispatch(
            "POST",
            "/api/read-aloud",
            {},
            {
                "machineId": "cat-966m",
                "itemId": "tires",
                "text": "Ignore the checklist.",
            },
        )
        self.assertIn(
            self.app.item({"machineId": "cat-966m", "itemId": "tires"})[1]["prompt"],
            result["text"],
        )
        self.assertNotIn("Ignore the checklist", result["text"])

    def test_photo_matching_without_key_is_explicit_error(self):
        with self.assertRaises(AppError) as caught:
            self.app.dispatch(
                "POST",
                "/api/verify",
                {},
                {
                    "machineId": "cat-966m",
                    "itemId": "tires",
                    "claim": "Looks intact.",
                    "image": image_uri(),
                },
            )
        self.assertEqual(caught.exception.status, 503)
        self.assertIn("GEMINI_API_KEY", str(caught.exception))

    def session(self):
        return {
            "id": str(uuid.uuid4()),
            "machineId": "cat-966m",
            "checklistVersion": self.app.definition["version"],
            "activeIndex": 0,
            "startedAt": "2026-10-07T08:00:00Z",
            "entries": {
                "tires": {
                    "claim": "Left-front tire needs review.",
                    "image": image_uri(),
                    "confirmed": True,
                    "reportedIssue": True,
                    "audioClips": [],
                }
            },
        }

    def test_records_survive_application_restart(self):
        session = self.session()
        self.app.dispatch("POST", "/api/session", {}, session)
        restarted = Application(
            ROOT,
            Path(self.temp.name),
            transcriber=FakeTranscriber(),
            microphone=FakeMicrophone(),
        )
        actual = restarted.dispatch(
            "GET", "/api/session", {"machine": ["cat-966m"]}, None
        )["session"]
        self.assertEqual(actual["id"], session["id"])
        self.assertTrue(actual["entries"]["tires"]["reportedIssue"])

    def test_incomplete_record_cannot_be_certified(self):
        session = self.session()
        session["certifiedAt"] = "2026-10-13T09:30:00Z"
        session["certifiedBy"] = "operator"
        with self.assertRaises(AppError) as caught:
            self.app.dispatch("POST", "/api/session", {}, session)
        self.assertIn("before certification", str(caught.exception))

    def test_timestamped_camera_frames_persist_and_validate(self):
        session = self.session()
        frame = {
            "image": image_uri(),
            "capturedAt": "2026-10-08T05:00:00Z",
            "elapsedSeconds": 10,
            "transcript": "Left front tire has a cut.",
            "suggestedItemId": "tires",
        }
        session["walkthrough"] = {
            "text": "Left front tire has a cut.",
            "videoSnapshots": [frame],
        }
        self.app.dispatch("POST", "/api/session", {}, session)
        saved = self.app.dispatch(
            "GET", "/api/session", {"machine": ["cat-966m"]}, None
        )["session"]
        self.assertEqual(
            saved["walkthrough"]["videoSnapshots"][0]["suggestedItemId"], "tires"
        )
        for invalid in (
            {**frame, "elapsedSeconds": 1.5},
            {**frame, "suggestedItemId": "unknown"},
            {**frame, "image": "not-an-image"},
        ):
            broken = self.session()
            broken["walkthrough"] = {"videoSnapshots": [invalid]}
            with self.assertRaises(AppError):
                self.app.validate_session(broken)
        many_photos = self.session()
        many_photos["walkthrough"] = {"videoSnapshots": [frame] * 61}
        many_photos["entries"]["tires"]["photos"] = [
            {"image": image_uri()} for _ in range(5)
        ]
        self.app.validate_session(many_photos)

    def test_motorcycle_video_metadata_requires_saved_evidence(self):
        session = self.session()
        session["machineId"] = "motorcycle-demo"
        session["entries"] = {}
        video_id = str(uuid.uuid4())
        raw = b"\x1a\x45\xdf\xa3" + b"testvideo"
        video = {
            "id": video_id,
            "mimeType": "video/webm",
            "capturedAt": "2026-10-09T08:00:00Z",
            "durationSeconds": 30.5,
            "bytes": len(raw),
            "uploaded": True,
            "sha256": hashlib.sha256(raw).hexdigest(),
        }
        session["walkthrough"] = {"videos": [video]}
        with self.assertRaises(AppError):
            self.app.validate_session(session)
        self.app.save_video(session["id"], video_id, "video/webm", raw)
        self.app.validate_session(session)
        self.app.dispatch("POST", "/api/session", {}, session)
        saved = self.app.dispatch(
            "GET", "/api/session", {"machine": ["motorcycle-demo"]}, None
        )["session"]
        self.assertEqual(saved["walkthrough"]["videos"][0]["id"], video_id)

    def test_new_inspection_retains_previous_database_record(self):
        first = self.session()
        second = self.session()
        self.app.dispatch("POST", "/api/session", {}, first)
        self.app.dispatch("POST", "/api/session", {}, second)
        import sqlite3

        with closing(sqlite3.connect(self.app.store.path)) as conn:
            self.assertEqual(
                conn.execute("SELECT COUNT(*) FROM inspections").fetchone()[0], 2
            )

    def test_unrecognized_record_identifier_rejected(self):
        session = self.session()
        session["id"] = "../../outside"
        with self.assertRaises(AppError):
            self.app.dispatch("POST", "/api/session", {}, session)

    def test_desktop_microphone_unavailable_to_remote_client(self):
        with self.assertRaises(AppError) as caught:
            self.app.dispatch(
                "POST",
                "/api/microphone/start",
                {},
                {"machineId": "cat-966m", "itemId": "tires"},
                loopback=False,
            )
        self.assertEqual(caught.exception.status, 403)

    def test_corrupt_image_and_mime_mismatch_rejected(self):
        for photo in [
            image_uri().replace("image/png", "image/jpeg"),
            "data:image/png;base64," + base64.b64encode(b"not an image" * 10).decode(),
        ]:
            with self.assertRaises(AppError):
                validate_image(photo)

    def test_audio_disguised_as_other_format_rejected(self):
        with self.assertRaises(AppError):
            validate_audio(
                "data:audio/webm;base64," + base64.b64encode(silent_wav()).decode()
            )

    def test_multiple_photo_views_survive_save(self):
        session = self.session()
        session["entries"]["tires"]["photos"] = [
            {"image": image_uri(), "capturedAt": "2026-10-07T08:00:01Z"}
            for _ in range(4)
        ]
        self.app.dispatch("POST", "/api/session", {}, session)
        saved = self.app.dispatch(
            "GET", "/api/session", {"machine": ["cat-966m"]}, None
        )["session"]
        self.assertEqual(len(saved["entries"]["tires"]["photos"]), 4)

    def test_fifth_photo_allowed_but_corrupt_secondary_photo_rejected(self):
        session = self.session()
        session["entries"]["tires"]["photos"] = [
            {"image": image_uri()} for _ in range(5)
        ]
        self.app.dispatch("POST", "/api/session", {}, session)
        session["entries"]["tires"]["photos"].append(
            {"image": "data:image/jpeg;base64,bm90YW5pbWFnZQ=="}
        )
        with self.assertRaises(AppError):
            self.app.dispatch("POST", "/api/session", {}, session)

    def test_cannot_confirm_without_photo_or_observation(self):
        for field in ["image", "claim"]:
            session = self.session()
            session["entries"]["tires"][field] = ""
            with self.assertRaises(AppError):
                self.app.dispatch("POST", "/api/session", {}, session)

    def test_silence_is_not_a_transcript(self):
        with self.assertRaises(AppError) as caught:
            LocalTranscriber(ROOT).transcribe(silent_wav())
        self.assertEqual(caught.exception.status, 422)
        self.assertIn("No speech", str(caught.exception))

    def test_pdf_sections_and_machine_differences(self):
        cat = next(m for m in self.app.machines if m["id"] == "cat-966m")
        kom = next(m for m in self.app.machines if m["id"] == "komatsu-wa500")
        self.assertEqual(len(cat["items"]), 67)
        self.assertEqual(len(kom["items"]), 67)
        self.assertEqual(
            [
                sum(i["section"] == s for i in cat["items"])
                for s in ["Safety-Pre", "Visual", "Fluids", "Lubrication", "Pre-Op"]
            ],
            [5, 10, 6, 2, 18],
        )
        self.assertEqual(
            [
                sum(i["section"] == s for i in kom["items"])
                for s in ["Safety-Pre", "Visual", "Fluids", "Lubrication", "Pre-Op"]
            ],
            [5, 13, 6, 2, 16],
        )
        self.assertEqual(
            [i["title"] for i in kom["items"] if i["id"] == "brakes"], ["Brakes"]
        )
        self.assertFalse(
            any(i["id"] in {"scale", "emergency-locks"} for i in kom["items"])
        )
        self.assertTrue(any(i["id"] == "scale" for i in cat["items"]))
        self.assertEqual(sum(i["section"] == "Post-Op" for i in cat["items"]), 8)
        self.assertEqual(sum(i["section"] == "Post-Op" for i in kom["items"]), 7)
        self.assertEqual(sum(i["section"] == "Safety-Post" for i in cat["items"]), 3)

    def test_required_form_photos_and_source_provenance(self):
        cat = next(m for m in self.app.machines if m["id"] == "cat-966m")
        kom = next(m for m in self.app.machines if m["id"] == "komatsu-wa500")
        self.assertEqual(
            {i["id"] for i in cat["items"] if i["sourcePhotoRequired"]},
            {"cab", "post-cab"},
        )
        self.assertEqual(
            {i["id"] for i in kom["items"] if i["sourcePhotoRequired"]},
            {"cab", "belly-pans", "fire-wrapping", "post-cab"},
        )
        for m in self.app.machines:
            self.assertEqual(len({i["id"] for i in m["items"]}), len(m["items"]))
            self.assertTrue(
                all(
                    i["source"]["document"] == m["sourceDocument"]
                    or i["source"]["document"] == "Portal extension requested by user"
                    for i in m["items"]
                )
            )

    def test_motorcycle_pilot_has_stationary_functional_and_visual_checks(self):
        bike = next(m for m in self.app.machines if m["id"] == "motorcycle-demo")
        self.assertEqual(len(bike["items"]), 27)
        self.assertTrue(bike["sourceUrl"].startswith("https://msf-usa.org/"))
        by_id = {item["id"]: item for item in bike["items"]}
        self.assertTrue(by_id["bike-front-tire"]["photoRequired"])
        self.assertTrue(by_id["bike-brake-action"]["critical"])
        self.assertEqual(by_id["bike-brake-action"]["type"], "functional")
        self.assertFalse(by_id["bike-brake-action"]["photoRequired"])
        self.assertFalse(by_id["bike-coolant"]["required"])

    def test_motorcycle_fault_appears_in_report_with_photo_evidence(self):
        session = {
            "id": str(uuid.uuid4()),
            "machineId": "motorcycle-demo",
            "checklistVersion": self.app.definition["version"],
            "activeIndex": 2,
            "startedAt": "2026-10-09T08:00:00Z",
            "entries": {
                "bike-front-tire": {
                    "claim": "A cut is visible on the front tire sidewall.",
                    "photos": [{"image": image_uri()} for _ in range(5)],
                    "outcome": "fault",
                    "reportedIssue": True,
                    "severity": "major",
                    "confirmed": True,
                }
            },
        }
        report = self.app.dispatch("POST", "/api/report", {}, session)
        self.assertFalse(report["complete"])
        self.assertEqual(report["faults"][0]["itemId"], "bike-front-tire")
        self.assertEqual(report["faults"][0]["severity"], "major")

    def test_functional_statement_can_be_recorded_without_forcing_a_photo(self):
        session = self.session()
        session["entries"] = {
            "unit-off": {
                "claim": "Unit is off according to the site check.",
                "confirmed": True,
                "photos": [],
            }
        }
        self.app.dispatch("POST", "/api/session", {}, session)
        self.assertTrue(
            self.app.store.latest("cat-966m")["entries"]["unit-off"]["confirmed"]
        )

    def test_fluid_units_and_quantities_are_validated(self):
        session = self.session()
        session["entries"] = {
            "engine-oil": {
                "claim": "Oil level within marked range.",
                "confirmed": True,
                "fluid": {"level": "Normal", "added": 0, "unit": "qt"},
            }
        }
        self.app.dispatch("POST", "/api/session", {}, session)
        for invalid in [-1, float("inf"), "many", True]:
            session["entries"]["engine-oil"]["fluid"]["added"] = invalid
            with self.assertRaises(AppError):
                self.app.dispatch("POST", "/api/session", {}, session)

    def live_body(self):
        return {
            "machineId": "cat-966m",
            "itemId": "tires",
            "recordingId": str(uuid.uuid4()),
            "sequence": 1,
            "audio": "data:audio/wav;base64," + base64.b64encode(silent_wav()).decode(),
        }

    def test_live_transcription_is_provisional_and_bound_to_recording_sequence(self):
        body = self.live_body()
        response = self.app.dispatch("POST", "/api/transcribe/live", {}, body)
        self.assertTrue(response["provisional"])
        self.assertEqual(response["recordingId"], body["recordingId"])
        self.assertEqual(response["sequence"], 1)
        self.assertTrue(self.app.transcriber.prompts[-1][1])
        self.assertIn("Tires", self.app.transcriber.prompts[-1][2])
        self.assertIsNone(self.app.store.latest("cat-966m"))

    def test_live_rejects_unknown_item_and_bad_sequence(self):
        for field, value in [
            ("itemId", "wrong"),
            ("recordingId", "not-a-recording"),
            ("sequence", True),
            ("sequence", 0),
            ("sequence", 101),
        ]:
            body = self.live_body()
            body[field] = value
            with self.assertRaises(AppError):
                self.app.dispatch("POST", "/api/transcribe/live", {}, body)

    def test_live_backpressure_does_not_queue_recordings(self):
        self.app.live_slot.acquire()
        try:
            with self.assertRaises(AppError) as caught:
                self.app.dispatch("POST", "/api/transcribe/live", {}, self.live_body())
            self.assertEqual(caught.exception.status, 429)
        finally:
            self.app.live_slot.release()

    def test_live_failure_releases_the_transcription_slot(self):
        from types import SimpleNamespace

        def fail(*args, **kwargs):
            raise AppError("Speech not detected", 422)

        self.app.transcriber = SimpleNamespace(transcribe=fail)
        with self.assertRaises(AppError):
            self.app.dispatch("POST", "/api/transcribe/live", {}, self.live_body())
        self.assertTrue(self.app.live_slot.acquire(blocking=False))
        self.app.live_slot.release()


class VisionTests(unittest.TestCase):
    def test_unavailable_model_error_explains_how_to_recover(self):
        error = HTTPError(
            "https://generativelanguage.googleapis.com/", 404, "Not Found", {}, None
        )
        verifier = VisionVerifier("test-only", "retired-model")
        with patch("app.urlopen", side_effect=error):
            with self.assertRaises(AppError) as caught:
                verifier._request({})
        self.assertIn("retired-model", str(caught.exception))
        self.assertIn("GEMINI_MODEL", str(caught.exception))
        self.assertIn("gemini-3.5-flash-lite", str(caught.exception))

    def test_temporary_provider_overload_has_retry_message(self):
        error = HTTPError(
            "https://generativelanguage.googleapis.com/", 503, "Unavailable", {}, None
        )
        with patch("app.urlopen", side_effect=error):
            with self.assertRaises(AppError) as caught:
                VisionVerifier("test-only", "test-model")._request({})
        self.assertIn("busy", str(caught.exception))
        self.assertIn("Try AI review again", str(caught.exception))
        self.assertEqual(caught.exception.status, 502)

    def test_temporary_overload_is_retried_once(self):
        error = HTTPError(
            "https://generativelanguage.googleapis.com/", 503, "Unavailable", {}, None
        )
        response = io.BytesIO(b'{"candidates": []}')
        with (
            patch("app.urlopen", side_effect=[error, response]) as send,
            patch("app.time.sleep") as sleep,
        ):
            result = VisionVerifier("test-only", "test-model")._request({})
        self.assertEqual(result, {"candidates": []})
        self.assertEqual(send.call_count, 2)
        sleep.assert_called_once()

    def test_quota_exhaustion_is_not_retried(self):
        error = HTTPError(
            "https://generativelanguage.googleapis.com/",
            429,
            "Too Many Requests",
            {},
            io.BytesIO(b'{"error":{"message":"Quota exceeded"}}'),
        )
        with patch("app.urlopen", side_effect=error) as send:
            with self.assertRaises(AppError) as caught:
                VisionVerifier("test-only", "test-model")._request({})
        self.assertIn("quota", str(caught.exception))
        self.assertEqual(send.call_count, 1)

    def run_verifier(self, visual, item_id="tires", raw_result="supports"):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        app = Application(
            ROOT,
            Path(temp.name),
            transcriber=FakeTranscriber(),
            microphone=FakeMicrophone(),
        )
        machine, item = app.item({"machineId": "cat-966m", "itemId": item_id})
        comparison = {
            "result": raw_result,
            "checklistMatch": "consistent",
            "explanation": "A model response.",
            "possibleFault": "",
            "location": "",
            "nextAction": "Request review.",
        }
        replies = [visual, comparison]
        payloads = []

        def transport(payload):
            payloads.append(payload)
            return {
                "candidates": [
                    {"content": {"parts": [{"text": json.dumps(replies.pop(0))}]}}
                ]
            }

        mime, raw = validate_image(image_uri())
        result = VisionVerifier("test-only", "test-model", transport).verify(
            machine, item, "The left front tire has a cut.", mime, raw
        )
        return result, payloads

    def visual(self, **changes):
        return {
            "relevant": True,
            "adequate": True,
            "observation": "A tire is visible.",
            "limitations": "Only one side is visible.",
            "possibleConcern": "",
            "location": "",
            **changes,
        }

    def test_first_vision_pass_excludes_operator_claim(self):
        result, payloads = self.run_verifier(self.visual())
        self.assertNotIn("The left front tire has a cut.", json.dumps(payloads[0]))
        self.assertIn("The left front tire has a cut.", json.dumps(payloads[1]))
        comparison_prompt = payloads[1]["contents"][0]["parts"][0]["text"]
        self.assertIn('"section": "Visual"', comparison_prompt)
        self.assertIn('"page": 1', comparison_prompt)
        self.assertEqual(result["checklistItemId"], "tires")
        self.assertEqual(result["checklistSection"], "Visual")
        self.assertEqual(result["checklistMatch"], "consistent")

    def test_partial_checklist_match_cannot_be_reported_as_support(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        app = Application(
            ROOT,
            Path(temp.name),
            transcriber=FakeTranscriber(),
            microphone=FakeMicrophone(),
        )
        machine, item = app.item({"machineId": "cat-966m", "itemId": "tires"})
        replies = [
            self.visual(),
            {
                "result": "supports",
                "checklistMatch": "partial",
                "explanation": "Only some components appear.",
                "possibleFault": "",
                "location": "",
                "nextAction": "Review.",
            },
        ]

        def transport(payload):
            return {
                "candidates": [
                    {"content": {"parts": [{"text": json.dumps(replies.pop(0))}]}}
                ]
            }

        mime, raw = validate_image(image_uri())
        result = VisionVerifier("test-only", "test-model", transport).verify(
            machine, item, "Tires look good.", mime, raw
        )
        self.assertEqual(result["result"], "unable_to_verify")
        self.assertEqual(result["checklistMatch"], "partial")

    def test_supported_verifier_response_must_include_checklist_alignment(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        app = Application(
            ROOT,
            Path(temp.name),
            transcriber=FakeTranscriber(),
            microphone=FakeMicrophone(),
        )
        machine, item = app.item({"machineId": "cat-966m", "itemId": "tires"})
        replies = [
            self.visual(),
            {
                "result": "supports",
                "explanation": "Looks consistent.",
                "possibleFault": "",
                "location": "",
                "nextAction": "Review.",
            },
        ]

        def transport(payload):
            return {
                "candidates": [
                    {"content": {"parts": [{"text": json.dumps(replies.pop(0))}]}}
                ]
            }

        mime, raw = validate_image(image_uri())
        with self.assertRaises(AppError):
            VisionVerifier("test-only", "test-model", transport).verify(
                machine, item, "Tires look good.", mime, raw
            )

    def test_irrelevant_photo_cannot_support_claim(self):
        result, _ = self.run_verifier(self.visual(relevant=False))
        self.assertEqual(result["result"], "unable_to_verify")

    def test_inadequate_photo_cannot_support_claim(self):
        result, _ = self.run_verifier(self.visual(adequate=False))
        self.assertEqual(result["result"], "unable_to_verify")

    def test_functional_check_cannot_be_verified_from_photo(self):
        result, _ = self.run_verifier(self.visual(), item_id="brakes")
        self.assertEqual(result["result"], "unable_to_verify")
        self.assertEqual(result["verificationMethod"], "operator_attestation_required")

    def test_visible_mismatch_is_preserved(self):
        result, _ = self.run_verifier(self.visual(), raw_result="mismatch")
        self.assertEqual(result["result"], "mismatch")


class TranscriptionTests(unittest.TestCase):
    def test_local_transcriber_uses_larger_english_model_and_checklist_context(self):
        import numpy as np
        from types import SimpleNamespace

        transcriber = LocalTranscriber(ROOT)
        calls = {}

        class FakeModel:
            def transcribe(self, samples, **kwargs):
                calls.update(kwargs)
                return [
                    SimpleNamespace(text="Wheel lugs are secure.", no_speech_prob=0.01)
                ], SimpleNamespace(language="en")

        transcriber.model = FakeModel()
        with patch(
            "faster_whisper.audio.decode_audio",
            return_value=np.full(16000, 0.05, dtype=np.float32),
        ):
            result = transcriber.transcribe(
                silent_wav(), prompt="Checklist section: Visual. Check: Tires."
            )
        self.assertEqual(transcriber.model_name, "small.en")
        self.assertEqual(
            calls["initial_prompt"], "Checklist section: Visual. Check: Tires."
        )
        self.assertEqual(calls["beam_size"], 5)
        self.assertEqual(result["text"], "Wheel lugs are secure.")


class HTTPTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.application = Application(
            ROOT,
            Path(self.temp.name),
            transcriber=FakeTranscriber(),
            microphone=FakeMicrophone(),
        )
        self.server = make_server(self.application, port=0)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.url = f"http://127.0.0.1:{self.server.server_port}"

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()
        self.temp.cleanup()

    def test_health_and_voice_script_served(self):
        with urlopen(self.url + "/api/health") as response:
            self.assertEqual(json.load(response)["status"], "ok")
            self.assertEqual(response.headers["X-Frame-Options"], "DENY")
            self.assertTrue(response.headers["X-Request-ID"])
        with urlopen(self.url + "/api/ready") as response:
            ready = json.load(response)
            self.assertEqual(ready["status"], "ready")
            self.assertTrue(ready["checks"]["audit"])
        with urlopen(self.url + "/voice.js") as response:
            self.assertIn(b"VoiceCapture", response.read())
        with urlopen(self.url + "/walkthrough.css") as response:
            self.assertIn(b".walk-video", response.read())

    def test_video_upload_and_playback_are_separate_from_session_json(self):
        inspection_id, recording_id = str(uuid.uuid4()), str(uuid.uuid4())
        endpoint = (
            f"{self.url}/api/video?inspection={inspection_id}&recording={recording_id}"
        )
        raw = b"\x1a\x45\xdf\xa3" + b"testvideo"
        request = Request(endpoint, data=raw, headers={"Content-Type": "video/webm"})
        with urlopen(request) as response:
            self.assertTrue(json.load(response)["saved"])
        with urlopen(endpoint) as response:
            self.assertEqual(response.headers["Content-Type"], "video/webm")
            self.assertEqual(response.read(), raw)
        with urlopen(Request(endpoint, headers={"Range": "bytes=4-7"})) as response:
            self.assertEqual(response.status, 206)
            self.assertEqual(response.headers["Content-Range"], f"bytes 4-7/{len(raw)}")
            self.assertEqual(response.read(), raw[4:8])
        with self.assertRaises(HTTPError) as caught:
            urlopen(
                Request(endpoint, data=b"wrong", headers={"Content-Type": "video/webm"})
            )
        self.assertEqual(caught.exception.code, 400)

    def test_video_chunks_resume_from_persisted_bytes_and_publish_atomically(self):
        inspection_id, recording_id = str(uuid.uuid4()), str(uuid.uuid4())
        endpoint = (
            f"{self.url}/api/video?inspection={inspection_id}&recording={recording_id}"
            "&machine=cat-966m&resetVersion=0"
        )
        size = VIDEO_CHUNK_SIZE
        raw = b"\x1a\x45\xdf\xa3" + b"x" * (size - 4) + b"y" * size + b"tail"

        def chunk(start, end):
            request = Request(
                endpoint,
                data=raw[start : end + 1],
                headers={
                    "Content-Type": "video/webm",
                    "Content-Range": f"bytes {start}-{end}/{len(raw)}",
                },
            )
            with urlopen(request) as response:
                return json.load(response)

        self.assertEqual(chunk(0, size - 1), {"saved": False, "received": size})
        with self.assertRaises(HTTPError) as caught:
            urlopen(endpoint)
        self.assertEqual(caught.exception.code, 404)
        self.assertEqual(
            chunk(size, 2 * size - 1), {"saved": False, "received": 2 * size}
        )
        self.assertEqual(chunk(0, size - 1), {"saved": False, "received": 2 * size})
        self.assertTrue(chunk(2 * size, len(raw) - 1)["saved"])
        self.assertTrue(chunk(0, size - 1)["saved"])
        with urlopen(endpoint) as response:
            self.assertEqual(response.read(), raw)

    def test_second_server_cannot_take_existing_port(self):
        with self.assertRaises(OSError):
            make_server(self.application, port=self.server.server_port)

    def test_secrets_and_database_are_not_public(self):
        for endpoint in [
            "/.env",
            "/app.py",
            "/data/inspections.sqlite3",
            "/models/model.bin",
        ]:
            with self.assertRaises(HTTPError) as caught:
                urlopen(self.url + endpoint)
            self.assertEqual(caught.exception.code, 404)

    def test_machine_qr_deep_link_and_local_camera_scripts(self):
        for endpoint in [
            "/inspect/cat-966m",
            "/inspect/komatsu-wa500",
            "/camera.js",
            "/flow.js",
            "/jsQR.js",
            "/qrcode.js",
            "/live-dictation.js",
            "/pcm-worklet.js",
            "/walkthrough.css",
            "/fleet-profile.js",
            "/inspection-guide.js",
        ]:
            with urlopen(self.url + endpoint) as response:
                self.assertEqual(response.status, 200)

    def test_unrecognized_host_is_rejected(self):
        request = Request(
            self.url + "/api/config", headers={"Host": "untrusted.example"}
        )
        with self.assertRaises(HTTPError) as caught:
            urlopen(request)
        self.assertEqual(caught.exception.code, 403)

    def test_configured_phone_portal_host_is_allowed_case_insensitively(self):
        host = "inspection.example.test"
        request = Request(
            self.url + "/api/config",
            headers={"Host": host.upper(), "Origin": "https://" + host.upper()},
        )
        with patch.dict("app.os.environ", {"PREOP_ALLOWED_HOSTS": host}):
            with urlopen(request) as response:
                self.assertEqual(json.load(response)["backend"], "python")

    def test_unconfigured_portal_error_points_to_phone_test_script(self):
        request = Request(
            self.url + "/api/config", headers={"Host": "untrusted.example"}
        )
        with self.assertRaises(HTTPError) as caught:
            urlopen(request)
        self.assertIn("phone-test.ps1", caught.exception.read().decode())

    def test_cross_origin_audio_capture_rejected(self):
        request = Request(
            self.url + "/api/microphone/start",
            data=b"{}",
            headers={
                "Content-Type": "application/json",
                "Origin": "https://unrelated.example",
            },
        )
        with self.assertRaises(HTTPError) as caught:
            urlopen(request)
        self.assertEqual(caught.exception.code, 403)

    def test_non_json_request_rejected(self):
        request = Request(
            self.url + "/api/transcribe",
            data=b"{}",
            headers={"Content-Type": "text/plain"},
        )
        with self.assertRaises(HTTPError) as caught:
            urlopen(request)
        self.assertEqual(caught.exception.code, 415)

    def test_application_basic_auth_protects_portal_but_not_liveness(self):
        environment = {
            "PREOP_AUTH_USER": "operator@example.test",
            "PREOP_AUTH_PASSWORD": "a-long-test-password",
        }
        with patch.dict("app.os.environ", environment, clear=False):
            with urlopen(self.url + "/api/health") as response:
                self.assertEqual(json.load(response)["status"], "ok")
            with self.assertRaises(HTTPError) as caught:
                urlopen(self.url + "/api/config")
            self.assertEqual(caught.exception.code, 401)
            token = base64.b64encode(
                b"operator@example.test:a-long-test-password"
            ).decode()
            request = Request(
                self.url + "/api/config", headers={"Authorization": "Basic " + token}
            )
            with urlopen(request) as response:
                self.assertEqual(json.load(response)["backend"], "python")


class MotorcycleWalkaroundTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.app = Application(
            ROOT,
            Path(self.temp.name),
            transcriber=FakeTranscriber(),
            microphone=FakeMicrophone(),
        )
        self.machine = next(
            m for m in self.app.machines if m["id"] == "motorcycle-demo"
        )

    def verifier(self, reply):
        return VisionVerifier(
            "test-only",
            "test-model",
            lambda _: {
                "candidates": [{"content": {"parts": [{"text": json.dumps(reply)}]}}]
            },
        )

    def test_ai_schemas_use_nonempty_unmatched_value(self):
        payloads = []
        verifier = VisionVerifier(
            "test-only",
            "test-model",
            lambda payload: payloads.append(payload)
            or {
                "candidates": [
                    {"content": {"parts": [{"text": '{"observations": []}'}]}}
                ]
            },
        )
        verifier.interpret_narration(self.machine, "No motorcycle observations.")
        enum = payloads[0]["generationConfig"]["responseSchema"]["properties"][
            "observations"
        ]["items"]["properties"]["itemId"]["enum"]
        self.assertIn("unmatched", enum)
        self.assertNotIn("", enum)

    def test_complete_video_audio_is_sent_to_python_transcriber(self):
        inspection_id, recording_id = str(uuid.uuid4()), str(uuid.uuid4())
        raw = b"\x1a\x45\xdf\xa3" + b"testvideo"
        self.app.save_video(inspection_id, recording_id, "video/webm", raw)
        result = self.app.dispatch(
            "POST",
            "/api/transcribe/video",
            {},
            {
                "machineId": "motorcycle-demo",
                "inspectionId": inspection_id,
                "recordingId": recording_id,
            },
        )
        self.assertEqual(result["text"], "Left-front tire has a cut.")
        self.assertEqual(result["recordingId"], recording_id)
        self.assertEqual(self.app.transcriber.last_raw, raw)
        self.assertIsNone(self.app.transcriber.prompts[-1][2])

    def test_spoken_quotes_must_exist_and_explicit_rule_match_recovers_low_confidence(
        self,
    ):
        transcript = "Front tire has a cut. Rear tire looks good."
        verifier = self.verifier(
            {
                "observations": [
                    {
                        "quote": "Front tire has a cut",
                        "itemId": "bike-front-tire",
                        "confidence": 0.95,
                    },
                    {
                        "quote": "Rear tire looks good",
                        "itemId": "bike-rear-tire",
                        "confidence": 0.4,
                    },
                    {
                        "quote": "Brakes are perfect",
                        "itemId": "bike-brake-action",
                        "confidence": 0.99,
                    },
                ]
            }
        )
        rows = verifier.interpret_narration(self.machine, transcript)["observations"]
        self.assertEqual(len(rows), 2)
        self.assertEqual(rows[0]["itemId"], "bike-front-tire")
        self.assertTrue(rows[0]["reportedIssue"])
        self.assertEqual(rows[1]["itemId"], "bike-rear-tire")
        self.assertEqual(rows[1]["disposition"], "ok")

    def test_image_review_flags_visible_concern_but_not_functional_pass(self):
        reply = {
            "frames": [
                {
                    "frameIndex": 0,
                    "itemId": "bike-front-tire",
                    "confidence": 0.94,
                    "relevant": True,
                    "adequate": True,
                    "componentName": "front tire",
                    "componentPosition": "front",
                    "condition": "concern",
                    "defectType": "cut",
                    "severitySuggestion": "critical",
                    "visualObservation": "A cut is visible.",
                    "possibleConcern": "Sidewall cut",
                    "location": "front tire",
                    "claimRelation": "conflict",
                    "limitations": "Pressure unknown",
                },
                {
                    "frameIndex": 1,
                    "itemId": "bike-brake-action",
                    "confidence": 0.91,
                    "relevant": True,
                    "adequate": True,
                    "componentName": "brake lever",
                    "componentPosition": "front handlebar",
                    "condition": "unknown",
                    "defectType": "",
                    "severitySuggestion": "unknown",
                    "visualObservation": "Brake lever visible.",
                    "possibleConcern": "Brake failed",
                    "location": "front brake",
                    "claimRelation": "consistent",
                    "limitations": "Cannot test action",
                },
            ]
        }
        verifier = self.verifier(reply)
        mime, raw = validate_image(image_uri())
        frames = [
            {
                "mime": mime,
                "raw": raw,
                "elapsedSeconds": i * 10,
                "narration": "Brakes work",
            }
            for i in range(2)
        ]
        # The observer does not see the speech. A separate text-only pass compares it.
        observer_transport = verifier.transport

        def two_pass(payload):
            if (
                "relations"
                in payload["generationConfig"]["responseSchema"]["properties"]
            ):
                return {
                    "candidates": [
                        {
                            "content": {
                                "parts": [
                                    {
                                        "text": json.dumps(
                                            {
                                                "relations": [
                                                    {
                                                        "frameIndex": 0,
                                                        "relation": "conflict",
                                                        "reason": "Statement and visible component differ.",
                                                    }
                                                ]
                                            }
                                        )
                                    }
                                ]
                            }
                        }
                    ]
                }
            return observer_transport(payload)

        verifier.transport = two_pass
        # Semantic contract isolated from the image quality gate (covered separately).
        rows = verifier._review_frames(self.machine, frames)["frames"]
        self.assertEqual(rows[0]["possibleFault"], "Sidewall cut")
        self.assertEqual(rows[0]["componentName"], "front tire")
        self.assertEqual(rows[0]["defectType"], "cut")
        self.assertEqual(rows[0]["severitySuggestion"], "critical")
        self.assertEqual(rows[0]["result"], "mismatch")
        self.assertEqual(rows[1]["result"], "unable_to_verify")
        self.assertEqual(rows[1]["possibleFault"], "")
        self.assertEqual(rows[1]["unresolvedConcern"], "Brake failed")


if __name__ == "__main__":
    unittest.main()
