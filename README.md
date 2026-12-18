# 성경고사 퀴즈 앱 (기출·예상 풀이 · 원문 대조 검수 · 오프라인 PWA)

웹 주소([https://cheonsan1.github.io/bible-quiz/](https://cheonsan1.github.io/bible-quiz/)) 또는 로컬 `index.html`에서 바로 실행할 수 있는 **오프라인 지원 PWA 앱**입니다.
한 번 열어 캐시되면 인터넷이 없는 환경에서도 내장 62세트(3,100문항)를 풀 수 있습니다.

## 기기별 앱 설치 방법 (PWA)

- **iPhone · iPad (Safari)**: 주소 접속 → **공유(□↑)** → **홈 화면에 추가** → **추가**
- **Android (Chrome · 삼성 인터넷)**: 상단 **앱으로 설치** 버튼 또는 메뉴(⋮) → **앱 설치 / 홈 화면에 추가**
- **Windows · Mac (Chrome · Edge)**: 상단 **앱으로 설치** 버튼 또는 주소창 오른쪽 **설치 아이콘** 클릭
- **Mac (Safari)**: 상단 메뉴 **파일 → Dock에 추가**

## 2026-12-18 반영 현황

- **원본 151건 대조 완료**: 전국주일학교연합회 2019~2026년 게시물 151건의 파일을 다운로드해 게시물-첨부 이름을 재대조했습니다. 원본 151개 파일은 별도 `성경고사_원본자료_2019-2026.zip`에 보관 중입니다.
- **기출 62세트(3,100문항) 탑재 (`verified: false`)**: HWP/PDF 구조 검사를 통과한 62세트(2026년 12, 2025년 13, 2024년 11, 2023년 11, **2022년 PDF 4**, 2020년 4, 2019년 7 — 세트당 50문항·100점)를 `packs/built-in.json` / `packs/built-in.js`로 탑재했습니다.
  - **모든 세트는 실제 원본 HWP/PDF 대조 검수 전(`verified: false`)입니다.** 앱 어디에서도 자동으로 `verified: true`로 승격하지 않습니다.
  - 2022년 신규 반영 PDF 4세트: `유년부 1학년(069-1.pdf)`, `유년부 2학년(070-1.pdf)`, `중등부 3학년(077-1.pdf)`, `고등부 3학년(080-1.pdf)`.
  - 2026년 초등부 1~3은 원본 파일 표시상 초등학교 4~6학년입니다.
  - 이전 첨부에 있던 구버전 `packs/2026-past-youth-1.json` / `.js`는 사용하지 않습니다.
- **검수 보류 89건 관리 (`검수대상-목록.json`, `review-queue.js`)**:
  - 기출 HWP 소수 오류(1~5건): **18건** (우선 보정 대상)
  - 기출 HWP 다수 오류: **2건** (`100-1.hwp`, `109-1.hwp`)
  - 2022년 PDF 2단 배치 미변환: **9건** (`071-1.pdf` ~ `076-1.pdf`, `078-1.pdf`, `079-1.pdf`, `081-1.pdf`)
  - 예상문제 게시판(`성경고사예상문제`): **60건** (복수정답·제외문항·배점 정책 확인 필요)
  - 정답을 추측하지 않고 앱 내 **원본 게시물 151건 및 검수 보류 89건 현황**과 `pipeline/source-manifest.json` / `.csv`에서 상태별로 추적합니다.

## 주요 파일

- `index.html`, `styles.css`, `app.js`: 로컬 퀴즈 앱 + **원문 대조 검수 화면** (내장 62세트와 `localStorage` 검수 수정본을 안전하게 분리·덮어쓰기 병합)
- `packs/built-in.json`, `packs/built-in.js`: HWP/PDF 자동 추출 기출 62세트 (3,100문항, `verified: false`)
- `sources.json`, `sources.js`: 원본 게시물 151건 카탈로그 (게시판 `category` 포함)
- `검수대상-목록.json`, `review-queue.js`: 자동 추출 보류 89건 및 보류 사유
- `pipeline/source-manifest.json`, `pipeline/source-manifest.csv`: 151건 전체 5개 큐 통합 상태표
- `docs/WORKFLOW.md`: 62세트 대조 · 기출 HWP 20건 · **2022 PDF 2단 배치 잔여 9건** · **예상문제 60건(복수정답/제외문항/배점)** 검수 절차
- `schemas/pack.schema.json`: 문항 세트 및 검수 메타데이터 공식 JSON Schema
- `scripts/build_manifest.py`, `scripts/sync_bundles.py`, `scripts/scaffold_pack.py`, `scripts/validate_pack.py`: 로컬 검증·번들 동기화·초안 생성 도구
- `packs/example.json`: JSON 가져오기 형식 예시 (실제 기출 아님)

## 로컬 검증 및 동기화 명령

```bash
# 151건 통합 매니페스트 갱신
python3 scripts/build_manifest.py

# 오프라인 JS 번들 동기화 (sources.js, packs/built-in.js, review-queue.js)
python3 scripts/sync_bundles.py

# 내장 58세트 구조 일괄 검사
python3 scripts/validate_pack.py --summary-only packs/built-in.json

# 사람 검수 완료본 엄격 게이트 검사 (SHA-256, 검수자, 5대 체크리스트, 전 문항 verified)
python3 scripts/validate_pack.py packs/verified/<파일명>.json --strict
```

## 다음 작업

1. `packs/built-in.json` 58세트 중 1세트를 골라 원본 HWP 편집 화면과 대조(그림·표·부정어·소수 배점)하여 파일럿 검수 완료.
2. 기출 HWP 소수 오류 18건(특히 2023~2026 누락 5건)을 원본과 대조해 우선 보정.
3. 2022년 PDF 13건의 2단 배치 보존 변환 및 페이지 PNG 대조 진행 (`docs/WORKFLOW.md` 4절).
4. 예상문제 60건의 복수정답(`multi_any`/`multi_all`)·제외문항(`excluded`)·연습 배점 정책(`unweighted_practice`)을 원본 기준으로 확인해 순차 반영 (`docs/WORKFLOW.md` 5절).
5. 공개 배포 전 원 저작물의 재게시·가공 이용 허락 확인 (현재 외부 배포 및 유료 연결 없음).
