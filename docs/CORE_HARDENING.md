# Core reliability release 1.1.0

This release strengthens the existing phone workflow. Start once, inspect freely, stop, review the mapped checklist, resolve conflicting evidence, and confirm. Car, motorcycle and fleet checklist packages share the same pipeline.

## Accuracy and decision integrity

- Continuous image review now observes images **without the operator transcript**, then a separate model call compares the fixed visual finding with the statement. A comparison timeout retains the independent image finding and its defect; it does not mark the image as supporting the statement.
- Negated defect lists, contractions, safety failure phrases and headlight modes are handled explicitly. `Cannot steer` is critical; `not cracked` and `low beam` do not generate false faults.
- The worst supported severity across all photos wins. Browser-generated statuses cannot bypass server-side conflict detection. Poor images cannot establish a defect or a pass.
- Every photo review carrying a hash must match a photo actually attached to that field. Checklist item IDs cannot be moved to another field. Uploaded video hashes must match actual retained bytes.
- Recognized word links use a contiguous exact statement instead of collecting repeated component words from unrelated parts of the recording.
- Operator confirmations use the authenticated server actor. Records include app, checklist hash/version, speech policy/model, vision model, decision policy and score policy provenance.

## Reliability under load

- HTTP handling has 16 workers and at most 32 admitted requests. Slow connections have timeouts. Extra requests receive retryable 503 instead of spawning unlimited threads.
- One speech inference runs at a time. Excess final jobs receive a retryable 503; live drafts receive 429. Vision inference has two provider slots. Health, config and draft storage remain available during inference saturation.
- Identical model and prompt/image payloads share one in-flight result. Successful provider JSON is cached for two minutes in memory with a bounded cache. Editing the statement, photo, model or prompt changes the key. Machine reset clears cached results.
- Three provider failures open a 20-second circuit breaker. Only one recovery probe runs at a time. Failed results are not cached.
- The phone retries capacity responses on pure inference calls while showing the existing analysis progress. Requests to save or reset data are not replayed by this inference retry mechanism.
- `/api/metrics` exposes only counters, status codes, capacity and circuit state. It follows the existing authentication policy and never contains transcripts, image data or credentials.

## Saves and offline drafts

- Server revisions are checked in the same SQLite transaction as record replacement and audit append. An older changed payload receives a 409. An identical retry is idempotent and does not create another audit event.
- The phone coalesces pending saves: one active request and one newest pending snapshot per inspection. Queued saves use the last acknowledged server revision.
- On conflict, the local evidence stays on the phone and automatic overwrites stop. Export the draft and start a new inspection to preserve both records. The app never silently merges incompatible inspection evidence.
- Legacy records migrate when first saved by the updated phone client. Legacy clients cannot overwrite a revision-managed record.

## Repeatable validation

Run `python scripts\release_gate.py --output-dir outputs\release` to execute the full Python/browser suite, curated accuracy gate and load test with saved logs. Add `--real-models` to run configured providers on both demos. A commercial candidate uses `--production --field-manifest field\manifest.jsonl`; the production gate deliberately fails if labeled field evidence is missing, and also runs the fail-fast production configuration check.

Run the deterministic regression gate:

```powershell
python scripts\evaluate_core.py --output outputs\core-accuracy.json
```

Run the isolated API load test:

```powershell
python scripts\load_test.py --output outputs\load-test.json
```

Evaluate a **human-labeled field set** with all key release gates:

```powershell
python scripts\evaluate_speech.py field\manifest.jsonl --output outputs\field-evaluation.json --max-wer 0.10 --max-negation-errors 0 --max-negation-scope-errors 0 --max-hallucinations 0 --min-number-accuracy 0.99 --min-domain-term-recall 0.95 --min-mapping-precision 0.98 --min-mapping-recall 0.95 --min-severity-accuracy 0.95 --min-critical-recall 1 --min-critical-examples 10 --min-clips 100
```

These thresholds are proposed acceptance targets, not measured product claims. A requested metric with no labeled evidence fails closed. The manifest must include noisy and quiet recordings, silence/wind/engine-only negatives, component vocabulary, numbers, positive conditions and faults. Review each device/noise subgroup; strong aggregate performance can hide a failing phone or environment.

The suite of curated text cases proves regression behavior, not physical phone recording or image defect recall. Synthetic speech/image end-to-end tests prove that the configured providers and evidence pipeline work together, not real-site model accuracy. Keep a held-out test set that has not been used for prompt or model tuning.

## Release boundary

This is still one authenticated site and one active server process, backed by SQLite and local evidence storage. The changes make workload bounded and measurable; they do not add distributed GPU workers, PostgreSQL, object storage, individual role-based accounts, tenant isolation or high availability. Fleet-scale rollout requires those components and measured field acceptance. Do not describe this release as certified safety automation or claim an accuracy percentage from unit tests.

The source example configuration now contains a placeholder instead of a credential. Private runtime configuration was left intact. Rotate any credential previously included in shared source before a commercial launch.
