import io
import json
import unittest
from pathlib import Path
from types import SimpleNamespace as NS
from unittest.mock import patch

import numpy as np
from PIL import Image

from app import AppError, LocalTranscriber, VisionVerifier
from evidence_quality import (
    audio_metrics,
    image_quality,
    segment_rejection,
    unquoted_text,
)
from test_app import silent_wav

ROOT = Path(__file__).resolve().parents[1]


def picture(value):
    output = io.BytesIO()
    Image.fromarray(value.astype("uint8")).save(output, format="PNG")
    return output.getvalue()


class QualityTests(unittest.TestCase):
    def test_audio_metrics_measure_quiet_and_clipped_frames(self):
        samples = np.concatenate([np.zeros(16000), np.ones(16000)])
        result = audio_metrics(samples)
        self.assertEqual(result["clippingRatio"], 0.5)
        self.assertEqual(result["quietFrameRatio"], 0.5)
        self.assertEqual(result["durationSeconds"], 2)
        json.dumps(result)

    def test_silence_rejected_before_model_load_with_retained_diagnostics(self):
        transcriber = LocalTranscriber(ROOT)
        with patch("faster_whisper.WhisperModel") as model:
            with self.assertRaises(AppError) as caught:
                transcriber.transcribe(silent_wav())
        model.assert_not_called()
        self.assertEqual(caught.exception.status, 422)
        self.assertEqual(caught.exception.details["audioQuality"]["quietFrameRatio"], 1)
        self.assertEqual(len(caught.exception.details["audioSha256"]), 64)

    def test_anti_hallucination_policy_and_numpy_word_confidence_serialize(self):
        transcriber = LocalTranscriber(ROOT)
        words = [
            NS(
                word="No",
                start=np.float32(0),
                end=np.float32(0.2),
                probability=np.float32(0.99),
            ),
            NS(word="leak", start=0.2, end=0.5, probability=np.float32(0.4)),
        ]
        segment = NS(text="No leak", words=words, no_speech_prob=0.01)
        calls = {}

        def decode(samples, **kwargs):
            calls.update(kwargs)
            return [segment], NS(
                language="en",
                language_probability=np.float32(0.99),
                duration_after_vad=np.float32(1),
            )

        transcriber.model = NS(transcribe=decode)
        with patch(
            "faster_whisper.audio.decode_audio", return_value=np.ones(16000) * 0.05
        ):
            result = transcriber.transcribe(silent_wav())
        self.assertTrue(calls["vad_filter"])
        self.assertFalse(calls["condition_on_previous_text"])
        self.assertTrue(calls["word_timestamps"])
        self.assertIsNone(calls["initial_prompt"])
        self.assertTrue(result["requiresReview"])
        self.assertTrue(all(w["needsReview"] for w in result["words"]))
        json.dumps(result)

    def test_phantoms_low_confidence_and_repetition_are_not_accepted(self):
        for segment in [
            NS(text="Thanks for watching."),
            NS(text="wheel is fine " * 4),
            NS(text="brakes fine", avg_logprob=-1.5),
            NS(text="good", words=[NS(probability=0.1)]),
        ]:
            self.assertIsNotNone(segment_rejection(segment))
        self.assertIsNone(
            segment_rejection(NS(text="The front tire has no visible cuts."))
        )

    def test_unmatched_speech_survives_partial_or_empty_extraction(self):
        text = "Front tire has a cut. This is a laptop."
        self.assertEqual(
            unquoted_text(text, ["Front tire has a cut"]), ["This is a laptop"]
        )
        self.assertEqual(unquoted_text(text, []), [text[:-1]])
        self.assertEqual(unquoted_text("No leak. No leak.", ["No leak"]), [])

    def test_dark_glare_and_featureless_images_fail_quality_gate(self):
        for value in [0, 255, 128]:
            self.assertFalse(
                image_quality(picture(np.full((240, 320), value)))["usable"]
            )
        texture = np.indices((240, 320)).sum(axis=0) % 2 * 150 + 50
        self.assertTrue(image_quality(picture(texture))["usable"])

    def test_quality_gate_skips_bad_frame_and_restores_original_index(self):
        dark = picture(np.zeros((240, 320)))
        detail = picture(np.indices((240, 320)).sum(axis=0) % 2 * 150 + 50)
        verifier = VisionVerifier("test-key", "test-model")
        frames = [
            {"raw": raw, "mime": "image/png", "elapsedSeconds": i * 10}
            for i, raw in enumerate([dark, detail])
        ]
        with patch.object(
            verifier,
            "_review_frames",
            return_value={
                "frames": [
                    {"frameIndex": 0, "checklistItemId": "tire", "adequate": True}
                ]
            },
        ) as model:
            result = verifier.review_frames({}, frames)["frames"]
        self.assertEqual(len(model.call_args.args[1]), 1)
        self.assertIsNone(result[0]["checklistItemId"])
        self.assertEqual(result[0]["result"], "unable_to_verify")
        self.assertEqual(result[1]["frameIndex"], 1)
        self.assertEqual(result[1]["checklistItemId"], "tire")
        with patch.object(verifier, "_review_frames") as model:
            verifier.review_frames({}, frames[:1])
        model.assert_not_called()


if __name__ == "__main__":
    unittest.main()
