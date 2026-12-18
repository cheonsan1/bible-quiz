#!/usr/bin/env python3
"""Create an empty, unverified draft JSON pack skeleton from sources.json.

Never fabricates questions or answers. Pre-populates provenance fields (title,
URL, postSeq, revision, answer post metadata) directly from sources.json so
human transcribers/reviewers avoid copy-paste mistakes.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parent.parent
SOURCES_PATH = ROOT / "sources.json"


def load_sources_by_seq() -> dict[str, dict]:
    items = json.loads(SOURCES_PATH.read_text(encoding="utf-8"))
    by_seq: dict[str, dict] = {}
    for item in items:
        qs = parse_qs(urlparse(item["url"]).query)
        seq = qs.get("seq", [""])[0]
        if seq:
            by_seq[seq] = {
                "title": item["title"],
                "url": item["url"],
                "boardSubSeq": qs.get("board_sub_seq", [""])[0],
                "postSeq": seq,
            }
    return by_seq


def slugify_department(dept: str) -> str:
    mapping = [
        ("유초등부", "yuchodeung"),
        ("유년부", "youth"),
        ("초등부", "elem"),
        ("중등부", "middle"),
        ("고등부", "high"),
        ("청소년", "teen"),
        ("장년부", "adult"),
        ("장년", "adult"),
    ]
    out = dept.strip()
    for ko, en in mapping:
        out = out.replace(ko, en)
    out = re.sub(r"학년", "", out)
    out = re.sub(r"[^a-zA-Z0-9]+", "-", out).strip("-").lower()
    return out or "dept"


def extract_year(title: str) -> int:
    m = re.search(r"(20\d{2})", title)
    if not m:
        raise ValueError(f"제목에서 연도를 찾을 수 없습니다: {title}")
    return int(m.group(1))


def extract_revision(title: str) -> str:
    m = re.search(r"((?:\d{4}\s*)?수정(?:\s*\d{4})?)", title)
    return m.group(1).strip() if m else ""


def infer_kind(title: str) -> str:
    if "예상문제" in title:
        return "expected"
    return "past"


def main() -> int:
    parser = argparse.ArgumentParser(
        description="sources.json 게시물 번호(seq)로 빈 초안 문항 세트 JSON을 생성합니다."
    )
    parser.add_argument("--seq", required=True, help="원본 문제 게시물의 seq 번호")
    parser.add_argument("--answer-seq", default="", help="대응하는 정답지 게시물의 seq 번호 (선택)")
    parser.add_argument("--department", required=True, help="원본 표기 그대로의 부서·학년 (예: '유년부 1')")
    parser.add_argument("--kind", choices=["past", "expected"], default=None, help="강제 지정할 종류 (기본: 제목에서 판별)")
    parser.add_argument("--title", default="", help="세트 표시 제목 (기본: 원본 게시물 제목 + 부서)")
    parser.add_argument("--out", required=True, help="저장할 초안 JSON 파일 경로")
    args = parser.parse_args()

    by_seq = load_sources_by_seq()
    if args.seq not in by_seq:
        print(f"오류: sources.json에서 seq={args.seq} 게시물을 찾을 수 없습니다.", file=sys.stderr)
        return 1

    src = by_seq[args.seq]
    ans = None
    if args.answer_seq:
        if args.answer_seq not in by_seq:
            print(f"오류: sources.json에서 answer-seq={args.answer_seq} 게시물을 찾을 수 없습니다.", file=sys.stderr)
            return 1
        ans = by_seq[args.answer_seq]

    year = extract_year(src["title"])
    kind = args.kind or infer_kind(src["title"])
    revision = extract_revision(src["title"])
    dept_slug = slugify_department(args.department)
    pack_id = f"{year}-{kind}-{dept_slug}-seq{src['postSeq']}"
    title = args.title.strip() or f"{year}년 {'예상문제' if kind == 'expected' else '기출문제'} · {args.department}"

    answer_key_status = "separate_post" if ans else ("not_found_in_catalog" if year == 2021 else "pending_check")

    draft = {
        "schemaVersion": 2,
        "id": pack_id,
        "year": year,
        "kind": kind,
        "department": args.department.strip(),
        "title": title,
        "verified": False,
        "status": "draft",
        "sourceUrl": src["url"],
        "source": {
            "postTitle": src["title"],
            "postUrl": src["url"],
            "boardSubSeq": src["boardSubSeq"],
            "postSeq": src["postSeq"],
            "revision": revision,
            "fileName": "",
            "fileFormat": "unknown",
            "fileSha256": "",
            "answerPostTitle": ans["title"] if ans else "",
            "answerPostUrl": ans["url"] if ans else "",
            "answerPostSeq": ans["postSeq"] if ans else "",
            "answerFileName": "",
            "answerFileSha256": "",
            "answerKeyStatus": answer_key_status,
        },
        "review": {
            "reviewedBy": "",
            "reviewedAt": "",
            "notes": "원본 HWP/PDF 확보 및 전 문항 대조 후 verified=true로 승격하세요.",
            "checklist": {
                "promptMatchesOriginal": False,
                "choicesMatchOriginal": False,
                "answerMatchesKey": False,
                "scriptureVerified": False,
                "formattingChecked": False,
            },
        },
        "questions": [],
    }

    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(draft, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"초안 뼈대 생성 완료: {out_path}")
    print("안내: questions 배열은 의도적으로 비어 있습니다. 실제 원본 파일 확보 후 변환·대조해 채우세요.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
