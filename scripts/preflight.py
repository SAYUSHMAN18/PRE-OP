"""Fail-fast production readiness check for operators and deployment scripts."""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import Application, load_env, production_issues, runtime_root  # noqa: E402


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--production", action="store_true")
    args = parser.parse_args()
    load_env(runtime_root() / ".env")
    if args.production:
        os.environ["PREOP_ENV"] = "production"
    app = Application()
    checks = app.store.ready()
    checks["speechArtifacts"] = getattr(
        app.transcriber, "artifacts_ready", app.transcriber.available
    )()
    issues = production_issues(app)
    result = {
        "ready": not issues and all(checks.values()),
        "checks": checks,
        "configurationIssues": issues,
        "visionConfigured": bool(app.key),
        "transcriptionConfigured": app.transcriber.available(),
        "runtimeDirectory": str(app.runtime_dir),
    }
    print(json.dumps(result, indent=2))
    raise SystemExit(0 if result["ready"] else 1)


if __name__ == "__main__":
    main()
