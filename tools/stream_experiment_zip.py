#!/usr/bin/env python3
from __future__ import annotations

import json
import os
import sys
import zipfile
from pathlib import Path


def safe_arcname(data_class: str, relative: str) -> str:
    if data_class not in {"raw", "processed", "results"}:
        raise ValueError("bad_data_class")
    p = Path(str(relative or "").replace("\\", "/"))
    if p.is_absolute() or not p.parts or ".." in p.parts:
        raise ValueError("bad_relative_path")
    return data_class + "/" + p.as_posix()


def main() -> None:
    payload = json.load(sys.stdin)
    files = payload.get("files")
    if not isinstance(files, list):
        raise ValueError("files_required")
    if len(files) > 200000:
        raise ValueError("too_many_files")

    manifest = payload.get("manifest")
    with zipfile.ZipFile(
        sys.stdout.buffer,
        mode="w",
        compression=zipfile.ZIP_STORED,
        allowZip64=True,
    ) as archive:
        archive.writestr(
            "manifest.json",
            json.dumps(manifest or {}, ensure_ascii=False, indent=2, sort_keys=True) + "\n",
        )
        seen = {"manifest.json"}
        for item in files:
            if not isinstance(item, dict):
                raise ValueError("bad_file_entry")
            source = Path(str(item.get("path") or ""))
            if source.is_symlink() or not source.is_file():
                raise ValueError("source_file_invalid")
            arcname = safe_arcname(str(item.get("class") or ""), str(item.get("relative_path") or ""))
            if arcname in seen:
                raise ValueError("duplicate_archive_path")
            seen.add(arcname)
            archive.write(source, arcname=arcname)


if __name__ == "__main__":
    main()
