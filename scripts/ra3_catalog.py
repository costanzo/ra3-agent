"""Shared source manifest for the RA3 XML importers."""

import json
from pathlib import Path
import re
import shutil
import subprocess


DATA_DIR = Path(__file__).resolve().parents[1] / "game-data"


def load_manifest(xml_root=None):
    manifest = json.loads((DATA_DIR / "manifest.json").read_text(encoding="utf-8"))
    if manifest["schemaVersion"] != 1 or manifest["gameVersion"] != "steam_tuc_112":
        raise ValueError("Unsupported game-data manifest version")
    revision = manifest["sourceRevision"]
    if not re.fullmatch(r"[a-f0-9]{40}", revision):
        raise ValueError("Invalid sourceRevision in game-data manifest")
    # A misplaced destination could overwrite a hand-maintained catalog.
    # Check the pinned paths without adding a JSON Schema dependency to Python.
    schema = json.loads((DATA_DIR / "schemas/manifest.schema.json").read_bytes())
    paths = schema["properties"]["catalog"]["properties"]
    if manifest["catalog"] != {name: spec["const"] for name, spec in paths.items()}:
        raise ValueError("Catalog paths do not match the manifest schema")

    # Extracted XML archives have no Git metadata. A checkout can also be
    # checked against the pinned revision before any output is written.
    if xml_root is not None:
        git_dir = Path(xml_root).resolve().parent.parent / ".git"
        if git_dir.exists() and shutil.which("git"):
            actual = subprocess.check_output(
                ["git", "--git-dir", str(git_dir), "rev-parse", "HEAD"], text=True
            ).strip()
            if actual != revision:
                raise ValueError(f"XML revision {actual} does not match sourceRevision {revision}")
    return manifest


def catalog_path(manifest, name):
    path = manifest["catalog"][name]
    if not re.fullmatch(r"catalog/[a-zA-Z0-9_-]+\.json", path):
        raise ValueError(f"Invalid catalog path for {name}: {path}")
    return DATA_DIR / path


def write_catalog(manifest, contents, check=False):
    # Resolve every destination before writing the first file.
    outputs = {catalog_path(manifest, name): content for name, content in contents.items()}
    if check:
        stale = [str(path) for path, text in outputs.items()
                 if not path.is_file() or path.read_text(encoding="utf-8") != text]
        if stale:
            raise SystemExit("Stale catalog files: " + ", ".join(stale))
        return
    for path, text in outputs.items():
        path.write_text(text, encoding="utf-8", newline="\n")
