"""Download the configured local speech model before running inspections."""

from pathlib import Path
import os
from faster_whisper import WhisperModel

from app import load_env, runtime_root

root = Path(__file__).resolve().parents[1]
runtime = runtime_root()
load_env(runtime / ".env")
name = os.environ.get("WHISPER_MODEL", "small.en")
print(f"Preparing local speech model: {name}", flush=True)
WhisperModel(
    name, device="cpu", compute_type="int8", download_root=str(runtime / "models")
)
print(
    "Speech model is ready. Subsequent local transcription does not need an API key.",
    flush=True,
)
