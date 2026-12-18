#!/usr/bin/env python3
"""Sync offline JS global bundles from canonical JSON files.

Keeps file:// execution working without a local web server:
  - sources.json         -> sources.js         (window.BIBLE_SOURCES)
  - packs/built-in.json  -> packs/built-in.js  (window.BIBLE_PACKS)
  - 검수대상-목록.json    -> review-queue.js    (window.BIBLE_REVIEW_QUEUE)
"""

from __future__ import annotations

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def sync_file(json_path: Path, js_path: Path, var_name: str, compact: bool = False) -> int:
    data = json.loads(json_path.read_text(encoding="utf-8"))
    if compact:
        serialized = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    else:
        serialized = json.dumps(data, ensure_ascii=False, indent=2)
    js_path.write_text(f"window.{var_name} = {serialized};\n", encoding="utf-8")
    return len(data) if isinstance(data, list) else 1


def main() -> None:
    c_sources = sync_file(ROOT / "sources.json", ROOT / "sources.js", "BIBLE_SOURCES", compact=False)
    c_builtin = sync_file(
        ROOT / "packs" / "built-in.json",
        ROOT / "packs" / "built-in.js",
        "BIBLE_PACKS",
        compact=True,
    )
    c_review = sync_file(
        ROOT / "검수대상-목록.json",
        ROOT / "review-queue.js",
        "BIBLE_REVIEW_QUEUE",
        compact=True,
    )
    print(f"Synced sources.js ({c_sources} posts)")
    print(f"Synced packs/built-in.js ({c_builtin} sets)")
    print(f"Synced review-queue.js ({c_review} holdback items)")


if __name__ == "__main__":
    main()
