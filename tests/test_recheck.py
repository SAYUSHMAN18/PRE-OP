import copy
import json
from pathlib import Path
import tempfile
import unittest
import uuid
import base64
from app import Application, AppError, LocalTranscriber
from inspection import report, route
from unittest.mock import patch
from types import SimpleNamespace
import numpy as np
from test_app import silent_wav, image_uri

ROOT = Path(__file__).resolve().parents[1]
DATA = json.loads((ROOT / "checklists.json").read_text())
MACHINE = DATA["machines"][0]


class RecheckTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.app = Application(ROOT, self.temp.name)
        self.session = {
            "id": str(uuid.uuid4()),
            "machineId": MACHINE["id"],
            "checklistVersion": DATA["version"],
            "activeIndex": 0,
            "entries": {},
        }

    def score(self):
        return report(MACHINE, self.session, DATA["scorePolicy"])

    def audio(self, **values):
        return {
            "audio": "data:audio/wav;base64," + base64.b64encode(silent_wav()).decode(),
            **values,
        }

    def test_stale_text_and_context_remain_pending(self):
        note = {
            "text": "Engine oil low.",
            "mappedText": "Engine oil normal.",
            "observations": [{"text": "Engine oil normal.", "applied": True}],
        }
        self.session["walkthrough"] = note
        self.assertEqual(self.score()["pendingStatements"], 1)
        note["mappedText"] = note["text"]
        note.update(section="Post-Op", mappedSection="Visual")
        self.assertEqual(self.score()["pendingStatements"], 1)

    def test_unapplied_audio_and_history_remain_pending(self):
        self.session["walkthrough"] = {
            "audioClips": [self.audio(transcribed=True, transcriptApplied=False)],
            "history": [{"text": "Pending note"}],
        }
        self.assertEqual(self.score()["pendingStatements"], 2)

    def test_per_item_audio_requires_review_before_confirmation(self):
        e = {
            "claim": "Engine oil normal",
            "confirmed": True,
            "audioClips": [self.audio(transcribed=False)],
        }
        self.session["entries"]["engine-oil"] = e
        with self.assertRaises(AppError):
            self.app.validate_session(self.session)
        self.assertEqual(self.score()["pendingStatements"], 1)
        e["audioClips"][0]["reviewed"] = True
        self.app.validate_session(self.session)

    def test_boolean_strings_and_malformed_results_are_rejected(self):
        for entry in (
            {"confirmed": "false"},
            {"reportedIssue": "false"},
            {"result": "supports"},
            {"result": {"result": "invented"}},
            {"result": {"result": "supports", "possibleFault": []}},
        ):
            with self.subTest(entry=entry):
                self.session["entries"] = {"engine-oil": {"claim": "Normal", **entry}}
                with self.assertRaises(AppError):
                    self.app.validate_session(self.session)

    def test_manual_ai_review_choice_must_be_a_boolean(self):
        self.session["entries"]["damage"] = {
            "claim": "Side panel reviewed.",
            "aiReviewSkipped": "false",
        }
        with self.assertRaises(AppError):
            self.app.validate_session(self.session)

    def test_invalid_histories_and_observation_flags_are_rejected(self):
        for note in (
            {"history": "bad"},
            {"history": [{}] * 101},
            {"history": [{"text": 3}]},
            {"observations": [{"text": "x", "applied": "false"}]},
        ):
            self.session["walkthrough"] = note
            with self.assertRaises(AppError):
                self.app.validate_session(self.session)

    def test_unassigned_camera_frame_can_be_saved(self):
        self.session["walkthrough"] = {
            "videoSnapshots": [
                {
                    "image": image_uri(),
                    "capturedAt": "2026-10-08T12:00:00Z",
                    "elapsedSeconds": 0,
                    "selectedItemId": "",
                    "suggestedItemId": None,
                }
            ]
        }
        self.app.validate_session(self.session)

    def test_complete_fields_with_dirty_note_still_incomplete(self):
        self.session["entries"] = {
            i["id"]: {"claim": "Checked", "confirmed": True}
            for i in MACHINE["items"]
            if i["required"]
        }
        self.session["walkthrough"] = {
            "text": "New fault",
            "mappedText": "Old note",
            "observations": [{"text": "Old note", "applied": True}],
        }
        self.assertFalse(self.score()["complete"])

    def test_live_dictation_supports_the_full_two_minute_capture_window(self):
        transcriber = LocalTranscriber(ROOT)

        class Model:
            def transcribe(self, samples, **kwargs):
                return [
                    SimpleNamespace(text="Engine oil normal.", no_speech_prob=0)
                ], SimpleNamespace(language="en")

        transcriber.model = Model()
        for seconds in (66, 119):
            with patch(
                "faster_whisper.audio.decode_audio",
                return_value=np.full(16000 * seconds, 0.05, dtype=np.float32),
            ):
                self.assertEqual(
                    transcriber.transcribe(b"test", partial=True)["text"],
                    "Engine oil normal.",
                )

    def test_level_only_statement_does_not_invent_quantity_or_unit(self):
        observation = route(MACHINE, "Engine oil normal.")["observations"][0]
        self.assertEqual(observation["fluid"], {"level": "normal"})
