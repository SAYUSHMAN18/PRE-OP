# Preop Inspector

A local-first, phone-friendly inspection app. A QR code opens the machine portal. The motorcycle pilot uses one continuous camera session with retained video, timestamped frames, editable English dictation, checklist mapping, AI-assisted visual review, a summary, a fault list, and a severity score. The wheel-loader forms also support guided checklist capture.

## Run locally

Requirements: Python 3.11 or later. On Windows, run setup once:

```powershell
.\setup.ps1
.\run.cmd
```

Open http://127.0.0.1:3000 on the computer running the app. `setup.ps1` installs pinned Python dependencies and downloads the local `small.en` speech model. The first model download needs internet access. If only the model needs preparing later, run `& "$env:LOCALAPPDATA\PreopInspector\.venv\Scripts\python.exe" -m scripts.prepare_model`.

Private configuration, the Python environment, speech models, and inspection records are stored in `%LOCALAPPDATA%\PreopInspector`, outside this source directory.

For phone camera and microphone access, the portal must use HTTPS. With an ngrok tunnel forwarding to port 3000, run `.\phone-test.ps1`; open the secure URL it prints on the phone. See [docs/FULL_INSPECTION.md](docs/FULL_INSPECTION.md) for the complete operator workflow and test limitations.

## Inspection and AI behavior

- Speech recognition runs on the local Python backend. Review and correct names, numbers, locations, and negation before confirming.
- Browser recordings retain their original audio for playback and retry; final transcription uses the captured 16 kHz mono PCM when available. Live text is a draft from short overlapping audio windows and does not route checklist items; only the final transcript is mapped.
- Transcripts include decoded-audio level, silence and clipping warnings, plus low-confidence words when Whisper supplies them. These diagnostics and automated tests do not establish real-world recognition accuracy; evaluate with consented, labeled field recordings before changing models or capture settings.
- The motorcycle walkaround saves continuous video in upload segments and extracts timestamped stills for visual review. Interrupted uploads remain recoverable in the browser until synchronized.
- There is no fixed photo-count cap per check or inspection. Images are compressed before saving; phone storage and the server's maximum request size still set practical capacity. Export a draft if storage or sync reports a failure.
- Optional Gemini review compares the edited statement and attached images to the exact checklist row. It does not send the audio, pass checks, or authorize operation.
- If a multi-photo AI review stops partway through, completed photo checks are saved. Retry resumes only when the statement, checklist row, and exact photo bytes still match; editing evidence starts a fresh review.
- The two wheel-loader PDF mappings and source provenance are documented in [docs/CHECKLIST_MAPPING.md](docs/CHECKLIST_MAPPING.md).
- The bike pilot checklist is adapted from the [Motorcycle Safety Foundation T-CLOCS categories](https://msf-usa.org/documents/library/t-clocs-pre-ride-inspection-checklist/) and documented in [docs/MOTORCYCLE_PILOT.md](docs/MOTORCYCLE_PILOT.md). It is not a manufacturer-specific inspection or roadworthiness certification.
- The production profile supports server-side authentication, authenticated actor records, and a tamper-evident hash-linked save/reset audit chain. See [docs/PRODUCTION.md](docs/PRODUCTION.md) for its deployment boundary and operational limits.

To enable AI photo review, copy `.env.example` to `$env:LOCALAPPDATA\PreopInspector\.env`, replace the
`GEMINI_API_KEY` placeholder with a valid Gemini API key, then restart the Python server:

```powershell
$runtime = Join-Path $env:LOCALAPPDATA 'PreopInspector'
New-Item -ItemType Directory -Path $runtime -Force | Out-Null
Copy-Item .env.example (Join-Path $runtime '.env')
notepad (Join-Path $runtime '.env')
```

Never put the key in browser code, share it, or commit the private `.env` file. The review is disabled unless the Python server starts with a non-empty key.

## Tests and formatting

```powershell
npm test
npm run test:mobile
npm run format:python:check
npm run format:web:check
```

Install development Python tools once with `& "$env:LOCALAPPDATA\PreopInspector\.venv\Scripts\python.exe" -m pip install -r requirements-dev.txt`. Web formatting requires `npm ci`. To apply formatting, run `npm run format:python` and `npm run format:web`.

The automated suites use fixtures and test doubles; they do not validate real workshop audio, physical phone capture, or live Gemini accuracy.

## Production profile

The default profile remains convenient for local and ngrok pilot testing. Before a real site pilot, configure the fail-closed production profile, HTTPS proxy, authentication, monitoring, and verified off-host backups described in [docs/PRODUCTION.md](docs/PRODUCTION.md). Run `scripts/preflight.py --production` before every release and `backup.cmd` after each shift.

## Replay a media inspection

To validate with your own media, run `python -m scripts.full_media_replay manifest.json --output replay.json` from the repository root. The replay uploads the supplied video to a temporary local inspection, transcribes its audio and the separate microphone recording, and runs the normal client review against the configured models. The JSON manifest uses paths relative to its location:

```json
{
  "machineId": "car-demo",
  "audio": {"file": "narration.wav", "mime": "audio/wav", "seconds": 12},
  "video": {"file": "walkaround.webm", "mime": "video/webm", "seconds": 12},
  "photos": [{"file": "headlight.jpg", "seconds": 4}],
  "expected": {
    "mappings": {"car-exterior-lights": "sr"},
    "frameItems": ["car-exterior-lights"],
    "faults": {"car-exterior-lights": "major"},
    "score": 75
  }
}
```

Use media approved for Gemini processing. Whisper runs locally, and the configured Gemini service receives the stills and transcript. The output contains inspection observations, so keep it with the approved test data.

## Project layout

```text
app.py                  Python HTTP API, transcription, persistence and AI adapter
inspection.py           Checklist routing and report scoring
checklists.json         Machine checklists and source references
scripts/                Model preparation and maintenance commands
public/                 Browser UI, camera, voice and report modules
tests/                  Python and JavaScript regression tests
docs/                   Operator guide, checklist mapping and test records
```

See [docs/THIRD_PARTY.md](docs/THIRD_PARTY.md) for bundled QR library licenses.
