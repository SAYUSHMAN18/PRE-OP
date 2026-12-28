"""Create and verify a portable, integrity-manifested runtime backup."""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import APP_VERSION, SessionStore, runtime_root  # noqa: E402


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def create_backup(destination=None):
    root = runtime_root()
    data = root / "data"
    data.mkdir(parents=True, exist_ok=True)
    output_dir = Path(destination or root / "backups")
    output_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S.%fZ")
    target = output_dir / f"preop-backup-{stamp}.zip"
    with tempfile.TemporaryDirectory() as temporary:
        snapshot = Path(temporary) / "inspections.sqlite3"
        source = sqlite3.connect(data / "inspections.sqlite3", timeout=10)
        copy = sqlite3.connect(snapshot)
        try:
            source.backup(copy)
        finally:
            copy.close()
            source.close()
        files = {"data/inspections.sqlite3": snapshot.read_bytes()}
        videos = data / "videos"
        if videos.exists():
            for path in sorted(videos.rglob("*")):
                if path.is_file() and not path.is_symlink():
                    files[path.relative_to(root).as_posix()] = path.read_bytes()
        store = SessionStore(data)
        manifest = {
            "format": 1,
            "appVersion": APP_VERSION,
            "createdAt": datetime.now(timezone.utc).isoformat(),
            "audit": store.verify_audit(),
            "files": {name: digest(raw) for name, raw in files.items()},
        }
        with zipfile.ZipFile(
            target, "x", zipfile.ZIP_DEFLATED, compresslevel=6
        ) as archive:
            for name, raw in files.items():
                archive.writestr(name, raw)
            archive.writestr(
                "manifest.json",
                json.dumps(manifest, indent=2, sort_keys=True).encode(),
            )
    verify_backup(target)
    return target


def verify_backup(path):
    path = Path(path)
    with zipfile.ZipFile(path) as archive:
        manifest = json.loads(archive.read("manifest.json"))
        if manifest.get("format") != 1 or not isinstance(manifest.get("files"), dict):
            raise RuntimeError("Unsupported backup manifest.")
        names = set(archive.namelist())
        expected = set(manifest["files"]) | {"manifest.json"}
        if names != expected:
            raise RuntimeError("Backup contains unexpected or missing files.")
        for name, expected_hash in manifest["files"].items():
            if digest(archive.read(name)) != expected_hash:
                raise RuntimeError(f"Backup hash mismatch: {name}")
    return manifest


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--destination", help="Backup output directory")
    parser.add_argument("--verify", help="Verify an existing backup instead")
    args = parser.parse_args()
    if args.verify:
        manifest = verify_backup(args.verify)
        print(json.dumps({"valid": True, "manifest": manifest}, indent=2))
    else:
        path = create_backup(args.destination)
        print(json.dumps({"created": str(path), "verified": True}, indent=2))


if __name__ == "__main__":
    main()
