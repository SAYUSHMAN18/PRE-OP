"""Offline evaluation of labeled inspection clips. Never edits inspection records.

Manifest JSONL: id, audio (relative path), reference, machineId, expectedMappings
([{itemId, outcome}]), optional domainTerms, device, noise.
With --predictions, consume JSONL id/text/mappings instead of running inference.
"""

import argparse
from collections import Counter
import json
from pathlib import Path
import re
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

NEGATIONS = {
    "no",
    "not",
    "never",
    "without",
    "cannot",
    "can't",
    "isn't",
    "doesn't",
    "don't",
    "wasn't",
    "weren't",
    "won't",
}


def tokens(text):
    return re.findall(
        r"\d+(?:\.\d+)?|[^\W\d_]+(?:'[^\W\d_]+)?", text.casefold().replace("’", "'")
    )


def distance(reference, hypothesis):
    previous = list(range(len(hypothesis) + 1))
    for i, expected in enumerate(reference, 1):
        current = [i]
        for j, actual in enumerate(hypothesis, 1):
            current.append(
                min(
                    current[-1] + 1,
                    previous[j] + 1,
                    previous[j - 1] + (expected != actual),
                )
            )
        previous = current
    return previous[-1]


def score(rows):
    errors = words = neg_errors = neg_count = number_clips = number_matches = 0
    silence_clips = hallucinations = term_count = term_hits = tp = fp = fn = 0
    neg_scope_errors = critical_examples = critical_matches = severity_examples = (
        severity_matches
    ) = 0
    for row in rows:
        expected, actual = tokens(row["reference"]), tokens(row.get("text", ""))
        errors += distance(expected, actual)
        words += len(expected)
        a = [w for w in expected if w in NEGATIONS]
        b = [w for w in actual if w in NEGATIONS]
        neg_errors += distance(a, b)
        neg_count += len(a)
        # Counting 'no' alone misses moving it from one component to another.
        scope = lambda sequence: [
            (word, tuple(sequence[index + 1 : index + 4]))
            for index, word in enumerate(sequence)
            if word in NEGATIONS
        ]
        neg_scope_errors += distance(scope(expected), scope(actual))
        a = [w for w in expected if w[0].isdigit()]
        b = [w for w in actual if w[0].isdigit()]
        if a or b:
            number_clips += 1
            number_matches += a == b
        if not expected:
            silence_clips += 1
            hallucinations += bool(actual)
        for term in row.get("domainTerms", []):
            term_tokens = tokens(term)
            if not term_tokens:
                continue
            width = len(term_tokens)
            occurrences = lambda sequence: sum(
                sequence[i : i + width] == term_tokens
                for i in range(len(sequence) - width + 1)
            )
            n = occurrences(expected)
            term_count += n
            term_hits += min(n, occurrences(actual))
        if "expectedMappings" in row:
            key = lambda mapping: (mapping.get("itemId"), mapping.get("outcome"))
            expected_mapping = Counter(
                key(m) for m in row["expectedMappings"] if m.get("itemId")
            )
            actual_mapping = Counter(
                key(m) for m in row.get("mappings", []) if m.get("itemId")
            )
            tp += sum((expected_mapping & actual_mapping).values())
            fp += sum((actual_mapping - expected_mapping).values())
            fn += sum((expected_mapping - actual_mapping).values())
            for mapping in row["expectedMappings"]:
                if mapping.get("severity") not in {
                    "minor",
                    "moderate",
                    "major",
                    "critical",
                }:
                    continue
                severity_examples += 1
                matches = [
                    actual
                    for actual in row.get("mappings", [])
                    if actual.get("itemId") == mapping.get("itemId")
                    and actual.get("outcome") == mapping.get("outcome")
                ]
                matched = any(
                    actual.get("severity") == mapping["severity"] for actual in matches
                )
                severity_matches += matched
                if mapping["severity"] == "critical":
                    critical_examples += 1
                    critical_matches += matched
    ratio = lambda a, b: round(a / b, 4) if b else None
    return {
        "clips": len(rows),
        "wordErrors": errors,
        "referenceWords": words,
        "wer": ratio(errors, words),
        "negationErrors": neg_errors,
        "negationErrorRate": ratio(neg_errors, neg_count),
        "negationScopeErrors": neg_scope_errors,
        "numberSequenceAccuracy": ratio(number_matches, number_clips),
        "domainTermRecall": ratio(term_hits, term_count),
        "nonSpeechClips": silence_clips,
        "hallucinatingNonSpeechClips": hallucinations,
        "hallucinationRate": ratio(hallucinations, silence_clips),
        "mappingTruePositives": tp,
        "mappingFalsePositives": fp,
        "mappingFalseNegatives": fn,
        "mappingPrecision": ratio(tp, tp + fp),
        "mappingRecall": ratio(tp, tp + fn),
        "severityExamples": severity_examples,
        "severityAccuracy": ratio(severity_matches, severity_examples),
        "criticalExamples": critical_examples,
        "criticalFaultRecall": ratio(critical_matches, critical_examples),
    }


def jsonl(path):
    return [
        json.loads(line)
        for line in path.read_text(encoding="utf-8-sig").splitlines()
        if line.strip()
    ]


def gate_failures(metrics, thresholds):
    """Missing evidence for a requested metric fails closed instead of passing."""
    failures = []
    for key, (threshold, minimum) in thresholds.items():
        if threshold is not None and (
            metrics.get(key) is None
            or (metrics[key] < threshold if minimum else metrics[key] > threshold)
        ):
            failures.append(
                f"{key}={metrics.get(key)} does not meet threshold {threshold}"
            )
    return failures


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--predictions", type=Path)
    parser.add_argument(
        "--prompt", default=None, help="Optional short prompt for a controlled A/B run"
    )
    parser.add_argument("--mapping", choices=["rules", "ai"], default="rules")
    parser.add_argument("--max-wer", type=float)
    parser.add_argument("--max-hallucinations", type=int)
    parser.add_argument("--min-mapping-recall", type=float)
    parser.add_argument("--min-mapping-precision", type=float)
    parser.add_argument("--max-negation-errors", type=int)
    parser.add_argument("--min-number-accuracy", type=float)
    parser.add_argument("--min-domain-term-recall", type=float)
    parser.add_argument("--min-clips", type=int)
    parser.add_argument("--max-negation-scope-errors", type=int)
    parser.add_argument("--min-severity-accuracy", type=float)
    parser.add_argument("--min-critical-recall", type=float)
    parser.add_argument("--min-critical-examples", type=int)
    args = parser.parse_args()
    manifest = jsonl(args.manifest)
    if not manifest:
        parser.error("The manifest must contain labeled clips.")
    if len({r["id"] for r in manifest}) != len(manifest):
        parser.error("Clip ids must be unique.")
    predictions = (
        {r["id"]: r for r in jsonl(args.predictions)} if args.predictions else None
    )
    if predictions is None:
        from app import (
            AppError,
            LocalTranscriber,
            VisionVerifier,
            load_env,
            runtime_root,
        )
        from inspection import route as route_observations
        import os

        runtime = runtime_root()
        load_env(runtime / ".env")
        transcriber = LocalTranscriber(runtime)
        machines = json.loads(
            (Path(__file__).resolve().parents[1] / "checklists.json").read_text(
                encoding="utf-8"
            )
        )["machines"]
        verifier = (
            VisionVerifier(
                os.environ.get("GEMINI_API_KEY", ""), os.environ.get("GEMINI_MODEL", "")
            )
            if args.mapping == "ai"
            else None
        )
    rows = []
    for record in manifest:
        if not isinstance(record.get("reference"), str):
            parser.error(
                "Every clip needs a human reference; use an empty string for non-speech."
            )
        if predictions is not None:
            if record["id"] not in predictions:
                parser.error("Missing prediction for " + record["id"])
            result = predictions[record["id"]]
        else:
            raw = (args.manifest.parent / record["audio"]).read_bytes()
            try:
                result = transcriber.transcribe(raw, "en", prompt=args.prompt)
            except AppError as error:
                result = {"text": "", "error": str(error), **error.details}
            machine = next(m for m in machines if m["id"] == record["machineId"])
            text = result.get("text", "")
            result["mappings"] = (
                verifier.interpret_narration(machine, text)
                if verifier and text
                else route_observations(machine, text)
            )["observations"]
        rows.append(
            {
                **record,
                **{
                    k: v
                    for k, v in result.items()
                    if k
                    not in (
                        "reference",
                        "expectedMappings",
                        "domainTerms",
                        "device",
                        "noise",
                    )
                },
            }
        )
    metrics = score(rows)
    failures = gate_failures(
        metrics,
        {
            "wer": (args.max_wer, False),
            "hallucinatingNonSpeechClips": (args.max_hallucinations, False),
            "mappingRecall": (args.min_mapping_recall, True),
            "mappingPrecision": (args.min_mapping_precision, True),
            "negationErrors": (args.max_negation_errors, False),
            "numberSequenceAccuracy": (args.min_number_accuracy, True),
            "domainTermRecall": (args.min_domain_term_recall, True),
            "clips": (args.min_clips, True),
            "negationScopeErrors": (args.max_negation_scope_errors, False),
            "severityAccuracy": (args.min_severity_accuracy, True),
            "criticalFaultRecall": (args.min_critical_recall, True),
            "criticalExamples": (args.min_critical_examples, True),
        },
    )
    grouped = {
        field: {
            label: score([r for r in rows if r.get(field, "unspecified") == label])
            for label in sorted({r.get(field, "unspecified") for r in rows})
        }
        for field in ("device", "noise")
    }
    output = {
        "metrics": metrics,
        "groups": grouped,
        "gateFailures": failures,
        "rows": rows,
        "mappingBackend": (
            args.mapping if predictions is None else "provided-predictions"
        ),
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(
        json.dumps(output, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    print(json.dumps({"metrics": metrics, "gateFailures": failures}, indent=2))
    return bool(failures)


if __name__ == "__main__":
    raise SystemExit(main())
