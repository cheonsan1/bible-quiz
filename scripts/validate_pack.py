#!/usr/bin/env python3
"""Validate Bible quiz pack JSON files and enforce human-QA guardrails.

Supports:
  - Standard single-answer choice & short-answer packs (including 58 built-in HWP sets)
  - Future verified expected-exam packs with multi_any / multi_all / excluded modes
  - 2-column PDF layout metadata & QA flags

Usage:
  python3 scripts/validate_pack.py packs/built-in.json
  python3 scripts/validate_pack.py packs/example.json --strict
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import unicodedata
from pathlib import Path

BLOCKING_FLAGS = {"answer_missing", "ocr_uncertain", "needs_original_check"}
ALLOWED_FLAGS = BLOCKING_FLAGS | {
    "has_table",
    "has_image",
    "has_blank",
    "has_scripture",
    "multi_answer_check",
    "points_check",
    "pdf_column_check",
}
SHA256_RE = re.compile(r"^[a-fA-F0-9]{64}$")


def normalize_short(text: str) -> str:
    return re.sub(r"\s+", "", unicodedata.normalize("NFKC", str(text))).lower()


def validate_pack(pack: object, strict: bool = False) -> tuple[list[str], list[str]]:
    errors: list[str] = []
    warnings: list[str] = []

    if not isinstance(pack, dict):
        return ["세트 루트가 JSON 객체가 아닙니다."], warnings

    pack_id = pack.get("id")
    if not isinstance(pack_id, str) or not pack_id.strip():
        errors.append("id는 비어 있지 않은 문자열이어야 합니다.")

    year = pack.get("year")
    if not isinstance(year, int) or isinstance(year, bool) or not (2019 <= year <= 2099):
        errors.append("year는 2019~2099 범위의 정수여야 합니다.")

    kind = pack.get("kind")
    if kind not in ("past", "expected"):
        errors.append("kind는 'past'(기출문제) 또는 'expected'(예상문제)여야 합니다.")

    department = pack.get("department")
    if not isinstance(department, str) or not department.strip():
        errors.append("department는 비어 있지 않은 문자열이어야 합니다.")

    title = pack.get("title")
    if not isinstance(title, str) or not title.strip():
        errors.append("title은 비어 있지 않은 문자열이어야 합니다.")

    points_policy = pack.get("pointsPolicy", "fixed")
    if points_policy not in ("fixed", "unweighted_practice"):
        errors.append(f"pointsPolicy 값이 올바르지 않습니다: {points_policy!r}")

    verified = bool(pack.get("verified", False))
    status = pack.get("status", "verified" if verified else "draft")
    if status not in ("draft", "in_review", "verified"):
        errors.append(f"status 값이 올바르지 않습니다: {status!r}")
    if verified and status != "verified":
        errors.append("verified=true인 경우 status도 'verified'여야 합니다.")
    if not verified and status == "verified":
        errors.append("status='verified'인 경우 verified도 true여야 합니다.")

    questions = pack.get("questions")
    if not isinstance(questions, list) or len(questions) == 0:
        errors.append("questions는 1개 이상의 문항 배열이어야 합니다.")
        questions = []

    seen_ids: set[str] = set()
    seen_numbers: set[int] = set()
    unverified_q_count = 0

    for idx, q in enumerate(questions, start=1):
        prefix = f"문항 #{idx}"
        if not isinstance(q, dict):
            errors.append(f"{prefix}: 객체 형식이 아닙니다.")
            continue

        qid = q.get("id")
        if not isinstance(qid, str) or not qid.strip():
            errors.append(f"{prefix}: id가 비어 있습니다.")
        elif qid in seen_ids:
            errors.append(f"{prefix}: 중복된 문항 id '{qid}'")
        else:
            seen_ids.add(qid)

        qnum = q.get("number")
        if qnum is not None:
            if not isinstance(qnum, int) or isinstance(qnum, bool) or qnum < 1:
                errors.append(f"{prefix}({qid}): number는 1 이상의 정수여야 합니다.")
            elif qnum in seen_numbers:
                errors.append(f"{prefix}({qid}): 중복된 문항 번호 {qnum}")
            else:
                seen_numbers.add(qnum)

        prompt = q.get("prompt")
        if not isinstance(prompt, str) or not prompt.strip():
            errors.append(f"{prefix}({qid}): prompt가 비어 있습니다.")

        qtype = q.get("type")
        if qtype not in ("choice", "short"):
            errors.append(f"{prefix}({qid}): type은 'choice' 또는 'short'여야 합니다.")

        answer_mode = q.get("answerMode", "single")
        if answer_mode not in ("single", "multi_any", "multi_all", "excluded"):
            errors.append(f"{prefix}({qid}): answerMode가 올바르지 않습니다: {answer_mode!r}")

        points = q.get("points", 1)
        if answer_mode == "excluded":
            if isinstance(points, bool) or not isinstance(points, (int, float)) or points < 0:
                errors.append(f"{prefix}({qid}): 제외 문항의 points는 0 이상이어야 합니다.")
        elif isinstance(points, bool) or not isinstance(points, (int, float)) or points <= 0:
            errors.append(f"{prefix}({qid}): points는 0보다 큰 숫자여야 합니다.")

        if qtype == "choice":
            choices = q.get("choices")
            if not isinstance(choices, list) or len(choices) < 2:
                errors.append(f"{prefix}({qid}): 객관식 choices는 2개 이상이어야 합니다.")
            else:
                if any(not isinstance(c, str) or not c.strip() for c in choices):
                    errors.append(f"{prefix}({qid}): 객관식 보기에 빈 문자열이나 비문자열이 있습니다.")
                norm_choices = [normalize_short(c) for c in choices if isinstance(c, str)]
                if len(set(norm_choices)) != len(norm_choices):
                    warnings.append(f"{prefix}({qid}): 객관식 보기에 중복된 텍스트가 있습니다.")

                if answer_mode == "single":
                    answer = q.get("answer")
                    if (
                        isinstance(answer, bool)
                        or not isinstance(answer, int)
                        or answer < 0
                        or answer >= len(choices)
                    ):
                        errors.append(
                            f"{prefix}({qid}): 객관식 answer는 0..{len(choices)-1} 범위의 정수여야 합니다."
                        )
                elif answer_mode in ("multi_any", "multi_all"):
                    answers = q.get("answers")
                    if (
                        not isinstance(answers, list)
                        or len(answers) < 2
                        or any(
                            isinstance(a, bool) or not isinstance(a, int) or a < 0 or a >= len(choices)
                            for a in answers
                        )
                        or len(set(answers)) != len(answers)
                    ):
                        errors.append(
                            f"{prefix}({qid}): 복수정답({answer_mode}) answers는 중복 없는 0..{len(choices)-1} 정수 2개 이상이어야 합니다."
                        )
                elif answer_mode == "excluded":
                    if not str(q.get("excludedReason") or "").strip():
                        warnings.append(f"{prefix}({qid}): 제외 문항 사유(excludedReason)가 비어 있습니다.")
        elif qtype == "short" and answer_mode != "excluded":
            answers = q.get("answers")
            if not isinstance(answers, list) or len(answers) == 0:
                errors.append(f"{prefix}({qid}): 단답형 answers는 1개 이상의 문자열 배열이어야 합니다.")
            else:
                if any(not isinstance(a, str) or not a.strip() for a in answers):
                    errors.append(f"{prefix}({qid}): 단답형 answers에 빈 문자열이나 비문자열이 있습니다.")
                norm_ans = [normalize_short(a) for a in answers if isinstance(a, str)]
                if len(set(norm_ans)) != len(norm_ans):
                    warnings.append(f"{prefix}({qid}): 단답형 answers에 정규화 후 중복되는 항목이 있습니다.")

        flags = q.get("flags", [])
        if flags is not None:
            if not isinstance(flags, list) or any(not isinstance(fl, str) for fl in flags):
                errors.append(f"{prefix}({qid}): flags는 문자열 배열이어야 합니다.")
            else:
                unknown_flags = set(flags) - ALLOWED_FLAGS
                if unknown_flags:
                    warnings.append(f"{prefix}({qid}): 알 수 없는 flag 포함: {sorted(unknown_flags)}")
                blocking = set(flags) & BLOCKING_FLAGS
                if blocking and (verified or strict):
                    errors.append(
                        f"{prefix}({qid}): 미해결 차단 플래그({', '.join(sorted(blocking))})가 남아 있습니다."
                    )

        if not bool(q.get("verified", False)):
            unverified_q_count += 1

    # Provenance & QA verification checks
    source = pack.get("source") if isinstance(pack.get("source"), dict) else {}
    review = pack.get("review") if isinstance(pack.get("review"), dict) else {}
    source_url = str(source.get("postUrl") or pack.get("sourceUrl") or "").strip()

    if not source_url:
        msg = "원본 게시물 URL(source.postUrl 또는 sourceUrl)이 비어 있습니다."
        if verified or strict:
            errors.append(msg)
        else:
            warnings.append(msg)

    file_sha = str(source.get("fileSha256") or "").strip()
    if file_sha and not SHA256_RE.match(file_sha):
        errors.append("source.fileSha256 형식이 올바른 64자리 16진수가 아닙니다.")
    ans_sha = str(source.get("answerFileSha256") or "").strip()
    if ans_sha and not SHA256_RE.match(ans_sha):
        errors.append("source.answerFileSha256 형식이 올바른 64자리 16진수가 아닙니다.")

    if verified or strict:
        if not verified:
            errors.append("--strict 모드에서는 verified=true 여야 합니다.")
        if unverified_q_count > 0:
            errors.append(
                f"미검증 문항이 {unverified_q_count}건 남아 있어 검증 완료로 인정할 수 없습니다."
            )
        if not file_sha:
            errors.append("검증 완료 세트는 원본 파일 해시(source.fileSha256)가 필수입니다.")
        if not str(review.get("reviewedBy") or "").strip():
            errors.append("검증 완료 세트는 검수자(review.reviewedBy)가 필수입니다.")
        if not str(review.get("reviewedAt") or "").strip():
            errors.append("검증 완료 세트는 검수일시(review.reviewedAt)가 필수입니다.")
        checklist = review.get("checklist") if isinstance(review.get("checklist"), dict) else {}
        required_checks = [
            "promptMatchesOriginal",
            "choicesMatchOriginal",
            "answerMatchesKey",
            "scriptureVerified",
            "formattingChecked",
        ]
        missing_checks = [k for k in required_checks if checklist.get(k) is not True]
        if missing_checks:
            errors.append(f"검수 체크리스트 미완료 항목: {', '.join(missing_checks)}")
    elif unverified_q_count > 0 and questions:
        warnings.append(f"문항 {unverified_q_count}/{len(questions)}건이 아직 개별 검수 전(verified=false)입니다.")

    return errors, warnings


def main() -> int:
    parser = argparse.ArgumentParser(description="성경고사 문항 JSON 세트 유효성 및 검수 가드레일 검사기")
    parser.add_argument("files", nargs="+", help="검사할 JSON 파일 경로")
    parser.add_argument(
        "--strict",
        action="store_true",
        help="검증 완료 승격 기준(전 문항 verified, 원본 SHA-256, 검수자/체크리스트 완료)까지 엄격 검사",
    )
    parser.add_argument(
        "--summary-only",
        action="store_true",
        help="다수 세트 검사 시 요약 결과와 오류만 출력",
    )
    args = parser.parse_args()

    has_error = False
    for file_arg in args.files:
        path = Path(file_arg)
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
        except Exception as exc:
            print(f"[FAIL] {path}: JSON 파싱 오류 - {exc}", file=sys.stderr)
            has_error = True
            continue

        packs = raw if isinstance(raw, list) else [raw]
        pass_cnt = 0
        fail_cnt = 0
        total_q = 0

        for idx, pack in enumerate(packs, start=1):
            label = f"{path}" if len(packs) == 1 else f"{path}[{idx-1}]"
            errors, warnings = validate_pack(pack, strict=args.strict)
            pack_id = pack.get("id", "?") if isinstance(pack, dict) else "?"
            q_count = len(pack.get("questions", [])) if isinstance(pack, dict) and isinstance(pack.get("questions"), list) else 0
            total_q += q_count
            if errors:
                fail_cnt += 1
                has_error = True
            else:
                pass_cnt += 1

            if not args.summary_only or errors:
                status = "PASS" if not errors else "FAIL"
                print(f"[{status}] {label} (id={pack_id}, 문항={q_count}, strict={args.strict})")
                if not args.summary_only:
                    for w in warnings:
                        print(f"  [WARN] {w}")
                for e in errors:
                    print(f"  [ERR]  {e}")

        if args.summary_only or len(packs) > 1:
            print(f"=== Summary {path}: PASS {pass_cnt} / FAIL {fail_cnt} (총 {len(packs)}세트, {total_q}문항) ===")

    return 1 if has_error else 0


if __name__ == "__main__":
    raise SystemExit(main())
