# Full inspection workflow

Updated 9 October 2026. Project: Downloads/preop-inspector.

## Operator flow

1. Scan the machine QR and verify the asset. The portal includes Inspection details, Safety-Pre, Visual, Fluids, Lubrication, Pre-Op, Safety-Post, Post-Op, Safety Events, Telematics Event and Supervisor Report.
2. Work through the checklist one line at a time. Read the prompted check, then tap **Record check + camera** and grant microphone and camera access. Aim the live rear-camera preview at the item being inspected.
3. Audio is recorded against the active item, with live transcript text saved as a draft. One compressed still is captured immediately and every 10 seconds while its camera remains active; continuous video is not recorded. There is no fixed count limit for photos or timestamped stills. Stop the camera independently if needed while leaving audio dictation running. If camera permission fails, the app reports that issue but can continue audio-only dictation. Audio clips end at 120 seconds. Phone/server storage and request size remain practical limits; export the draft if saving fails.
4. Tap **Stop recording**. The final transcript appears for review. Correct the statement, location, result, fluid reading and severity as needed. The recording and camera frames stay on the current check. The bottom button shows the next required action, such as **Review transcript** or **Add a photo**, and jumps to it when tapped. Failed transcription keeps the audio for retry.
5. Add a manual photo if another view is needed. For visual checks with AI configured, the bottom button becomes **Review photo with AI**. It sends the edited text and attached photos—not the recording—to the configured Gemini service. AI compares those with the exact checklist row and reports visible contradictions. A multi-photo retry resumes after completed photos only when the statement, checklist row and exact photo bytes still match. Editing evidence starts a fresh comparison. It never passes an item or verifies hidden/internal or functional conditions. **Continue with manual review** is available if the operator chooses to proceed without AI.
6. Mark reported issues independently of AI findings. “Not checked / uncertain” cannot be confirmed. “Everything is fine” does not mark every checklist field passed. After reviewing the statement, photos and any AI suggestion, tap **I reviewed · save & next**. This tap records the operator's confirmation and opens the next required check. **Skip** leaves a check incomplete; use **Checklist overview** to return. Editing invalidates earlier confirmation and comparison.
7. **View report** shows the summary, section coverage, item-linked timestamped camera timeline, reported/suspected faults (including unreviewed concerns), location and severity, fault score, unfinished fields, and original evidence. Export JSON includes saved frames and audio; Print / PDF uses the report layout.

Mapped evidence is shown per checklist row. Each spoken sentence keeps its OK/SR/draft/uncertain suggestion, recording reference, and matched transcript words with timestamps when exact word alignment is available. Visually assigned stills are linked to their checklist row and capture time. Speech and visual findings are combined conservatively: a reported speech fault remains SR even when a photo looks normal; a visible concern with an explicitly positive statement becomes a **Draft · conflict** for operator resolution; and a visual concern without a conflicting positive statement becomes an SR review candidate. A conflict must be explicitly resolved as OK or marked SR before the check can be confirmed; neither choice is automatic. Unclear views never establish OK. An explicit positive statement such as “front tire is good” or “brake lever is in perfect condition” becomes an **OK · awaiting confirmation** candidate; it is not an automatic confirmation. Name each component in the statement: a generic “everything is good” is not mapped to every row. The report totals confirmed OK, OK awaiting confirmation, SR, draft, uncertain, administrative recorded, and uninspected fields separately. Its evidence readout prioritizes safety concerns and drafts, supports field-by-field correction, and can be read aloud by the browser; it is a summary, not certification or operating clearance. Photo-only evidence remains a draft unless it identifies a concern for operator review.

## Optional multi-check voice mapper

The **Optional: dictate across several checks at once** disclosure retains the whole-inspection dictation mapper for operators who prefer it. It is not the default path: its section routing and provisional field suggestions require review and explicit attachment. The one-line workflow above keeps each recording and camera frame directly associated with the checklist item being inspected.

## Exact scope of the forms

Each wheel loader has 67 active fields: 61 required fields and six optional supervisor fields. The mechanical pre-op counts remain different (CAT 41, Komatsu 42); CAT has eight Post-Op rows and Komatsu seven. The PDF-specific differences and source pages remain attached to each field. A separate 27-check motorcycle/scooter pilot is described in [MOTORCYCLE_PILOT.md](MOTORCYCLE_PILOT.md); it does not derive from the supplied loader PDFs.

CAT's source includes Safety Events; Komatsu's source includes Telematics Event. The counterpart event section is a clearly labeled portal extension on each machine. Statements such as “no events” must be supplied by the operator; the sample PDFs' “no events,” pass marks, people, dates, scores and photos are never copied into new evidence.

Shift, beginning/ending equipment hours, pre/post inspector and date/time fields are captured as editable operator statements. Record ID, machine identity and completion status are generated by the portal. Supervisor names/comments/times are unverified notes; dictated content never creates an authenticated signature or operating approval. Both gallons and quarts can be stated in the observation; structured fluid entry currently records one stated quantity/unit at a time, so review combined additions in the full text.

## How mapping works

Python performs local English speech recognition with the `small.en` Whisper model by default (`WHISPER_MODEL=tiny.en` remains an option for lower-memory computers). Per-item prompts include the active checklist terms, component aliases and common condition words; continuous vehicle dictation uses a bounded vocabulary drawn from that machine's checklist. This can improve recognition of equipment terms, but prompts do not guarantee correct names or accents. Browser noise suppression/echo cancellation is requested in processed-microphone mode. The live preview waits for an approximate 500 ms low-energy pause before sending a provisional update, with an 8-second maximum wait during continuous speech; browser energy detection is only a transport heuristic, not a noise-proof speech detector. Final transcription uses local Whisper VAD with 500 ms silence handling and a more careful decode. Listen back and correct names, numbers, locations, and negation before confirmation. Recorded speech is transcribed by the local Python backend. Optional Gemini narration mapping sends transcript text for interpretation; optional visual review sends selected images and their checklist statement. These external AI calls are opt-in and require the configured API key. A deterministic, machine-specific mapper also recognizes section names and explicit item aliases; it extracts fluid additions, locations and suggested fault severity. It is not a general-purpose semantic router: indirect references, unknown terms, complex negation and some compound statements may need manual correction. Suggestions are never automatic confirmations.

The report provides an exception-first view and a concise spoken summary of OK counts, SR severity, drafts and missed checks. Operators may reveal all fields. Audio transcription pauses, report filters and browser speech synthesis are convenience features—not a promise of sub-30-second review, calibrated confidence, safe-operation approval or authenticated signature. There is no cosine-similarity threshold or automatic approval: similarity/confidence values are not safety evidence, and all checks still require operator confirmation. The camera retains timestamped evidence frames and warns about blur/exposure; it does not maintain a high-frame-rate rolling memory, create bounding-box crops, or guarantee the camera was aimed at the spoken component. No Deepgram/Claude/cloud speech streaming is configured by this change.

The live preview can revise earlier words. Final text replaces provisional text rather than appending it twice. The mapper ignores stale preview replies. Per-batch observation references make repeated filling idempotent, preserve source audio and separate pre/post checks. Editing an already applied transcript creates new suggestions; correct the affected field directly before confirmation.

## Fault score policy

`checklists.json` contains the editable policy `fault-burden-v1`. This is a prototype rubric, not the source PDF's existing score and not a calibrated equipment-risk prediction.

- Higher is worse, on a 0–100 scale.
- Standard scored checks have weight 1; highlighted/safety checks weight 3. Administrative fields are excluded.
- Fault factors: minor 0.25, moderate 0.5, major 0.75, critical 1.
- Score = 100 × sum(weight × fault factor) / sum(weights of observed, known scored checks). An item contributes at most once even if it has multiple statements/photos.
- Any reported highlighted-item or critical concern sets a minimum score of 75 so other observations cannot hide it.
- Unknown/not-checked fields are excluded from that denominator, never counted as passes. No known observations means no numeric score.
- Unreviewed suspected faults are included and labeled. Coverage is displayed separately. The overall record remains provisional until all 61 required fields are reviewed, required photos are present, and pending dictation is resolved. A low provisional score is not a complete inspection or operating clearance.

The Python backend recomputes the score for reports and persisted snapshots; client-supplied scores are not trusted. Have the maintenance owner agree the weights, thresholds and severity definitions before operational adoption.

## Verification and two-day finish

On Windows, `.env`, the Python environment, Whisper model cache, inspection database, and saved speech prompts are stored under `%LOCALAPPDATA%\PreopInspector`, not in the source checkout. The app honors `PREOP_RUNTIME_DIR` when set before startup to use a different runtime directory.

Automated checks cover full source mapping, pre/post separation, real Whisper punctuation, negation examples, unknown handling, fluid parsing, input validation, no duplicate application, stale live replies, photo requirements, report escaping, the score formula, critical floor and incomplete coverage. A local synthetic recording is used for the browser transcription-to-field test. Synthetic speech and browser previews do not establish physical-phone or factory-noise accuracy.

Day 1: review the full field mapping and scoring rubric with the maintenance owner; run five real recordings on each target phone; inspect live text and camera together; confirm all phase changes; complete one full supervised pre/post record.

Day 2: test noisy speech, negation, units and location changes; exercise denied permissions, interruptions, connection loss and late replies; configure/test actual image matching; verify two end-to-end inspections and JSON/printed reports; fix failures and rerun affected tests.

Run:
```
npm test
npm run test:mobile
```
