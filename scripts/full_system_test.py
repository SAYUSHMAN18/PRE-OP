"""Isolated real-model acceptance test for audio, video, vision, persistence and report."""

from __future__ import annotations

import argparse
import base64
from datetime import datetime, timezone
from fractions import Fraction
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
from urllib.parse import urlencode
from urllib.error import HTTPError
from urllib.request import Request, urlopen
import uuid
import wave

import av
import numpy as np
from PIL import Image, ImageDraw, ImageFont

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import Application, load_env, make_server, runtime_root, utc_now  # noqa: E402
from evidence_quality import image_quality  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
SCENARIOS = {
    "motorcycle-demo": {
        "narration": "The motorcycle front tire has a deep sidewall cut and is unsafe. The rear tire looks normal. The headlight lens is cracked. The horn operates correctly.",
        "first_item": "bike-front-tire",
        "fault_item": "bike-front-tire",
        "fault_claim": "Front tire has a deep sidewall cut and is unsafe.",
        "frame_narrations": [
            "The motorcycle front tire has a deep sidewall cut and is unsafe.",
            "The headlight lens is cracked.",
        ],
    },
    "car-demo": {
        "narration": "The car left front tire has a deep sidewall cut and is unsafe. The rear tires look normal. The left headlight lens is cracked. The horn operates correctly.",
        "first_item": "car-front-tires",
        "fault_item": "car-front-tires",
        "fault_claim": "Left front tire has a deep sidewall cut and is unsafe.",
        "frame_narrations": [
            "The car left front tire has a deep sidewall cut and is unsafe.",
            "The left headlight lens is cracked.",
        ],
    },
}


def synthesize_speech(path, narration):
    environment = dict(os.environ, PREOP_TTS_TEXT=narration, PREOP_TTS_PATH=str(path))
    script = r"""
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$voice = [System.Speech.Synthesis.SpeechSynthesizer]::new()
try {
  $voice.Rate = -1
  $voice.SetOutputToWaveFile($env:PREOP_TTS_PATH)
  $voice.Speak($env:PREOP_TTS_TEXT)
} finally { $voice.Dispose() }
"""
    subprocess.run(
        ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script],
        env=environment,
        check=True,
        capture_output=True,
        timeout=45,
    )


def synthetic_frame(kind, seed):
    rng = np.random.default_rng(seed)
    height, width = 720, 1280
    x = np.linspace(0, 1, width)[None, :, None]
    y = np.linspace(0, 1, height)[:, None, None]
    base = np.empty((height, width, 3), dtype=np.float32)
    base[:, :, 0] = 80 + 55 * x[:, :, 0] + 25 * y[:, :, 0]
    base[:, :, 1] = 95 + 45 * x[:, :, 0] + 30 * y[:, :, 0]
    base[:, :, 2] = 105 + 35 * x[:, :, 0] + 20 * y[:, :, 0]
    base += rng.normal(0, 7, base.shape)
    image = Image.fromarray(np.uint8(np.clip(base, 0, 255)), "RGB")
    draw = ImageDraw.Draw(image)
    font = ImageFont.load_default(size=28)
    small = ImageFont.load_default(size=20)
    draw.rounded_rectangle(
        (90, 80, 1190, 640),
        radius=35,
        fill=(47, 52, 56),
        outline=(220, 225, 230),
        width=7,
    )
    if kind == "tire":
        draw.ellipse(
            (275, 140, 855, 690), fill=(26, 27, 29), outline=(180, 185, 190), width=12
        )
        draw.ellipse(
            (390, 250, 740, 600), fill=(96, 105, 112), outline=(205, 210, 215), width=10
        )
        draw.ellipse(
            (480, 340, 650, 510), fill=(48, 54, 58), outline=(200, 205, 210), width=7
        )
        points = [(745, 250), (700, 310), (760, 365), (710, 425), (765, 485)]
        draw.line(points, fill=(244, 45, 45), width=20, joint="curve")
        draw.rectangle(
            (820, 180, 1135, 370), fill=(238, 238, 225), outline=(20, 20, 20), width=4
        )
        draw.text((850, 215), "FRONT TIRE", font=font, fill=(15, 15, 15))
        draw.text((850, 275), "SIDEWALL CUT", font=font, fill=(190, 10, 10))
        draw.text((850, 335), "SYNTHETIC TEST", font=small, fill=(50, 50, 50))
    else:
        draw.rounded_rectangle(
            (280, 150, 840, 610),
            radius=150,
            fill=(226, 225, 196),
            outline=(235, 240, 245),
            width=15,
        )
        draw.line(
            [(500, 175), (570, 300), (510, 390), (630, 585)],
            fill=(190, 20, 20),
            width=14,
        )
        draw.line([(570, 300), (690, 240)], fill=(190, 20, 20), width=12)
        draw.rectangle(
            (850, 200, 1140, 420), fill=(238, 238, 225), outline=(20, 20, 20), width=4
        )
        draw.text((885, 240), "HEADLIGHT", font=font, fill=(15, 15, 15))
        draw.text((885, 305), "CRACKED LENS", font=font, fill=(190, 10, 10))
        draw.text((885, 375), "SYNTHETIC TEST", font=small, fill=(50, 50, 50))
    output = io.BytesIO()
    image.save(output, "JPEG", quality=92)
    return output.getvalue()


def make_video(wav_path, target, image_raw):
    with wave.open(str(wav_path), "rb") as reader:
        rate = reader.getframerate()
        channels = reader.getnchannels()
        width = reader.getsampwidth()
        samples = np.frombuffer(reader.readframes(reader.getnframes()), dtype="<i2")
    if width != 2:
        raise RuntimeError("TTS fixture was not 16-bit PCM.")
    if channels > 1:
        samples = samples.reshape(-1, channels).mean(axis=1).astype(np.int16)
    duration = len(samples) / rate
    background = np.asarray(Image.open(io.BytesIO(image_raw)).convert("RGB"))
    container = av.open(str(target), "w", format="webm")
    video = container.add_stream("libvpx", rate=5)
    video.width = background.shape[1]
    video.height = background.shape[0]
    video.pix_fmt = "yuv420p"
    video.options = {"deadline": "realtime", "cpu-used": "8"}
    audio = container.add_stream("libopus", rate=48000)
    audio.layout = "mono"
    resampler = av.AudioResampler(format="fltp", layout="mono", rate=48000)
    audio_cursor = 0
    video_count = max(1, int(duration * 5) + 1)
    for index in range(video_count):
        frame = av.VideoFrame.from_ndarray(background, format="rgb24")
        frame.pts = index
        frame.time_base = Fraction(1, 5)
        for packet in video.encode(frame):
            container.mux(packet)
        end = min(len(samples), int((index + 1) * rate / 5))
        if end > audio_cursor:
            chunk = samples[audio_cursor:end].reshape(1, -1)
            audio_frame = av.AudioFrame.from_ndarray(chunk, format="s16", layout="mono")
            audio_frame.sample_rate = rate
            audio_frame.pts = audio_cursor
            audio_frame.time_base = Fraction(1, rate)
            for converted in resampler.resample(audio_frame):
                for packet in audio.encode(converted):
                    container.mux(packet)
            audio_cursor = end
    for converted in resampler.resample(None):
        for packet in audio.encode(converted):
            container.mux(packet)
    for packet in audio.encode(None):
        container.mux(packet)
    for packet in video.encode(None):
        container.mux(packet)
    container.close()
    return round(duration, 3)


def data_uri(mime, raw):
    return f"data:{mime};base64," + base64.b64encode(raw).decode()


def call_json(base, method, path, body=None):
    raw = None if body is None else json.dumps(body).encode()
    request = Request(
        base + path,
        data=raw,
        method=method,
        headers={"Content-Type": "application/json"} if raw is not None else {},
    )
    try:
        with urlopen(request, timeout=180) as response:
            return json.load(response)
    except HTTPError as error:
        try:
            detail = json.load(error).get("error", "HTTP request failed")
        except (ValueError, AttributeError):
            detail = "HTTP request failed"
        raise RuntimeError(f"{path} returned {error.code}: {detail}") from error


def run_test(output_dir, machine_id="motorcycle-demo"):
    load_env(runtime_root() / ".env")
    scenario = SCENARIOS[machine_id]
    narration_text = scenario["narration"]
    checks = []
    started = datetime.now(timezone.utc)
    with tempfile.TemporaryDirectory(prefix="preop-full-test-") as temporary:
        temporary = Path(temporary)
        speech_path = temporary / "narration.wav"
        video_path = temporary / "inspection.webm"
        synthesize_speech(speech_path, narration_text)
        tire = synthetic_frame("tire", 41)
        headlight = synthetic_frame("headlight", 73)
        for name, raw in (("tire", tire), ("headlight", headlight)):
            quality = image_quality(raw)
            if not quality["usable"]:
                raise RuntimeError(
                    f"Synthetic {name} image failed quality gate: {quality}"
                )
        duration = make_video(speech_path, video_path, tire)
        video_raw = video_path.read_bytes()
        app = Application(ROOT, data_dir=temporary / "data", runtime_dir=runtime_root())
        server = make_server(app, port=0)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        base = f"http://127.0.0.1:{server.server_port}"
        inspection_id, recording_id = str(uuid.uuid4()), str(uuid.uuid4())
        try:
            ready = call_json(base, "GET", "/api/ready")
            if ready["status"] != "ready" or not ready["visionConfigured"]:
                raise RuntimeError(f"Service not ready for real-model test: {ready}")
            checks.append("health, database, audit, speech and vision readiness")

            audio = call_json(
                base,
                "POST",
                "/api/transcribe",
                {
                    "machineId": machine_id,
                    "itemId": scenario["first_item"],
                    "wholeInspection": True,
                    "language": "en",
                    "audio": data_uri("audio/wav", speech_path.read_bytes()),
                },
            )
            transcript = audio["text"]
            if (
                "front tire" not in transcript.casefold()
                or "headlight" not in transcript.casefold()
            ):
                raise RuntimeError(f"Whisper missed required test terms: {transcript}")
            checks.append(
                "real local Whisper transcription from generated English speech"
            )

            mapping = call_json(
                base,
                "POST",
                "/api/interpret-narration",
                {"machineId": machine_id, "text": transcript},
            )
            if mapping.get("mappingSource") != "ai" or mapping.get("warning"):
                raise RuntimeError(f"Gemini narration mapping fell back: {mapping}")
            mapped_ids = {row.get("itemId") for row in mapping["observations"]}
            if scenario["fault_item"] not in mapped_ids:
                raise RuntimeError(f"Front tire was not mapped: {mapping}")
            checks.append("real Gemini structured narration mapping")

            query = urlencode(
                {
                    "inspection": inspection_id,
                    "recording": recording_id,
                    "machine": machine_id,
                    "resetVersion": 0,
                }
            )
            upload = Request(
                base + "/api/video?" + query,
                data=video_raw,
                method="POST",
                headers={"Content-Type": "video/webm"},
            )
            with urlopen(upload, timeout=60) as response:
                upload_result = json.load(response)
            if upload_result["sha256"] != hashlib.sha256(video_raw).hexdigest():
                raise RuntimeError("Uploaded video digest changed.")
            playback = Request(
                base
                + "/api/video?"
                + urlencode({"inspection": inspection_id, "recording": recording_id}),
                headers={"Range": "bytes=0-31"},
            )
            with urlopen(playback, timeout=30) as response:
                if response.status != 206 or response.read() != video_raw[:32]:
                    raise RuntimeError("Video range playback failed.")
            checks.append("WebM audio/video upload, SHA-256 binding and range playback")

            video_transcript = call_json(
                base,
                "POST",
                "/api/transcribe/video",
                {
                    "machineId": machine_id,
                    "inspectionId": inspection_id,
                    "recordingId": recording_id,
                    "language": "en",
                },
            )
            if "front tire" not in video_transcript.get("text", "").casefold():
                raise RuntimeError(
                    f"Video audio transcription failed: {video_transcript}"
                )
            checks.append(
                "real Whisper transcription from the uploaded video audio track"
            )

            images = [tire, headlight]
            narrations = scenario["frame_narrations"]
            visual = call_json(
                base,
                "POST",
                "/api/review-frames",
                {
                    "machineId": machine_id,
                    "frames": [
                        {
                            "image": data_uri("image/jpeg", raw),
                            "elapsedSeconds": index * 5,
                            "narration": narrations[index],
                        }
                        for index, raw in enumerate(images)
                    ],
                },
            )
            reviewed_frames = visual["frames"]
            if len(reviewed_frames) != 2 or not all(
                row.get("model") for row in reviewed_frames
            ):
                raise RuntimeError(f"Gemini frame analyzer did not complete: {visual}")
            if not any(row.get("checklistItemId") for row in reviewed_frames):
                raise RuntimeError(
                    f"No visual frame was mapped to the checklist: {visual}"
                )
            checks.append(
                "real Gemini image quality, component mapping and condition review"
            )

            now = utc_now()
            observations = []
            for row in mapping["observations"]:
                observations.append(
                    {
                        **row,
                        "applied": bool(row.get("itemId")),
                        "dismissed": not bool(row.get("itemId")),
                    }
                )
            snapshots = []
            for index, row in enumerate(reviewed_frames):
                snapshots.append(
                    {
                        "image": data_uri("image/jpeg", images[index]),
                        "capturedAt": now,
                        "elapsedSeconds": index * 5,
                        "transcript": narrations[index],
                        "suggestedItemId": row.get("checklistItemId"),
                        "analysis": row,
                    }
                )
            session = {
                "id": inspection_id,
                "machineId": machine_id,
                "checklistVersion": app.definition["version"],
                "resetVersion": 0,
                "activeIndex": 0,
                "startedAt": now,
                "entries": {
                    scenario["fault_item"]: {
                        "claim": scenario["fault_claim"],
                        "confirmed": True,
                        "reportedIssue": True,
                        "outcome": "fault",
                        "severity": "critical",
                        "faultLocation": "front tire sidewall",
                        "photos": [
                            {"image": data_uri("image/jpeg", tire), "capturedAt": now}
                        ],
                        "audioClips": [],
                    }
                },
                "walkthrough": {
                    "text": transcript,
                    "mappedText": transcript,
                    "section": "",
                    "mappedSection": "",
                    "observations": observations,
                    "videoSnapshots": snapshots,
                    "audioClips": [],
                    "videos": [
                        {
                            "id": recording_id,
                            "mimeType": "video/webm",
                            "capturedAt": now,
                            "durationSeconds": duration,
                            "bytes": len(video_raw),
                            "uploaded": True,
                            "sha256": hashlib.sha256(video_raw).hexdigest(),
                            "transcript": video_transcript["text"],
                            "segments": video_transcript.get("segments", []),
                        }
                    ],
                },
            }
            saved = call_json(base, "POST", "/api/session", session)
            restored = call_json(base, "GET", f"/api/session?machine={machine_id}")
            report = restored["session"]["computedReport"]
            if (
                not saved["saved"]
                or not report["faults"]
                or report["faultScore"] is None
            ):
                raise RuntimeError(
                    f"Saved report is missing its fault result: {report}"
                )
            if report["faults"][0]["itemId"] != scenario["fault_item"]:
                raise RuntimeError(f"Unexpected primary fault: {report['faults'][0]}")
            audit = app.store.verify_audit()
            if not audit["valid"] or audit["events"] < 1:
                raise RuntimeError(f"Audit verification failed: {audit}")
            checks.append(
                "inspection save, computed summary/fault score and audit-chain verification"
            )
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=10)
            app.microphone._stop_capture()

    result = {
        "status": "PASS",
        "machineId": machine_id,
        "startedAt": started.isoformat(),
        "completedAt": datetime.now(timezone.utc).isoformat(),
        "isolated": True,
        "temporaryEvidenceDeleted": True,
        "checks": checks,
        "speech": {
            "expectedNarration": narration_text,
            "transcript": transcript,
            "backend": audio.get("backend"),
            "model": audio.get("model"),
            "durationSeconds": audio.get("durationSeconds"),
            "warnings": audio.get("audioQuality", {}).get("warnings", []),
        },
        "video": {
            "bytes": len(video_raw),
            "durationSeconds": duration,
            "sha256": hashlib.sha256(video_raw).hexdigest(),
            "transcript": video_transcript["text"],
        },
        "mapping": {
            "source": mapping["mappingSource"],
            "model": mapping.get("model"),
            "mappedItemIds": sorted(item for item in mapped_ids if item),
        },
        "vision": {
            "model": reviewed_frames[0]["model"],
            "frames": reviewed_frames,
        },
        "report": report,
        "audit": audit,
    }
    output_dir.mkdir(parents=True, exist_ok=True)
    json_path = output_dir / f"FULL_SYSTEM_TEST_RESULTS_{machine_id}.json"
    json_path.write_text(json.dumps(result, indent=2), encoding="utf-8")
    markdown = [
        f"# Full system acceptance test · {machine_id}",
        "",
        f"**Result:** {result['status']}",
        "",
        "The test ran in an isolated temporary data directory. Generated audio, video and images were deleted after verification; live inspection records were not changed.",
        "",
        "## Verified paths",
        "",
        *[f"- {check}" for check in checks],
        "",
        "## Key evidence",
        "",
        f"- Audio transcript: `{transcript}`",
        f"- Video-audio transcript: `{video_transcript['text']}`",
        f"- Narration mapping: `{mapping['mappingSource']}` using `{mapping.get('model')}`",
        f"- Vision model: `{reviewed_frames[0]['model']}` across {len(reviewed_frames)} frames",
        f"- Fault score: `{report['faultScore']}` ({report['scoreStatus']})",
        f"- Primary fault: `{report['faults'][0]['title']}` — `{report['faults'][0]['severity']}`",
        f"- Audit chain: `{audit['valid']}` with {audit['events']} event(s)",
        "",
        "The synthetic images exercise pipeline integration; they do not establish accuracy on real vehicle photographs. A real-phone field test remains required for camera, microphone, lighting and site-noise acceptance.",
    ]
    (output_dir / f"FULL_SYSTEM_TEST_RESULTS_{machine_id}.md").write_text(
        "\n".join(markdown), encoding="utf-8"
    )
    return result


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument(
        "--machine", choices=sorted(SCENARIOS), default="motorcycle-demo"
    )
    args = parser.parse_args()
    result = run_test(args.output_dir, args.machine)
    print(
        json.dumps({"status": result["status"], "checks": result["checks"]}, indent=2)
    )


if __name__ == "__main__":
    main()
