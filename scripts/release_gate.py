"""Repeatable release validation; production requires a labeled field manifest."""

import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import shutil
import subprocess
import sys


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--production", action="store_true")
    parser.add_argument("--field-manifest", type=Path)
    parser.add_argument("--real-models", action="store_true")
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    output = args.output_dir.resolve()
    output.mkdir(parents=True, exist_ok=True)
    node = shutil.which("node")
    commands = [
        (
            "python-regressions",
            [
                sys.executable,
                "-m",
                "unittest",
                "discover",
                "-s",
                "tests",
                "-p",
                "test_*.py",
            ],
        ),
        (
            "browser-regressions",
            [
                node,
                "--test",
                *[
                    str(path.relative_to(root))
                    for path in sorted((root / "tests").glob("*.test.mjs"))
                ],
            ],
        ),
        (
            "core-accuracy",
            [
                sys.executable,
                "scripts/evaluate_core.py",
                "--output",
                str(output / "core-accuracy.json"),
            ],
        ),
        (
            "load-backpressure",
            [
                sys.executable,
                "scripts/load_test.py",
                "--output",
                str(output / "load-test.json"),
            ],
        ),
    ]
    if args.field_manifest:
        commands.append(
            (
                "field-accuracy",
                [
                    sys.executable,
                    "scripts/evaluate_speech.py",
                    str(args.field_manifest.resolve()),
                    "--output",
                    str(output / "field-accuracy.json"),
                    "--max-wer",
                    ".10",
                    "--max-negation-errors",
                    "0",
                    "--max-negation-scope-errors",
                    "0",
                    "--max-hallucinations",
                    "0",
                    "--min-number-accuracy",
                    ".99",
                    "--min-domain-term-recall",
                    ".95",
                    "--min-mapping-precision",
                    ".98",
                    "--min-mapping-recall",
                    ".95",
                    "--min-severity-accuracy",
                    ".95",
                    "--min-critical-recall",
                    "1",
                    "--min-critical-examples",
                    "10",
                    "--min-clips",
                    "100",
                ],
            )
        )
    if args.production:
        commands.append(
            (
                "production-preflight",
                [sys.executable, "scripts/preflight.py", "--production"],
            )
        )
    if args.real_models:
        for machine in ("car-demo", "motorcycle-demo"):
            commands.append(
                (
                    f"real-{machine}",
                    [
                        sys.executable,
                        "scripts/full_system_test.py",
                        "--machine",
                        machine,
                        "--output-dir",
                        str(output / machine),
                    ],
                )
            )
    results = []
    if args.production and not args.field_manifest:
        results.append(
            {
                "name": "field-accuracy",
                "passed": False,
                "reason": "Production release needs a human-labeled field manifest; synthetic/unit tests cannot establish field accuracy.",
            }
        )
    for name, command in commands:
        if not command[0]:
            results.append(
                {
                    "name": name,
                    "passed": False,
                    "reason": "Node.js is required for browser regression tests.",
                }
            )
            continue
        try:
            completed = subprocess.run(
                command,
                cwd=root,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=900,
            )
            (output / f"{name}.log").write_text(
                completed.stdout + completed.stderr, encoding="utf-8"
            )
            results.append(
                {
                    "name": name,
                    "passed": completed.returncode == 0,
                    "exitCode": completed.returncode,
                }
            )
        except (OSError, subprocess.TimeoutExpired) as error:
            results.append({"name": name, "passed": False, "reason": str(error)})
    result = {
        "status": "PASS" if all(row["passed"] for row in results) else "FAIL",
        "completedAt": datetime.now(timezone.utc).isoformat(),
        "production": args.production,
        "checks": results,
        "scope": "Passing development gates is not commercial or safety certification.",
    }
    (output / "release-gate.json").write_text(
        json.dumps(result, indent=2), encoding="utf-8"
    )
    print(json.dumps(result, indent=2))
    return result["status"] != "PASS"


if __name__ == "__main__":
    raise SystemExit(main())
