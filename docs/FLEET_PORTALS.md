# Machine-specific fleet portals

Release 1.2.0 adds separate source-backed inspection experiences for the two configured loaders. The recording, speech, vision, evidence, persistence, and reporting services remain shared; the checklist vocabulary, capture guidance, coverage model, visual identity, and source provenance are bound to the exact machine ID.

## Caterpillar 966 M

- Direct URL: `/inspect/cat-966m`
- Asset: `100-019370`
- Source: `PREOP-1.pdf`
- Site: Nucor Steel - Darlington, SC, U.S.A.
- Visual system: CAT black and yellow
- Continuous coverage: shift record; isolation and access; 966 M workgroup and exterior; CAT service points; 966 M operator station; 966 M running checks; CAT shutdown and closeout
- Exclusive form fields include Scale System, Locks/Emergency Shut Down, Brakes & Parking Brake, and Lower Work Equipment to Ground.

## Komatsu WA500-7

- Direct URL: `/inspect/komatsu-wa500`
- Asset: `100-013702`
- Source: `PREOP-2.pdf`
- Site: Nucor Steel - Norfolk, NE, U.S.A.
- Visual system: Komatsu blue and cyan
- Continuous coverage: shift record; isolation and access; WA500-7 guards and underbody; WA500-7 workgroup and exterior; Komatsu service points; WA500-7 cab and running checks; Komatsu shutdown and closeout
- Exclusive form fields include Steps/Ladders/Platforms/Handrails, secured belly pans, fire wrapping protection, and the WA500 brake layout.

## Operator flow

1. Scan the machine QR, which opens the exact machine URL.
2. Review the seven machine-specific coverage zones. They are guidance, not forced steps.
3. Start one continuous recording. Video, microphone audio, live dictation, and automatic still capture remain active until the operator stops.
4. Speak the side, component, observed condition, location, and any number or uncertainty. Add snapshots whenever a view matters; there is no four-photo cap.
5. Run AI review. Speech statements and independent visual findings map only to the selected machine's 67 source-form fields.
6. Open the collapsed exact form to inspect mapped OK, SR, draft, and unknown rows. Confirm reviewed results, then view summary, faults, score, and audit evidence.

## Accuracy boundaries

- The first visual pass does not receive the operator statement.
- Manufacturer, model, inspection-profile ID, source document, section, source label, component vocabulary, criteria, and criticality are sent as model context.
- A Komatsu-only item cannot appear in the CAT coverage profile, and CAT-only items cannot appear in the Komatsu profile.
- Functional checks remain operator attestations. Still images cannot prove braking, steering, shutdown, alarm, or control performance.
- Production release still requires a labeled field dataset for the target phones, accents, noise, lighting, and real loaders.

## Validation

`scripts/release_gate.py` runs Python regressions, browser regressions, curated decision accuracy, and the ASR backpressure/load check. `tests/fleet-profile.test.mjs` also requires every field in both 67-field loader forms to be assigned exactly once to its machine-specific seven-zone coverage profile.
