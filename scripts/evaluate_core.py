"""Fail-closed, offline regression gate for status, severity and checklist routing."""

import argparse
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import load_checklists, APP_VERSION
from inspection import assess, route, VERSION


def evaluate(manifest, root):
    _, machines = load_checklists(root)
    by_id = {machine["id"]: machine for machine in machines}
    rows = []
    for case in manifest["cases"]:
        if "items" in case:
            actual = [
                row["itemId"]
                for row in route(by_id[case["machineId"]], case["text"])["observations"]
            ]
            expected = case["items"]
        else:
            result = assess(case["text"])
            actual = {
                key: result["disposition" if key == "status" else key]
                for key in ("status", "severity")
                if key in case
            }
            expected = {key: case[key] for key in ("status", "severity") if key in case}
        rows.append(
            {
                "text": case["text"],
                "category": case["category"],
                "expected": expected,
                "actual": actual,
                "passed": actual == expected,
            }
        )
    failed = [row for row in rows if not row["passed"]]
    return {
        "suiteVersion": manifest["version"],
        "appVersion": APP_VERSION,
        "routingVersion": VERSION,
        "cases": len(rows),
        "passed": len(rows) - len(failed),
        "failed": len(failed),
        "status": "PASS" if not failed else "FAIL",
        "scope": "Curated deterministic regression only; not a field ASR or image accuracy estimate.",
        "failures": failed,
        "rows": rows,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    root = Path(__file__).resolve().parents[1]
    parser.add_argument(
        "--manifest", type=Path, default=root / "tests/fixtures/core_accuracy.json"
    )
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    result = evaluate(json.loads(args.manifest.read_text(encoding="utf-8-sig")), root)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, indent=2), encoding="utf-8")
    print(
        json.dumps(
            {
                key: result[key]
                for key in ("status", "cases", "passed", "failed", "failures")
            },
            indent=2,
        )
    )
    return result["failed"] > 0


if __name__ == "__main__":
    raise SystemExit(main())
