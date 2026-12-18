#!/usr/bin/env python3
"""Generate structured 151-post manifest integrating:
  - sources.json (151 posts with site category)
  - packs/built-in.json (58 auto-extracted HWP sets, 2,900 questions, verified=false)
  - 검수대상-목록.json (93 held-back items needing PDF/multi-answer/error QA)

Never fabricates questions or auto-promotes verified status.
Outputs:
  - pipeline/source-manifest.json
  - pipeline/source-manifest.csv
"""

from __future__ import annotations

import csv
import json
import re
from collections import Counter
from pathlib import Path
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parent.parent
SOURCES_PATH = ROOT / "sources.json"
BUILTIN_PATH = ROOT / "packs" / "built-in.json"
REVIEW_LIST_PATH = ROOT / "검수대상-목록.json"
PIPELINE_DIR = ROOT / "pipeline"
MANIFEST_JSON = PIPELINE_DIR / "source-manifest.json"
MANIFEST_CSV = PIPELINE_DIR / "source-manifest.csv"


def parse_url_meta(url: str) -> dict[str, str]:
    qs = parse_qs(urlparse(url).query)
    return {
        "boardSeq": qs.get("board_seq", [""])[0],
        "boardSubSeq": qs.get("board_sub_seq", [""])[0],
        "postSeq": qs.get("seq", [""])[0],
    }


def extract_year(title: str) -> int | None:
    m = re.search(r"(20\d{2})", title)
    return int(m.group(1)) if m else None


def extract_revision(title: str) -> str:
    m = re.search(r"((?:\d{4}\s*)?수정(?:\s*\d{4})?)", title)
    return m.group(1).strip() if m else ""


def classify_queue(category: str, ext: str, reason: object, in_builtin: bool) -> str:
    if in_builtin:
        return "P1_verify_extracted"
    if ext == "pdf":
        return "Q3_2022_pdf_2col"
    if category == "성경고사예상문제":
        return "Q4_expected_and_study_banks"
    if isinstance(reason, dict):
        err_cnt = int(reason.get("error", 0))
        if err_cnt <= 5:
            return "Q1_past_hwp_minor_errors"
        return "Q2_past_hwp_major_errors"
    return "Q5_other_manual_review"


def build_manifest() -> dict:
    sources = json.loads(SOURCES_PATH.read_text(encoding="utf-8"))
    builtin = json.loads(BUILTIN_PATH.read_text(encoding="utf-8")) if BUILTIN_PATH.exists() else []
    review_list = json.loads(REVIEW_LIST_PATH.read_text(encoding="utf-8")) if REVIEW_LIST_PATH.exists() else []

    builtin_by_url = {p["sourceUrl"]: p for p in builtin if p.get("sourceUrl")}
    review_by_url = {r["url"]: r for r in review_list if r.get("url")}

    entries: list[dict] = []
    queue_counts: Counter[str] = Counter()
    category_counts: Counter[str] = Counter()
    ext_counts: Counter[str] = Counter()
    year_extracted: Counter[str] = Counter()
    year_holdback: Counter[str] = Counter()

    for idx, item in enumerate(sources, start=1):
        title = str(item.get("title", "")).strip()
        url = str(item.get("url", "")).strip()
        category = str(item.get("category", "")).strip()
        url_meta = parse_url_meta(url)
        year = extract_year(title)
        revision = extract_revision(title)

        bp = builtin_by_url.get(url)
        rv = review_by_url.get(url)

        if bp:
            source_file = str(bp.get("sourceFile", ""))
            original_filename = str(bp.get("originalFilename", ""))
            ext = source_file.rsplit(".", 1)[-1].lower() if "." in source_file else ""
            extraction_status = "auto_extracted_unverified"
            qa_status = "verified" if bp.get("verified") is True else "pending_human_qa"
            pack_id = bp.get("id", "")
            question_count = len(bp.get("questions", []))
            error_count = 0
            warn_count = 0
            fmt_label = ext.upper() if ext else "원본"
            reason_summary = f"{fmt_label} 자동 추출 구조 검사 통과 (원본 대조 검수 전, verified=false)"
            queue = classify_queue(category, ext, None, True)
            year_extracted[str(year)] += 1
        elif rv:
            source_file = str(rv.get("source", ""))
            original_filename = ""
            ext = source_file.rsplit(".", 1)[-1].lower() if "." in source_file else ""
            extraction_status = "held_for_review"
            qa_status = "blocked_needs_manual_extraction"
            pack_id = ""
            question_count = 0
            reason = rv.get("reason")
            if isinstance(reason, dict):
                error_count = int(reason.get("error", 0))
                warn_count = int(reason.get("warn", 0))
                reason_summary = f"자동 추출 보류 (오류 {error_count}건, 경고 {warn_count}건)"
            else:
                error_count = None
                warn_count = None
                reason_summary = str(reason or "별도 변환 및 검수 필요")
            queue = classify_queue(category, ext, reason, False)
            year_holdback[str(year)] += 1
        else:
            source_file = ""
            original_filename = ""
            ext = ""
            extraction_status = "unclassified"
            qa_status = "not_started"
            pack_id = ""
            question_count = 0
            error_count = None
            warn_count = None
            reason_summary = "미분류"
            queue = "Q5_other_manual_review"
            year_holdback[str(year)] += 1

        notes: list[str] = []
        if revision:
            notes.append(f"수정본 표기({revision})")
        if year == 2026 and "초등부" in title and category == "전국대회문제":
            notes.append("2026 초등부 1~3은 파일 표시상 초등학교 4~6학년")
        if ext == "pdf":
            notes.append("PDF 2단 배치 보존 변환 및 페이지 PNG 대조 필요")
        if category == "성경고사예상문제":
            notes.append("복수정답·정답없음/제외문항·배점 정책 확인 필요")

        queue_counts[queue] += 1
        category_counts[category or "미지정"] += 1
        ext_counts[ext or "unknown"] += 1

        entries.append(
            {
                "catalogIndex": idx,
                "postSeq": url_meta["postSeq"],
                "boardSubSeq": url_meta["boardSubSeq"],
                "year": year,
                "category": category,
                "revision": revision,
                "title": title,
                "url": url,
                "acquisitionStatus": "acquired_external_archive",
                "archiveRef": "성경고사_원본자료_2019-2026.zip",
                "sourceFile": source_file,
                "originalFilename": original_filename,
                "fileFormat": ext,
                "extractionStatus": extraction_status,
                "reviewQueue": queue,
                "packId": pack_id,
                "questionCount": question_count,
                "verified": bool(bp.get("verified", False)) if bp else False,
                "qaStatus": qa_status,
                "autoCheckErrors": error_count,
                "autoCheckWarns": warn_count,
                "reasonSummary": reason_summary,
                "notes": "; ".join(notes),
            }
        )

    verified_count = sum(1 for e in entries if e["verified"] is True)
    total_extracted_questions = sum(e["questionCount"] for e in entries)

    manifest = {
        "schemaVersion": 2,
        "sourceCatalog": "sources.json",
        "builtInPacks": "packs/built-in.json",
        "reviewHoldbackList": "검수대상-목록.json",
        "externalOriginalArchive": "성경고사_원본자료_2019-2026.zip (별도 보관)",
        "totalPosts": len(entries),
        "acquiredCount": len(entries),
        "autoExtractedSetCount": len(builtin),
        "autoExtractedQuestionCount": total_extracted_questions,
        "holdbackCount": len(review_list),
        "verifiedSetCount": verified_count,
        "summary": {
            "byCategory": dict(sorted(category_counts.items())),
            "byReviewQueue": dict(sorted(queue_counts.items())),
            "byFileFormat": dict(sorted(ext_counts.items())),
            "extractedByYear": dict(sorted(year_extracted.items(), reverse=True)),
            "holdbackByYear": dict(sorted(year_holdback.items(), reverse=True)),
        },
        "entries": entries,
    }
    return manifest


def write_outputs(manifest: dict) -> None:
    PIPELINE_DIR.mkdir(parents=True, exist_ok=True)
    MANIFEST_JSON.write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )

    fieldnames = [
        "catalogIndex",
        "year",
        "category",
        "boardSubSeq",
        "postSeq",
        "sourceFile",
        "originalFilename",
        "fileFormat",
        "extractionStatus",
        "reviewQueue",
        "packId",
        "questionCount",
        "verified",
        "qaStatus",
        "autoCheckErrors",
        "autoCheckWarns",
        "reasonSummary",
        "notes",
        "title",
        "url",
    ]
    with MANIFEST_CSV.open("w", encoding="utf-8-sig", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames)
        writer.writeheader()
        for entry in manifest["entries"]:
            writer.writerow({k: entry.get(k, "") for k in fieldnames})


def main() -> None:
    manifest = build_manifest()
    write_outputs(manifest)
    print(f"Generated {MANIFEST_JSON} ({manifest['totalPosts']} posts)")
    print(f"Generated {MANIFEST_CSV}")
    print(
        f"Auto-extracted: {manifest['autoExtractedSetCount']} sets "
        f"({manifest['autoExtractedQuestionCount']} questions, verified={manifest['verifiedSetCount']})"
    )
    print(f"Holdback for QA: {manifest['holdbackCount']} items")
    print("Queue breakdown:", manifest["summary"]["byReviewQueue"])


if __name__ == "__main__":
    main()
