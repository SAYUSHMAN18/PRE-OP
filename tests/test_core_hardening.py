import copy
import hashlib
import json
from pathlib import Path
import tempfile
import threading
import unittest
import uuid
from concurrent.futures import ThreadPoolExecutor

from app import Application, AppError, SessionStore, VisionVerifier, validate_image
from inference_runtime import CapacityError, InferenceRuntime
from inspection import assess, entry_assessment, report
from test_app import FakeTranscriber, FakeMicrophone, image_uri, silent_wav

ROOT = Path(__file__).resolve().parents[1]


class AccuracyBoundaryTests(unittest.TestCase):
    def test_minor_word_cannot_downgrade_an_explicit_heavy_leak(self):
        self.assertEqual(
            assess("Minor scratch but heavy leak from the hose")["severity"], "major"
        )

    def test_protected_negation_and_light_modes_are_not_faults(self):
        for text in (
            "Tire is not cracked",
            "No cuts or punctures",
            "No signs of wear",
            "No corrosion or rust",
            "No tread separation or exposed cords",
            "No sidewall bulges",
            "Headlight high and low beam work normally",
        ):
            with self.subTest(text=text):
                self.assertFalse(assess(text)["reportedIssue"])

    def test_safety_failures_cannot_be_uncertainty_or_downgraded_by_minor(self):
        for text in (
            "Cannot steer",
            "Could not stop",
            "Unable to brake",
            "Minor scratch but brake failure",
            "Fire risk near the fuel line",
            "Front tire has tread separation",
            "A sidewall bulge on the rear tire",
            "Exposed tire cords",
        ):
            with self.subTest(text=text):
                result = assess(text)
                self.assertEqual(result["disposition"], "sr")
                self.assertEqual(result["severity"], "critical")

    def test_worst_visual_severity_wins_regardless_of_photo_order(self):
        item = {"type": "visual"}
        rows = [
            {"result": "mismatch", "possibleFault": "Leak", "severitySuggestion": level}
            for level in ("minor", "critical", "moderate")
        ]
        for results in (rows, rows[::-1]):
            decision = entry_assessment(
                item,
                {
                    "claim": "Oil leaking",
                    "severity": "minor",
                    "reportedIssue": True,
                    "photoResults": results,
                },
            )
            self.assertEqual(decision["severity"], "critical")

    def test_bad_image_is_not_fault_evidence_and_conflict_flags_are_recomputed(self):
        item = {"type": "visual"}
        entry = {
            "claim": "Tire looks good",
            "evidenceConflict": False,
            "result": {"result": "mismatch", "possibleFault": "Cut", "adequate": True},
        }
        self.assertTrue(entry_assessment(item, entry)["conflict"])
        entry["result"]["adequate"] = False
        self.assertEqual(entry_assessment(item, entry)["disposition"], "draft")
        self.assertFalse(entry_assessment(item, entry)["reportedIssue"])

    def test_a_derived_visual_fault_does_not_masquerade_as_operator_speech(self):
        entry = {
            "claim": "Front tire looks good",
            "reportedIssue": True,
            "outcome": "fault",
            "speechReportedIssue": False,
            "result": {"result": "mismatch", "possibleFault": "Cut"},
        }
        self.assertTrue(entry_assessment({"type": "visual"}, entry)["conflict"])


class RuntimeTests(unittest.TestCase):
    def test_head_on_photo_side_is_normalized_before_claim_comparison(self):
        verifier = VisionVerifier("test-key", "test-model")
        verifier.generate = lambda parts, properties: {
            "frames": [
                {
                    "frameIndex": 0,
                    "itemId": "lights",
                    "confidence": 0.96,
                    "relevant": True,
                    "adequate": True,
                    "componentName": "headlight",
                    "componentPosition": "front-left",
                    "cameraView": "front",
                    "imageSide": "left",
                    "condition": "concern",
                    "defectType": "missing part",
                    "severitySuggestion": "major",
                    "visualObservation": "The headlight is missing.",
                    "possibleConcern": "Missing headlight.",
                    "location": "front-left",
                    "claimRelation": "unclear",
                    "limitations": "",
                }
            ]
        }
        machine = {
            "id": "car",
            "name": "Car",
            "sourceDocument": "test checklist",
            "items": [
                {
                    "id": "lights",
                    "title": "Lights",
                    "section": "Exterior",
                    "sourceLabel": "Lights",
                    "type": "visual",
                    "components": ["headlight"],
                    "critical": True,
                    "criteria": "Visible damage",
                }
            ],
        }
        row = verifier._review_frames(
            machine, [{"mime": "image/jpeg", "raw": b"fixture", "elapsedSeconds": 0}]
        )["frames"][0]
        self.assertEqual(row["componentPosition"], "front-right")
        self.assertEqual(row["location"], "front-right")

    def test_frame_comparison_uses_only_narration_about_the_matched_component(self):
        from app import load_checklists

        _, machines = load_checklists(ROOT)
        machine = next(machine for machine in machines if machine["id"] == "car-demo")
        verifier = VisionVerifier("test-key", "test-model")
        requests = []

        def generate(parts, _schema):
            requests.append(parts[0]["text"])
            return {
                "relations": [
                    {
                        "frameIndex": 0,
                        "relation": "consistent",
                        "reason": "Same component",
                    }
                ]
            }

        verifier.generate = generate
        row = {
            "frameIndex": 0,
            "checklistItemId": "car-front-tires",
            "adequate": True,
            "componentPosition": "front",
            "condition": "concern",
            "possibleFault": "Tread separation",
            "visualObservation": "Tread separation",
            "limitations": "",
        }
        mixed = "The front tire has tread separation, the right headlight is missing, the horn works normally."
        verifier.validate_frame_claims(machine, [{"narration": mixed}], [row])
        self.assertIn('"statement": "The front tire has tread separation"', requests[0])
        self.assertNotIn("horn works", requests[0])
        self.assertNotIn("headlight is missing", requests[0])
        self.assertEqual(row["checklistMatch"], "consistent")

    def test_reported_fault_remains_flagged_when_photo_disagrees_on_location(self):
        item = {"type": "visual", "critical": True}
        entry = {
            "claim": "Right headlight is missing",
            "photoResults": [
                {
                    "condition": "concern",
                    "possibleFault": "Left headlight missing",
                    "checklistMatch": "conflict",
                }
            ],
        }
        self.assertTrue(entry_assessment(item, entry)["conflict"])
        self.assertTrue(entry_assessment(item, entry)["reportedIssue"])
        self.assertTrue(
            entry_assessment(item, {**entry, "visualConflictResolution": "ok"})[
                "conflict"
            ]
        )
        self.assertFalse(
            entry_assessment(item, {**entry, "visualConflictResolution": "sr"})[
                "conflict"
            ]
        )

    def test_frame_observer_is_independent_and_comparison_failure_retains_findings(
        self,
    ):
        payloads = []

        def transport(payload):
            payloads.append(payload)
            if (
                "relations"
                in payload["generationConfig"]["responseSchema"]["properties"]
            ):
                raise AppError("Provider timed out during comparison", 502)
            result = {
                "frames": [
                    {
                        "frameIndex": 0,
                        "itemId": "car-front-tires",
                        "confidence": 0.96,
                        "relevant": True,
                        "adequate": True,
                        "componentName": "front tire",
                        "componentPosition": "front",
                        "condition": "concern",
                        "defectType": "cut",
                        "severitySuggestion": "major",
                        "visualObservation": "A sidewall cut is visible",
                        "possibleConcern": "Sidewall cut",
                        "location": "front tire",
                        "claimRelation": "unclear",
                        "limitations": "Hidden structure unknown",
                    }
                ]
            }
            return {
                "candidates": [{"content": {"parts": [{"text": json.dumps(result)}]}}]
            }

        with tempfile.TemporaryDirectory() as directory:
            app = Application(ROOT, directory, transcriber=FakeTranscriber())
            machine = next(m for m in app.machines if m["id"] == "car-demo")
            verifier = VisionVerifier("test-key", "test-model", transport)
            frame = {
                "mime": "image/png",
                "raw": b"fixture-image",
                "elapsedSeconds": 1,
                "narration": "Front tire good operator-all-good-secret-phrase",
            }
            row = verifier._review_frames(machine, [frame])["frames"][0]
        self.assertEqual(len(payloads), 2)
        self.assertNotIn("operator-all-good-secret-phrase", json.dumps(payloads[0]))
        self.assertIn("operator-all-good-secret-phrase", json.dumps(payloads[1]))
        self.assertNotIn("inlineData", json.dumps(payloads[1]))
        self.assertEqual(row["possibleFault"], "Sidewall cut")
        self.assertEqual(row["result"], "unable_to_verify")
        self.assertIn("timed out", row["validationWarning"])

    def test_concurrent_identical_requests_make_one_provider_call(self):
        runtime = InferenceRuntime()
        started, release = threading.Event(), threading.Event()
        calls = []

        def operation():
            calls.append(1)
            started.set()
            self.assertTrue(release.wait(3))
            return {"finding": "normal"}

        with ThreadPoolExecutor(max_workers=8) as pool:
            first = pool.submit(runtime.execute, "model", {"image": "same"}, operation)
            self.assertTrue(started.wait(2))
            others = [
                pool.submit(runtime.execute, "model", {"image": "same"}, operation)
                for _ in range(7)
            ]
            release.set()
            values = [first.result(), *(f.result() for f in others)]
        self.assertEqual(len(calls), 1)
        self.assertTrue(all(v == {"finding": "normal"} for v in values))
        values[0]["finding"] = "tampered"
        self.assertEqual(
            runtime.execute("model", {"image": "same"}, operation)["finding"], "normal"
        )

    def test_capacity_is_bounded_and_released_after_failure(self):
        runtime = InferenceRuntime(capacity=1)
        with runtime.slot():
            with self.assertRaises(CapacityError):
                with runtime.slot():
                    pass
        with self.assertRaises(ValueError):
            with runtime.slot():
                raise ValueError("failure")
        with runtime.slot():
            self.assertEqual(runtime.snapshot()["active"], 1)
        self.assertEqual(runtime.snapshot()["active"], 0)

    def test_cache_invalidates_on_model_payload_or_expiry(self):
        clock = [1.0]
        runtime = InferenceRuntime(ttl=10, cache_entries=2, clock=lambda: clock[0])
        calls = []

        def operation():
            calls.append(1)
            return {"ok": True}

        runtime.execute("m1", {"statement": "good"}, operation)
        runtime.execute("m1", {"statement": "good"}, operation)
        runtime.execute("m2", {"statement": "good"}, operation)
        runtime.execute("m2", {"statement": "fault"}, operation)
        clock[0] = 20
        runtime.execute("m2", {"statement": "fault"}, operation)
        self.assertEqual(len(calls), 4)
        self.assertLessEqual(runtime.snapshot()["cacheEntries"], 2)

    def test_circuit_breaker_recovers_after_cooldown_without_caching_failure(self):
        clock = [0.0]
        runtime = InferenceRuntime(
            failure_threshold=2, cooldown=10, clock=lambda: clock[0]
        )

        def fail():
            raise ValueError("provider unavailable")

        for _ in range(2):
            with self.assertRaises(ValueError):
                runtime.execute("m", {"same": True}, fail)
        with self.assertRaises(CapacityError):
            runtime.execute("m", {"other": True}, fail)
        clock[0] = 11
        self.assertEqual(
            runtime.execute("m", {"same": True}, lambda: {"ok": True}), {"ok": True}
        )
        self.assertEqual(runtime.snapshot()["circuit"], "closed")
        self.assertEqual(runtime.snapshot()["pending"], 0)


class RecordIntegrityTests(unittest.TestCase):
    def test_critical_language_cannot_be_confirmed_as_ok(self):
        self.record["entries"] = {
            "car-brakes": {
                "claim": "Brakes do not work",
                "confirmed": True,
                "reportedIssue": False,
                "outcome": "observed",
            }
        }
        with self.assertRaises(AppError):
            self.save()

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.app = Application(
            ROOT,
            self.temp.name,
            transcriber=FakeTranscriber(),
            microphone=FakeMicrophone(),
        )
        self.record = {
            "id": str(uuid.uuid4()),
            "machineId": "car-demo",
            "activeIndex": 0,
            "checklistVersion": self.app.definition["version"],
            "entries": {},
            "serverRevision": 0,
        }

    def save(self, record=None, actor="operator@example.test"):
        return self.app.dispatch(
            "POST", "/api/session", {}, record or self.record, actor=actor
        )

    def test_stale_changed_record_is_rejected_and_identical_retry_is_idempotent(self):
        first = self.save()
        self.assertEqual(first["serverRevision"], 1)
        self.assertEqual(self.save()["serverRevision"], 1)
        stale = copy.deepcopy(self.record)
        stale["entries"] = {"car-engine-oil": {"claim": "Oil is low"}}
        with self.assertRaises(AppError) as conflict:
            self.save(stale)
        self.assertEqual(conflict.exception.status, 409)
        self.assertEqual(conflict.exception.details["code"], "revision_conflict")
        stale["serverRevision"] = 1
        self.assertEqual(self.save(stale)["serverRevision"], 2)
        self.assertTrue(self.app.store.verify_audit()["valid"])
        self.assertEqual(self.app.store.verify_audit()["events"], 2)

    def test_legacy_client_cannot_overwrite_revision_managed_record(self):
        self.save()
        del self.record["serverRevision"]
        self.record["activeIndex"] = 1
        with self.assertRaises(AppError):
            self.save()

    def test_record_id_cannot_move_to_another_machine(self):
        self.save()
        self.record.update(machineId="motorcycle-demo", serverRevision=1)
        with self.assertRaises(AppError):
            self.save()

    def test_conflict_cannot_be_confirmed_by_changing_browser_flags(self):
        self.record["entries"]["car-front-tires"] = {
            "claim": "Front tires look good",
            "confirmed": True,
            "outcome": "observed",
            "evidenceConflict": False,
            "evidenceDisposition": "ok",
            "photos": [{"image": image_uri()}],
            "result": {
                "result": "mismatch",
                "possibleFault": "Sidewall cut",
                "severitySuggestion": "major",
            },
        }
        with self.assertRaises(AppError):
            self.save()
        self.record["entries"]["car-front-tires"]["visualConflictResolution"] = "ok"
        self.save()
        saved = self.app.store.latest("car-demo")
        self.assertEqual(
            saved["entries"]["car-front-tires"]["confirmedBy"], "operator@example.test"
        )
        self.assertEqual(
            saved["serverProvenance"]["decisionPolicy"], "evidence-decision-v3"
        )

    def test_review_hash_and_checklist_binding_are_validated(self):
        photo = image_uri()
        _, raw = validate_image(photo)
        entry = {
            "claim": "Front tire good",
            "photos": [{"image": photo}],
            "photoResults": [{"result": "supports", "imageSha256": "0" * 64}],
        }
        self.record["entries"]["car-front-tires"] = entry
        with self.assertRaises(AppError):
            self.save()
        entry["photoResults"][0]["imageSha256"] = hashlib.sha256(raw).hexdigest()
        entry["photoResults"][0]["checklistItemId"] = "car-rear-tires"
        with self.assertRaises(AppError):
            self.save()
        entry["photoResults"][0]["checklistItemId"] = "car-front-tires"
        self.save()

    def test_malformed_photo_results_and_unknown_speech_cannot_certify(self):
        for results in (
            {"bad": True},
            [{"result": "supports", "adequate": "true"}],
            [{"result": "supports", "possibleFault": []}],
        ):
            self.record["entries"] = {
                "car-front-tires": {
                    "claim": "Good",
                    "photos": [{"image": image_uri()}],
                    "photoResults": results,
                }
            }
            with self.assertRaises(AppError):
                self.save()
        self.record["entries"] = {
            "car-brakes": {"claim": "Brakes not tested", "confirmed": True}
        }
        with self.assertRaises(AppError):
            self.save()

    def test_video_digest_is_bound_to_actual_file(self):
        video_id = str(uuid.uuid4())
        raw = b"\x1a\x45\xdf\xa3retained-video"
        self.app.save_video(self.record["id"], video_id, "video/webm", raw)
        self.record["walkthrough"] = {
            "videos": [
                {
                    "id": video_id,
                    "mimeType": "video/webm",
                    "capturedAt": "2026-10-13T00:00:00Z",
                    "durationSeconds": 1,
                    "bytes": len(raw),
                    "uploaded": True,
                    "sha256": "0" * 64,
                }
            ]
        }
        with self.assertRaises(AppError):
            self.save()
        self.record["walkthrough"]["videos"][0]["sha256"] = hashlib.sha256(
            raw
        ).hexdigest()
        self.save()

    def test_inference_saturation_does_not_block_config_or_metrics(self):
        with self.app.speech_runtime.slot():
            import base64

            with self.assertRaises(AppError) as busy:
                self.app.dispatch(
                    "POST",
                    "/api/transcribe",
                    {},
                    {
                        "machineId": "car-demo",
                        "itemId": "car-brakes",
                        "audio": "data:audio/wav;base64,"
                        + base64.b64encode(silent_wav()).decode(),
                    },
                )
            self.assertEqual(busy.exception.status, 503)
            self.assertTrue(
                self.app.dispatch("GET", "/api/config", {}, None)["machines"]
            )
            metrics = self.app.dispatch("GET", "/api/metrics", {}, None)
            self.assertEqual(metrics["speech"]["capacityRejected"], 1)
            self.assertNotIn("audio", json.dumps(metrics))
