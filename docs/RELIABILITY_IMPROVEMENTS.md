# Speech and visual evidence reliability

English is the default for the current motorcycle workflow. Start recording once, inspect freely, then stop. Live words are drafts. Only finalized speech is eligible for checklist mapping. Full video and original microphone recordings remain available for playback and download.

## What the saved test revealed

The saved 25.74-second test described a laptop, mouse, pen and notebook and showed a desk. Those observations should remain unmatched to motorcycle components. One image was approximately 94% dark. Two code problems made that confusing: the review reported completion without any motorcycle views, and it replaced the microphone transcript with a less accurate video transcript. The extractor could also omit unmatched speech.

The original Opus recording was 48 kHz mono, had RMS approximately 0.044 and no samples above the clipping threshold. This does not establish intelligibility or noise robustness. With the same local model, the old motorcycle context produced “no book” where the no-prompt run produced “notebook.” Neither run is a human-labeled accuracy evaluation, and the final phrase remains uncertain.

## Changes in this revision

- Preserve original MediaRecorder audio and video. Where AudioWorklet is supported, also retain 16 kHz mono PCM WAV with an anti-alias filter, including the last partial frame. Final transcription prefers the PCM copy; unsupported browsers fall back to original audio.
- Show microphone level and low-level/clipping feedback. Allow browser noise processing to be disabled for device-specific comparisons. Show source format, decoded format, RMS, clipping and quiet-frame ratio. Quiet-frame ratio is not a measured noise or silence ratio.
- Enable VAD, word timestamps, confidence checks, bounded temperature fallback and silence/repetition rejection. Disable previous-text conditioning. Remove the checklist prompt from unrestricted walkaround speech; item-specific prompts are short.
- Highlight uncertain words, negations and numerals. Keep rejected-segment diagnostics. Require review before applying uncertain speech. Retain transcript corrections and original bytes; do not rewrite speech with an LLM.
- Display rolling live drafts separately. Drafts do not fill checklist fields. Current live preview is a rolling snapshot, not true streaming with local agreement; CPU latency still applies.
- Prefer finalized microphone speech over overlapping video speech. Use video audio for gaps and preserve timestamp-based photo context. All video remains retained regardless of transcription source.
- Keep omitted/unmatched speech visible. Validate checklist IDs and use a conservative classification threshold. One shared narration endpoint supports the configured machines and falls back to rules if the provider is unavailable. Conditions/severity still use existing deterministic assessment rules; this is not a new trained classifier.
- Check image darkness, overexposure, minimum detail and possible blur before visual inference. Give exposure warnings during capture. Retain rejected images with a retake reason. Higher-resolution stills help component visibility; no new photo-count cap is added.
- Explicitly distinguish incomplete review, more evidence needed, speech needing confirmation, and processed evidence. Unseen components stay unknown. Low-quality or unrelated views cannot establish a pass. Functional checks still require operator attestation.
- Cache valid image analysis, retry failed batches and continue reviewing other images when a batch fails. Speech retries have a longer timeout. Capture machine/inspection binding on new stills and validate it on save.
- Continue AI review with available microphone audio and stills when a video segment is waiting for upload. The report stays incomplete, shows the pending segment count, and can be rerun after upload.
- Remove the temporary lossless PCM duplicate after successful transcription while retaining the original recording, transcription hash and model metadata. This keeps longer phone inspections within practical draft-size limits.
- Preserve concrete visual concerns that cannot be assigned safely to a checklist item in an unscored review list instead of silently dropping them or turning them into automatic faults.
- Retain evidence hashes, ASR policy/model identity and resolved cached model artifact, image-quality policy and edit history. This supplements the existing records; it is not immutable compliance storage or a complete prompt/response audit system.

## Phone acceptance test

1. Refresh the portal while not recording. Keep English selected. Connect your preferred microphone before starting.
2. Record a short stationary inspection in a quiet place. Name the part and speak naturally. Include one real positive condition, one negation and a number only if measured. Do not deliberately damage anything.
3. Keep each named part clearly in view. Check that live words say draft, the level meter reacts, and extra snapshots can be added without stopping.
4. Stop. Check original audio and every saved video segment. Read the finalized transcript and correct uncertain words; confirm when requested.
5. Check that speech and photos map to the intended part, omitted parts remain unknown, and visible concerns remain provisional until reviewed. A dark image or desk scene should ask for more machine evidence.
6. Reload and verify the draft, recordings, corrections and report remain. Test deletion separately only with a disposable inspection.
7. Repeat a controlled set with noise reduction on/off, a headset, wind, engine noise and different phone distances. Keep human reference transcripts for comparison.

## Evaluation command

Create a JSONL manifest with one human-labeled row per retained clip. Paths are relative to the manifest. Example format (replace with actual recordings and human labels):

```json
{"id":"quiet-001","audio":"clips/quiet-001.webm","reference":"Front tire has no cuts.","machineId":"motorcycle-demo","expectedMappings":[{"itemId":"bike-front-tire","outcome":"observed"}],"domainTerms":["front tire"],"device":"phone-model","noise":"quiet"}
```

Use `reference: ""` and `expectedMappings: []` for silence/noise-only clips. Keep evaluation data separate from future training data. Preserve source files unchanged. Include both faults and no-fault statements, accents, quantities, ambiguous locations, unrelated speech and interrupted recordings.

From the project folder:

```powershell
& "$env:LOCALAPPDATA\PreopInspector\.venv\Scripts\python.exe" scripts/evaluate_speech.py evaluation/manifest.jsonl --output evaluation/results-small-en.json
```

The default runs local ASR and rule mapping. Add `--mapping ai` only when intentionally comparing the configured Gemini mapper; that sends the transcript to that provider. `--predictions predictions.jsonl` evaluates previously captured `id`, `text`, `mappings` results without inference. `--prompt "short context"` supports controlled prompt A/B experiments. Select an explicitly installed model through `WHISPER_MODEL`; `WHISPER_REVISION` can pin its cached snapshot. Do not change the app's model until measured results justify it.

Outputs include corpus WER, negation edit errors, exact number-sequence accuracy per relevant clip, domain-term recall, hallucinations on labeled non-speech, and precision/recall of `(itemId, outcome)` pairs. Device/noise groups are reported. Missing categories return null, never fabricated zero error. WER and negation error rate can exceed one because insertions count. These metrics do not measure semantic correctness beyond the supplied labels.

For CI, pass product-approved thresholds using `--max-wer`, `--max-hallucinations` and `--min-mapping-recall`; the command exits nonzero when a gate fails. No production accuracy gate is claimed until a representative labeled set and agreed thresholds exist.

## Prioritized remaining work (no timeline)

1. Collect and label actual motorcycle/site recordings. Measure WER, negations, numbers, faults and operator corrections. Establish a baseline and acceptance thresholds; use this before changing the model.
2. Compare larger English-capable models on those same clips and hardware. Evaluate headset choice, audio processing and denoising separately. GPU/model downloads are not installed by this revision.
3. Improve continuous speech transport: proper streaming/local agreement, push-to-talk with pre-roll, prioritized transcription workers and robust handling of long recording gaps. Microphone clips currently rotate at two minutes; video supplies fallback audio between them.
4. Add constrained structured condition/severity extraction, lexicon suggestions and retrieval for ambiguous references. Never silently change negation, measurements or component names. Calibrate mapping/visual thresholds from labeled evidence rather than treating model confidence as probability of correctness.
5. Move large evidence out of JSON drafts into resumable object storage, with idempotent uploads and conflict-aware sync. Existing total request and storage limits still apply even though photos have no fixed count cap.
6. Implement the separate infrastructure work: FastAPI/ASGI, dedicated workers, migrations/PostgreSQL, PWA offline capture/recovery, tenant roles, retention policy, immutable audit events, backups, observability and deployment automation. These are not completed here, and deployment remains outside the immediate phone-capture fix.
7. Review severity rules and critical-item sign-off with the responsible inspection owner. Keep the current fault score provisional and dependent on inspection coverage; no photo or speech model can certify hidden mechanical condition.

## Verification scope

Automated tests cover capture resampling/flush, silence and hallucination guards, uncertainty confirmation, timestamp selection, image quality and reindexing, preserved unmatched speech, review retry and existing report/reset behavior. A replay of the retained test checks real local ASR serialization and diagnostics. Browser checks do not substitute for a new physical phone recording, microphone permissions, Bluetooth routing or noisy-site evaluation.
