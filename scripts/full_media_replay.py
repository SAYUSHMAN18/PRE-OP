"""Replay local audio, a saved video and stills through the real pre-op pipeline."""

import argparse
from datetime import datetime, timedelta, timezone
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile
import threading
from urllib.parse import urlencode
from urllib.request import Request, urlopen
import uuid

from app import ROOT, Application, load_env, make_server, runtime_root
from scripts.full_system_test import call_json, data_uri


def replay(base, machine, session):
    process = subprocess.run(
        ["node", str(ROOT / "scripts/replay_walkthrough.mjs")],
        input=json.dumps({"base": base, "machine": machine, "session": session}),
        encoding="utf-8",
        capture_output=True,
        check=False,
        timeout=330,
    )
    if process.returncode:
        raise RuntimeError(process.stderr.strip() or "Client review could not run.")
    return json.loads(process.stdout)


def run(manifest_path):
    manifest = json.loads(manifest_path.read_text(encoding="utf-8-sig"))
    root = manifest_path.parent
    runtime = runtime_root()
    load_env(runtime / ".env")
    started = datetime.now(timezone.utc)
    session_id, video_id = str(uuid.uuid4()), str(uuid.uuid4())
    video = manifest["video"]
    photo_mimes = {
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".png": "image/png",
        ".webp": "image/webp",
    }
    photographer_frames = []
    for photo in manifest["photos"]:
        file = root / photo["file"]
        elapsed = photo["seconds"]
        photographer_frames.append(
            {
                "id": str(uuid.uuid4()),
                "image": data_uri(photo_mimes[file.suffix.lower()], file.read_bytes()),
                "elapsedSeconds": elapsed,
                "capturedAt": (started + timedelta(seconds=elapsed)).isoformat(),
            }
        )
    video_bytes = (root / video["file"]).read_bytes()
    with tempfile.TemporaryDirectory(prefix="preop-media-") as temporary:
        app = Application(ROOT, data_dir=Path(temporary), runtime_dir=runtime)
        server = make_server(app, port=0)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        base = f"http://127.0.0.1:{server.server_port}"
        try:
            ready = call_json(base, "GET", "/api/ready")
            if ready["status"] != "ready" or not ready["visionConfigured"]:
                raise RuntimeError(f"Real models are not ready: {ready}")
            machine = next(m for m in app.machines if m["id"] == manifest["machineId"])
            key = urlencode(
                {
                    "inspection": session_id,
                    "recording": video_id,
                    "machine": machine["id"],
                    "resetVersion": 0,
                }
            )
            video_url = base + "/api/video?" + key
            with urlopen(
                Request(
                    video_url, data=video_bytes, headers={"Content-Type": video["mime"]}
                ),
                timeout=60,
            ) as response:
                uploaded = json.load(response)
            if uploaded["sha256"] != hashlib.sha256(video_bytes).hexdigest():
                raise RuntimeError("Uploaded video digest does not match.")
            with urlopen(
                Request(video_url, headers={"Range": "bytes=0-31"}), timeout=30
            ) as response:
                if response.status != 206 or response.read() != video_bytes[:32]:
                    raise RuntimeError(
                        "Saved video does not support byte-range playback."
                    )
            audio = manifest["audio"]
            clip = {
                "id": str(uuid.uuid4()),
                "audio": data_uri(audio["mime"], (root / audio["file"]).read_bytes()),
                "capturedAt": started.isoformat(),
                "durationSeconds": audio["seconds"],
                "transcribed": False,
                "reviewed": False,
            }
            # Test video audio separately so a usable microphone clip cannot mask a
            # broken video decoder. The operator flow deduplicates overlapping audio.
            try:
                video_asr = call_json(
                    base,
                    "POST",
                    "/api/transcribe/video",
                    {
                        "machineId": machine["id"],
                        "inspectionId": session_id,
                        "recordingId": video_id,
                        "language": "en",
                    },
                )
            except RuntimeError as error:
                if not manifest.get(
                    "expectNoSpeech"
                ) or "No reliable speech" not in str(error):
                    raise
                video_asr = {"text": "", "warning": str(error)}
            session = {
                "id": session_id,
                "machineId": machine["id"],
                "checklistVersion": app.definition["version"],
                "resetVersion": 0,
                "serverRevision": 0,
                "activeIndex": 0,
                "startedAt": started.isoformat(),
                "entries": {},
                "walkthrough": {
                    "text": "",
                    "observations": [],
                    "audioClips": [clip],
                    "videoSnapshots": photographer_frames,
                    "videos": [
                        {
                            "id": video_id,
                            "mimeType": video["mime"],
                            "capturedAt": started.isoformat(),
                            "durationSeconds": video["seconds"],
                            "bytes": len(video_bytes),
                            "uploaded": True,
                            "sha256": uploaded["sha256"],
                        }
                    ],
                },
            }
            reviewed = replay(base, machine, session)
            record = reviewed["session"]
            saved = call_json(base, "POST", "/api/session", record)
            restored = call_json(base, "GET", f"/api/session?machine={machine['id']}")
            report = restored["session"]["computedReport"]
            if not saved["saved"] or not app.store.verify_audit()["valid"]:
                raise RuntimeError("The inspection or its audit trail did not persist.")
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=10)
    walk = record["walkthrough"]
    return {
        "machineId": machine["id"],
        "calls": reviewed["calls"],
        "errors": reviewed["errors"],
        "confirmation": reviewed["confirmation"],
        "audio": {
            key: walk["audioClips"][0].get(key)
            for key in ("text", "model", "transcriptionError", "requiresReview")
        },
        "video": {
            "text": video_asr["text"],
            "warning": video_asr.get("warning"),
            "bytes": len(video_bytes),
        },
        "speechNeedsReview": walk.get("speechNeedsReview", False),
        "review": walk.get("reviewSummary", {}),
        "mapping": walk["observations"],
        "frames": [frame.get("analysis") for frame in walk["videoSnapshots"]],
        "report": report,
    }


def compare(result, expected):
    actual_mappings = {
        row["itemId"]: row["disposition"]
        for row in result["mapping"]
        if row.get("itemId")
    }
    actual_faults = {
        row["itemId"]: row["severity"] for row in result["report"]["faults"]
    }
    for name, actual in {
        "mappings": actual_mappings,
        "faults": actual_faults,
        "score": result["report"]["faultScore"],
        "frameItems": [row and row.get("checklistItemId") for row in result["frames"]],
    }.items():
        if name in expected and actual != expected[name]:
            yield f"{name}: expected {expected[name]!r}, got {actual!r}"
    if (
        result["errors"]
        or result["review"].get("mappingWarning")
        or result["review"].get("error")
    ):
        yield "One or more AI requests failed or fell back."
    for row in result["frames"]:
        if not row or row.get("validationWarning"):
            yield "An image review or cross-check did not complete."
    for term in expected.get("speechTerms", []):
        if any(
            term.casefold() not in (source["text"] or "").casefold()
            for source in (result["audio"], result["video"])
        ):
            yield f"Expected {term!r} in both microphone and video transcripts."
    if expected.get("noSpeech") and (
        result["audio"]["text"] or result["video"]["text"]
    ):
        yield "The no-speech control produced a transcript."
    if (
        "frameRelations" in expected
        and [row and row.get("checklistMatch") for row in result["frames"]]
        != expected["frameRelations"]
    ):
        yield "The image and speech agreement was unexpected."


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    result = run(args.manifest)
    expected = json.loads(args.manifest.read_text(encoding="utf-8-sig"))["expected"]
    failures = list(compare(result, expected))
    result.update(status="FAIL" if failures else "PASS", failures=failures)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, indent=2), encoding="utf-8")
    print(
        json.dumps(
            {
                key: result[key]
                for key in ("status", "failures", "confirmation", "review")
            },
            indent=2,
        )
    )
    return bool(failures)


if __name__ == "__main__":
    raise SystemExit(main())
