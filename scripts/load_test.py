"""Isolated API load/backpressure test. Uses a delayed ASR double, no user records."""

import argparse
import base64
from concurrent.futures import ThreadPoolExecutor
import io
import json
from pathlib import Path
import sys
import tempfile
import threading
import time
from urllib.error import HTTPError
from urllib.request import Request, urlopen
import wave

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import Application, make_server


class DelayedSpeech:
    model_name = "load-test-double"

    def __init__(self):
        self.started = threading.Event()
        self.release = threading.Event()
        self.calls = 0

    def available(self):
        return True

    def transcribe(self, *args, **kwargs):
        self.calls += 1
        self.started.set()
        if not self.release.wait(10):
            raise RuntimeError("Load test did not release ASR")
        return {"text": "Engine oil is normal", "language": "en"}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    with tempfile.TemporaryDirectory(prefix="preop-load-") as temporary:
        speech = DelayedSpeech()
        app = Application(root, temporary, transcriber=speech, runtime_dir=temporary)
        server = make_server(app, port=0)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        base = f"http://127.0.0.1:{server.server_port}"
        output = io.BytesIO()
        with wave.open(output, "wb") as writer:
            writer.setnchannels(1)
            writer.setsampwidth(2)
            writer.setframerate(16000)
            writer.writeframes(b"\0\0" * 16000)
        payload = json.dumps(
            {
                "machineId": "car-demo",
                "itemId": "car-engine-oil",
                "audio": "data:audio/wav;base64,"
                + base64.b64encode(output.getvalue()).decode(),
            }
        ).encode()

        def call(path, data=None):
            started = time.perf_counter()
            request = Request(
                base + path, data=data, headers={"Content-Type": "application/json"}
            )
            try:
                with urlopen(request, timeout=15) as response:
                    response.read()
                    status = response.status
            except HTTPError as error:
                status = error.code
                error.read()
            return {
                "status": status,
                "durationMs": round((time.perf_counter() - started) * 1000, 2),
            }

        try:
            with ThreadPoolExecutor(max_workers=16) as pool:
                final = pool.submit(call, "/api/transcribe", payload)
                if not speech.started.wait(3):
                    raise RuntimeError("ASR did not start")
                overloaded = [
                    pool.submit(call, "/api/transcribe", payload) for _ in range(12)
                ]
                health = [pool.submit(call, "/api/health") for _ in range(64)]
                busy_results = [future.result() for future in overloaded]
                health_results = [future.result() for future in health]
                speech.release.set()
                final_result = final.result()
            durations = sorted(row["durationMs"] for row in health_results)
            failures = []
            if speech.calls != 1:
                failures.append("More than one ASR call ran simultaneously")
            if any(row["status"] != 503 for row in busy_results):
                failures.append("Excess ASR calls were not rejected with retryable 503")
            if any(row["status"] != 200 for row in health_results):
                failures.append("Health became unavailable during ASR saturation")
            p95 = durations[int(0.95 * (len(durations) - 1))]
            if p95 > 2000:
                failures.append("Health p95 exceeded the 2 second pilot budget")
            if final_result["status"] != 200:
                failures.append("Accepted transcription did not finish")
            result = {
                "status": "FAIL" if failures else "PASS",
                "failures": failures,
                "healthRequests": len(health_results),
                "concurrentClients": 16,
                "excessAsrRequests": len(busy_results),
                "asrCalls": speech.calls,
                "healthP95Ms": p95,
                "healthMaxMs": max(durations),
                "metrics": app.metrics.snapshot(),
                "scope": "API responsiveness under simulated ASR saturation, not real-model throughput or distributed scaling.",
            }
        finally:
            speech.release.set()
            server.shutdown()
            server.server_close()
            thread.join(5)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, indent=2), encoding="utf-8")
    print(json.dumps(result, indent=2))
    return bool(result["failures"])


if __name__ == "__main__":
    raise SystemExit(main())
