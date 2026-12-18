'use strict';

(() => {
  const STORAGE_KEY = 'bibleQuizPacks';
  const DEFAULT_YEARS = [2026, 2025, 2024, 2023, 2022, 2021, 2020, 2019];
  const CIRCLED_NUMS = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨'];
  const SHA256_RE = /^[a-fA-F0-9]{64}$/;

  const FLAG_META = [
    { key: 'has_table', label: '표/보기박스', blocking: false },
    { key: 'has_image', label: '그림/지도', blocking: false },
    { key: 'has_blank', label: '빈칸/괄호', blocking: false },
    { key: 'has_scripture', label: '성경구절', blocking: false },
    { key: 'multi_answer_check', label: '복수정답 확인', blocking: false },
    { key: 'points_check', label: '배점 확인', blocking: false },
    { key: 'pdf_column_check', label: 'PDF 2단 확인', blocking: false },
    { key: 'answer_missing', label: '정답 미확인', blocking: true },
    { key: 'ocr_uncertain', label: '추출 불확실', blocking: true },
    { key: 'needs_original_check', label: '원문 재확인 필요', blocking: true }
  ];

  const BLOCKING_FLAGS = new Set(FLAG_META.filter(f => f.blocking).map(f => f.key));

  // 앱 화면 흐름 테스트 전용 시연 데이터 (실제 성경고사 기출/예상문제가 아님)
  const DEMO_PACK = {
    schemaVersion: 2,
    id: 'demo',
    year: 2026,
    kind: 'past',
    department: '시연용',
    title: '앱 조작 시연 (실제 기출 아님)',
    verified: false,
    status: 'draft',
    isDemo: true,
    questions: [
      {
        id: 'demo-1',
        number: 1,
        type: 'choice',
        answerMode: 'single',
        prompt: '시연용 첫 번째 문제입니다. 2 + 3은?',
        choices: ['4', '5', '6', '7'],
        answer: 1,
        points: 1,
        verified: false
      },
      {
        id: 'demo-2',
        number: 2,
        type: 'choice',
        answerMode: 'single',
        prompt: '시연용 두 번째 문제입니다. 한글 자음 ㄱ 다음 글자는?',
        choices: ['ㄴ', 'ㄷ', 'ㄹ'],
        answer: 0,
        points: 1,
        verified: false
      },
      {
        id: 'demo-3',
        number: 3,
        type: 'short',
        answerMode: 'single',
        prompt: '시연용 세 번째 문제입니다. 대한민국의 수도는?',
        answers: ['서울', '서울특별시'],
        points: 1,
        verified: false
      }
    ]
  };

  const $ = id => document.getElementById(id);

  const builtInPacks = loadBuiltInPacks();
  const builtInIdSet = new Set(builtInPacks.map(p => p.id));

  const state = {
    builtInPacks,
    localPacks: loadLocalPacks(),
    packs: [],
    activePack: null,
    basePackForRetry: null,
    index: 0,
    responses: [],
    lastResults: null,
    reviewFilter: 'wrong',
    qaPackDraft: null,
    qaOriginalId: null,
    catalog: []
  };

  /* ---------- Utilities ---------- */

  function formatPoints(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return '0';
    return String(Number(n.toFixed(1)));
  }

  function normalizeText(value) {
    return String(value ?? '').normalize('NFKC').replace(/\s+/g, '').toLowerCase();
  }

  function formatKind(kind) {
    return kind === 'expected' ? '예상문제' : '기출문제';
  }

  function getVerificationBadgeInfo(pack) {
    if (pack?.isDemo) {
      return { text: '시연용 (실제 기출 아님)', cls: 'badge-neutral' };
    }
    if (pack?.verified === true) {
      return { text: '검증 완료', cls: 'badge-ok' };
    }
    if (pack?.status === 'in_review') {
      return { text: '검수 중', cls: 'badge-warn' };
    }
    if (pack?._origin === 'builtin') {
      return { text: '자동 추출 · 검수 전', cls: 'badge-warn' };
    }
    return { text: '미검증 초안', cls: 'badge-warn' };
  }

  /* ---------- Storage & Merge Layering ---------- */

  function loadBuiltInPacks() {
    const raw = Array.isArray(window.BIBLE_PACKS) ? window.BIBLE_PACKS : [];
    const list = [];
    for (const item of raw) {
      try {
        const { pack } = validatePack(item);
        // Never allow auto-extracted built-in packs to be silently promoted
        pack._origin = 'builtin';
        list.push(pack);
      } catch {
        // Ignore malformed built-in record defensively
      }
    }
    return list;
  }

  function loadLocalPacks() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      const valid = [];
      for (const item of parsed) {
        try {
          const { pack } = validatePack(item);
          pack._origin = builtInIdSet.has(pack.id) ? 'builtin_override' : 'local';
          valid.push(pack);
        } catch {
          // Skip corrupted legacy records safely
        }
      }
      return valid;
    } catch {
      return [];
    }
  }

  function rebuildMergedPacks() {
    // Built-in packs go first; local overrides & imported packs win by id!
    const map = new Map();
    state.builtInPacks.forEach(p => map.set(p.id, p));
    state.localPacks.forEach(p => {
      p._origin = builtInIdSet.has(p.id) ? 'builtin_override' : 'local';
      map.set(p.id, p);
    });
    state.packs = [...map.values()];
  }

  function saveLocalPacks() {
    try {
      const serializable = state.localPacks.map(p => {
        const copy = { ...p };
        delete copy._origin;
        delete copy.isDemo;
        return copy;
      });
      localStorage.setItem(STORAGE_KEY, JSON.stringify(serializable));
      return true;
    } catch {
      return false;
    }
  }

  /* ---------- 151-Post Catalog + 93 Holdback Queue ---------- */

  function buildCatalog() {
    const rawSources = Array.isArray(window.BIBLE_SOURCES) ? window.BIBLE_SOURCES : [];
    const rawReview = Array.isArray(window.BIBLE_REVIEW_QUEUE) ? window.BIBLE_REVIEW_QUEUE : [];
    const builtInByUrl = new Map(state.builtInPacks.filter(p => p.sourceUrl).map(p => [p.sourceUrl, p]));
    const reviewByUrl = new Map(rawReview.filter(r => r.url).map(r => [r.url, r]));

    return rawSources.map(item => {
      const title = String(item?.title || '').trim();
      const url = String(item?.url || '').trim();
      const category = String(item?.category || '').trim();
      let boardSubSeq = '';
      let seq = '';
      try {
        const u = new URL(url);
        boardSubSeq = u.searchParams.get('board_sub_seq') || '';
        seq = u.searchParams.get('seq') || '';
      } catch {
        // Ignore malformed URL
      }
      const yearMatch = title.match(/(20\d{2})/);
      const year = yearMatch ? Number(yearMatch[1]) : null;
      const revMatch = title.match(/((?:\d{4}\s*)?수정(?:\s*\d{4})?)/);
      const revision = revMatch ? revMatch[1].trim() : '';

      const bp = builtInByUrl.get(url);
      const rv = reviewByUrl.get(url);

      let sourceFile = '';
      let originalFilename = '';
      let queue = 'Q5_other_manual_review';
      let statusLabel = '미분류';
      let statusBadgeCls = 'badge-neutral';
      let reasonText = '';
      let packId = '';

      if (bp) {
        sourceFile = bp.sourceFile || bp.source?.fileName || '';
        originalFilename = bp.originalFilename || bp.source?.originalFilename || '';
        queue = 'P1_verify_extracted';
        statusLabel = '자동추출 · 검수 전';
        statusBadgeCls = 'badge-accent';
        reasonText = `${bp.questions.length}문항 탑재 (${sourceFile}${originalFilename ? ` · ${originalFilename}` : ''})`;
        packId = bp.id;
      } else if (rv) {
        sourceFile = String(rv.source || '');
        const ext = sourceFile.includes('.') ? sourceFile.split('.').pop().toLowerCase() : '';
        const reason = rv.reason;
        if (ext === 'pdf') {
          queue = 'Q3_2022_pdf_2col';
          statusLabel = '보류 · PDF 2단';
          statusBadgeCls = 'badge-warn';
          reasonText = `${sourceFile} · ${typeof reason === 'string' ? reason : 'PDF 별도 변환 및 검수 필요'}`;
        } else if (category === '성경고사예상문제') {
          queue = 'Q4_expected_and_study_banks';
          statusLabel = '보류 · 예상문제';
          statusBadgeCls = 'badge-neutral';
          reasonText =
            reason && typeof reason === 'object'
              ? `${sourceFile} · 오류 ${reason.error ?? 0} / 경고 ${reason.warn ?? 0} (복수정답·배점 확인 필요)`
              : `${sourceFile} · 예상문제 별도 검수 필요`;
        } else if (reason && typeof reason === 'object' && Number(reason.error) <= 5) {
          queue = 'Q1_past_hwp_minor_errors';
          statusLabel = `보류 · 소수오류(${reason.error})`;
          statusBadgeCls = 'badge-warn';
          reasonText = `${sourceFile} · 오류 ${reason.error}건 / 경고 ${reason.warn ?? 0}건 (우선 보정 후보)`;
        } else {
          queue = 'Q2_past_hwp_major_errors';
          statusLabel = '보류 · 다수오류';
          statusBadgeCls = 'badge-danger';
          reasonText =
            reason && typeof reason === 'object'
              ? `${sourceFile} · 오류 ${reason.error ?? 0}건 / 경고 ${reason.warn ?? 0}건`
              : `${sourceFile} · ${String(reason || '별도 검수 필요')}`;
        }
      }

      return {
        title,
        url,
        category,
        year,
        boardSubSeq,
        seq,
        revision,
        sourceFile,
        originalFilename,
        queue,
        statusLabel,
        statusBadgeCls,
        reasonText,
        packId
      };
    });
  }

  /* ---------- Validation ---------- */

  function validatePack(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new Error('문항 세트는 JSON 객체 형식이어야 합니다.');
    }

    const year = input.year;
    if (!Number.isInteger(year) || year < 2019 || year > 2099) {
      throw new Error('연도(year)는 2019~2099 사이의 정수여야 합니다.');
    }

    if (!['past', 'expected'].includes(input.kind)) {
      throw new Error("문제 종류(kind)는 'past'(기출문제) 또는 'expected'(예상문제)여야 합니다.");
    }

    if (typeof input.department !== 'string' || !input.department.trim()) {
      throw new Error('부서·학년(department)을 비워 둘 수 없습니다.');
    }

    if (!Array.isArray(input.questions) || input.questions.length === 0) {
      throw new Error('문항 목록(questions)은 1개 이상이어야 합니다.');
    }

    const pointsPolicy = input.pointsPolicy || 'fixed';
    if (!['fixed', 'unweighted_practice'].includes(pointsPolicy)) {
      throw new Error('배점 정책(pointsPolicy) 값이 올바르지 않습니다.');
    }

    const warnings = [];
    const seenIds = new Set();
    const normalizedQuestions = input.questions.map((q, idx) => {
      const label = `${idx + 1}번 문항`;
      if (!q || typeof q !== 'object') {
        throw new Error(`${label}이 객체 형식이 아닙니다.`);
      }
      const qid = String(q.id ?? '').trim();
      if (!qid) {
        throw new Error(`${label}의 id가 비어 있습니다.`);
      }
      if (seenIds.has(qid)) {
        throw new Error(`중복된 문항 id가 있습니다: ${qid}`);
      }
      seenIds.add(qid);

      if (typeof q.prompt !== 'string' || !q.prompt.trim()) {
        throw new Error(`${label}(${qid})의 문제 내용(prompt)이 비어 있습니다.`);
      }

      if (!['choice', 'short'].includes(q.type)) {
        throw new Error(`${label}(${qid})의 type은 'choice' 또는 'short'여야 합니다.`);
      }

      const answerMode = q.answerMode || 'single';
      if (!['single', 'multi_any', 'multi_all', 'excluded'].includes(answerMode)) {
        throw new Error(`${label}(${qid})의 answerMode가 올바르지 않습니다.`);
      }

      const points = q.points === undefined ? (answerMode === 'excluded' ? 0 : 1) : Number(q.points);
      if (answerMode === 'excluded') {
        if (!Number.isFinite(points) || points < 0) {
          throw new Error(`${label}(${qid})의 제외 문항 배점(points)은 0 이상이어야 합니다.`);
        }
      } else if (!Number.isFinite(points) || points <= 0) {
        throw new Error(`${label}(${qid})의 배점(points)은 0보다 큰 숫자여야 합니다.`);
      }

      if (q.type === 'choice') {
        if (
          !Array.isArray(q.choices) ||
          q.choices.length < 2 ||
          q.choices.some(c => typeof c !== 'string' || !c.trim())
        ) {
          throw new Error(`${label}(${qid})의 객관식 보기(choices)는 비어 있지 않은 문자열 2개 이상이어야 합니다.`);
        }
        if (answerMode === 'single') {
          if (!Number.isInteger(q.answer) || q.answer < 0 || q.answer >= q.choices.length) {
            throw new Error(
              `${label}(${qid})의 객관식 정답(answer)은 0~${q.choices.length - 1} 범위의 정수여야 합니다.`
            );
          }
        } else if (answerMode === 'multi_any' || answerMode === 'multi_all') {
          if (
            !Array.isArray(q.answers) ||
            q.answers.length < 2 ||
            q.answers.some(a => !Number.isInteger(a) || a < 0 || a >= q.choices.length) ||
            new Set(q.answers).size !== q.answers.length
          ) {
            throw new Error(
              `${label}(${qid})의 복수정답(${answerMode}) answers는 중복 없는 0~${q.choices.length - 1} 정수 2개 이상이어야 합니다.`
            );
          }
        }
      } else if (answerMode !== 'excluded') {
        if (
          !Array.isArray(q.answers) ||
          q.answers.length === 0 ||
          q.answers.some(a => typeof a !== 'string' || !a.trim())
        ) {
          throw new Error(`${label}(${qid})의 단답형 허용 정답(answers)은 비어 있지 않은 문자열 1개 이상이어야 합니다.`);
        }
      }

      const flags = Array.isArray(q.flags) ? q.flags.filter(f => typeof f === 'string') : [];
      return {
        ...q,
        id: qid,
        number: Number.isInteger(q.number) && q.number > 0 ? q.number : idx + 1,
        answerMode,
        prompt: q.prompt.trim(),
        passage: typeof q.passage === 'string' ? q.passage.trim() : '',
        sourceHint: typeof q.sourceHint === 'string' ? q.sourceHint.trim() : '',
        reference: typeof q.reference === 'string' ? q.reference.trim() : '',
        explanation: typeof q.explanation === 'string' ? q.explanation.trim() : '',
        excludedReason: typeof q.excludedReason === 'string' ? q.excludedReason.trim() : '',
        reviewNote: typeof q.reviewNote === 'string' ? q.reviewNote : '',
        points,
        verified: Boolean(q.verified),
        flags
      };
    });

    const verified = Boolean(input.verified);
    let status = input.status;
    if (!['draft', 'in_review', 'verified'].includes(status)) {
      status = verified ? 'verified' : 'draft';
    }
    if (verified && status !== 'verified') status = 'verified';
    if (!verified && status === 'verified') status = 'in_review';

    const sourceIn = input.source && typeof input.source === 'object' ? input.source : {};
    const sourceUrl = String(sourceIn.postUrl || input.sourceUrl || '').trim();
    const sourceFile = String(input.sourceFile || sourceIn.fileName || '').trim();
    const originalFilename = String(input.originalFilename || sourceIn.originalFilename || '').trim();
    const reviewIn = input.review && typeof input.review === 'object' ? input.review : {};
    const checklistIn = reviewIn.checklist && typeof reviewIn.checklist === 'object' ? reviewIn.checklist : {};

    const normalizedPack = {
      ...input,
      schemaVersion: input.schemaVersion || 2,
      id: String(input.id || `${year}-${input.kind}-${input.department.trim()}-${input.title || ''}`).trim(),
      year,
      kind: input.kind,
      department: input.department.trim(),
      title: String(input.title || `${year}년 ${formatKind(input.kind)} · ${input.department.trim()}`).trim(),
      pointsPolicy,
      verified,
      status,
      sourceUrl,
      sourceFile,
      originalFilename,
      source: {
        postTitle: String(sourceIn.postTitle || ''),
        postUrl: sourceUrl,
        boardSubSeq: sourceIn.boardSubSeq ?? '',
        postSeq: sourceIn.postSeq ?? '',
        revision: String(sourceIn.revision || ''),
        fileName: sourceFile,
        originalFilename,
        fileFormat: String(sourceIn.fileFormat || (sourceFile.endsWith('.pdf') ? 'pdf' : sourceFile.endsWith('.hwp') ? 'hwp' : 'unknown')),
        fileSha256: String(sourceIn.fileSha256 || '').trim(),
        answerPostTitle: String(sourceIn.answerPostTitle || ''),
        answerPostUrl: String(sourceIn.answerPostUrl || '').trim(),
        answerPostSeq: sourceIn.answerPostSeq ?? '',
        answerFileName: String(sourceIn.answerFileName || ''),
        answerFileSha256: String(sourceIn.answerFileSha256 || '').trim(),
        answerKeyStatus: String(sourceIn.answerKeyStatus || 'pending_check')
      },
      review: {
        reviewedBy: String(reviewIn.reviewedBy || ''),
        reviewedAt: String(reviewIn.reviewedAt || ''),
        notes: String(reviewIn.notes || ''),
        checklist: {
          promptMatchesOriginal: Boolean(checklistIn.promptMatchesOriginal),
          choicesMatchOriginal: Boolean(checklistIn.choicesMatchOriginal),
          answerMatchesKey: Boolean(checklistIn.answerMatchesKey),
          scriptureVerified: Boolean(checklistIn.scriptureVerified),
          formattingChecked: Boolean(checklistIn.formattingChecked)
        }
      },
      questions: normalizedQuestions
    };

    if (!normalizedPack.verified) {
      warnings.push('미검증 상태(verified: false)입니다. 실제 원본과 대조 후 검수 완료로 승격하세요.');
    }
    if (!sourceUrl) {
      warnings.push('원본 게시물 URL(sourceUrl)이 비어 있습니다.');
    }
    const unverifiedQs = normalizedQuestions.filter(q => !q.verified).length;
    if (unverifiedQs > 0) {
      warnings.push(`개별 원문 대조 미완료 문항: ${unverifiedQs}/${normalizedQuestions.length}건`);
    }

    return { pack: normalizedPack, warnings };
  }

  function evaluatePromotionRequirements(pack) {
    const missing = [];
    const totalQ = pack.questions.length;
    const unverifiedQ = pack.questions.filter(q => !q.verified).length;
    if (unverifiedQ > 0) {
      missing.push(`개별 문항 원문 대조 미완료 (${unverifiedQ}/${totalQ}문항 남음)`);
    }

    const blockingQ = pack.questions.filter(q => (q.flags || []).some(f => BLOCKING_FLAGS.has(f)));
    if (blockingQ.length > 0) {
      missing.push(`차단 플래그(정답 미확인/추출 불확실/원문 재확인) 남아 있는 문항 ${blockingQ.length}건`);
    }

    const srcUrl = (pack.source?.postUrl || pack.sourceUrl || '').trim();
    if (!srcUrl) {
      missing.push('원본 문제 게시물 URL 미입력');
    }

    const sha = (pack.source?.fileSha256 || '').trim();
    if (!SHA256_RE.test(sha)) {
      missing.push('원본 문제 파일 SHA-256 해시(64자리 16진수) 미입력 또는 형식 오류');
    }

    if (!(pack.review?.reviewedBy || '').trim()) {
      missing.push('검수자 이름 미입력');
    }

    const c = pack.review?.checklist || {};
    const checklistDone =
      c.promptMatchesOriginal &&
      c.choicesMatchOriginal &&
      c.answerMatchesKey &&
      c.scriptureVerified &&
      c.formattingChecked;
    if (!checklistDone) {
      missing.push('5대 원문 대조 체크리스트 미완료');
    }

    return missing;
  }

  /* ---------- Screen Switching ---------- */

  function showScreen(screenId) {
    for (const id of ['setup', 'quiz', 'results', 'qa-view']) {
      $(id).classList.toggle('hidden', id !== screenId);
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /* ---------- Setup Screen ---------- */

  function setKind(kind) {
    $('kind').value = kind;
    $('kind-past').setAttribute('aria-pressed', String(kind === 'past'));
    $('kind-expected').setAttribute('aria-pressed', String(kind === 'expected'));
    refreshSetup();
  }

  function refreshSetup() {
    rebuildMergedPacks();

    const kind = $('kind').value;
    const verifiedOnly = $('verified-only').checked;
    const prevYear = Number($('year').value);
    const prevDept = $('department').value;
    const prevPackId = $('pack').value;

    const filteredPacks = state.packs.filter(p => p.kind === kind && (!verifiedOnly || p.verified));

    const yearsFromPacks = [...new Set(filteredPacks.map(p => p.year))];
    const years = [...new Set([...yearsFromPacks, ...DEFAULT_YEARS])].sort((a, b) => b - a);
    $('year').replaceChildren(...years.map(y => new Option(`${y}년`, String(y))));
    if (years.includes(prevYear)) {
      $('year').value = String(prevYear);
    }

    const selectedYear = Number($('year').value);
    const depts = [...new Set(filteredPacks.filter(p => p.year === selectedYear).map(p => p.department))];
    $('department').replaceChildren(
      ...(depts.length ? depts : ['등록된 문항 없음']).map(d => new Option(d, d))
    );
    if (depts.includes(prevDept)) {
      $('department').value = prevDept;
    }

    const selectedDept = $('department').value;
    const available = filteredPacks.filter(
      p => p.year === selectedYear && p.department === selectedDept
    );

    $('pack').replaceChildren(
      ...(available.length
        ? available.map(p => {
            const tag = p.verified ? '[검증완료]' : p._origin === 'builtin' ? '[검수전]' : '[로컬]';
            return new Option(`${tag} ${p.title} (${p.questions.length}문항)`, p.id);
          })
        : [new Option('선택 가능한 세트 없음', '')])
    );

    if (available.some(p => p.id === prevPackId)) {
      $('pack').value = prevPackId;
    }

    $('start').disabled = available.length === 0;
    updateAvailabilityDetails(available, kind, selectedYear, selectedDept, verifiedOnly);
    renderSavedPacksList();
  }

  function updateAvailabilityDetails(available, kind, selectedYear, selectedDept, verifiedOnly) {
    const badgeEl = $('selected-pack-badge');
    const deptNoteEl = $('dept-extra-note');
    const qaQuickBtn = $('open-selected-qa');
    const selectedPack = available.find(p => p.id === $('pack').value) || available[0] || null;

    if (selectedPack) {
      const fileMeta = selectedPack.sourceFile
        ? ` · 원본 ${selectedPack.sourceFile}${selectedPack.originalFilename ? ` (${selectedPack.originalFilename})` : ''}`
        : '';
      $('availability').textContent =
        `${available.length}개 세트를 풀 수 있습니다. ${selectedPack.questions.length}문항${fileMeta}` +
        (selectedPack.verified ? '' : ' · 자동 추출본은 원본 대조 검수 전입니다.');
      const info = getVerificationBadgeInfo(selectedPack);
      badgeEl.textContent = info.text;
      badgeEl.className = `badge ${info.cls}`;
      badgeEl.classList.remove('hidden');
      qaQuickBtn.classList.remove('hidden');
    } else {
      $('availability').textContent = verifiedOnly
        ? '이 조합에 검증 완료된 세트가 없습니다. 자동 추출본(검수 전)을 보려면 ‘검증 완료 세트만 보기’를 해제하세요.'
        : kind === 'expected'
          ? '예상문제(60건)는 복수정답·제외문항·배점 정책 검수 전이므로 현재 보류 상태입니다. 검수 완료된 JSON을 가져오면 여기서 풀 수 있습니다.'
          : '이 연도·부서는 아직 검수 보류 상태(PDF 2단 배치 또는 HWP 오류 보정 대기)입니다. 아래 151건 현황에서 보류 사유를 확인하세요.';
      badgeEl.classList.add('hidden');
      qaQuickBtn.classList.add('hidden');
    }

    // 2026 초등부 1~3 grade mapping notice (from README)
    if (selectedYear === 2026 && selectedDept.includes('초등부')) {
      deptNoteEl.textContent = '참고: 2026년 초등부 1~3은 원본 파일 표시상 초등학교 4~6학년입니다.';
      deptNoteEl.classList.remove('hidden');
    } else {
      deptNoteEl.classList.add('hidden');
    }

    // Catalog summary for chosen year & kind
    const yearItems = state.catalog.filter(c => c.year === selectedYear);
    if (kind === 'expected') {
      const expItems = yearItems.filter(c => c.category === '성경고사예상문제');
      $('catalog-hint').textContent = expItems.length
        ? `${selectedYear}년 예상문제 게시판 원본 ${expItems.length}건 다운로드 완료 · 복수정답/배점 확인을 위해 보류 중`
        : `${selectedYear}년 예상문제 게시판 항목이 없습니다.`;
    } else {
      const pastExtracted = yearItems.filter(c => c.queue === 'P1_verify_extracted').length;
      const pastHoldback = yearItems.filter(
        c => c.category !== '성경고사예상문제' && c.queue !== 'P1_verify_extracted'
      );
      const pdfCnt = pastHoldback.filter(c => c.queue === 'Q3_2022_pdf_2col').length;
      const parts = [`${selectedYear}년 기출 자동추출 탑재 ${pastExtracted}세트`];
      if (pdfCnt > 0) parts.push(`PDF 2단 배치 보류 ${pdfCnt}건`);
      else if (pastHoldback.length > 0) parts.push(`HWP 오류 보정 보류 ${pastHoldback.length}건`);
      else if (selectedYear === 2021) parts.push('2021년은 예상문제 게시판 13건만 존재(검수 보류)');
      $('catalog-hint').textContent = parts.join(' · ');
    }
  }

  /* ---------- Quiz Flow (One Question Per Screen) ---------- */

  function isAnswered(q, response) {
    if (q.answerMode === 'excluded') return true;
    if (q.type === 'choice' && q.answerMode === 'multi_all') {
      return Array.isArray(response) && response.length > 0;
    }
    return response !== null && response !== undefined && response !== '';
  }

  function startQuiz(pack, basePack = null) {
    if (!pack || !Array.isArray(pack.questions) || pack.questions.length === 0) return;
    state.activePack = pack;
    state.basePackForRetry = basePack || pack;
    state.index = 0;
    state.responses = pack.questions.map(q =>
      q.type === 'choice' && q.answerMode === 'multi_all' ? [] : null
    );
    state.lastResults = null;
    $('submit-guard').classList.add('hidden');
    showScreen('quiz');
    renderQuestion();
  }

  function saveCurrentAnswer() {
    if (!state.activePack) return;
    const q = state.activePack.questions[state.index];
    if (!q || q.answerMode === 'excluded') return;

    if (q.type === 'choice') {
      if (q.answerMode === 'multi_all') {
        const checked = [...document.querySelectorAll('input[name="answer"]:checked')]
          .map(el => Number(el.value))
          .sort((a, b) => a - b);
        state.responses[state.index] = checked;
      } else {
        const checked = document.querySelector('input[name="answer"]:checked');
        state.responses[state.index] = checked ? Number(checked.value) : null;
      }
    } else {
      const val = $('short-answer')?.value.trim() || '';
      state.responses[state.index] = val || null;
    }
  }

  function renderQuestionNav() {
    const nav = $('question-nav');
    nav.replaceChildren();
    state.activePack.questions.forEach((q, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'qnav-btn';
      const answered = isAnswered(q, state.responses[idx]);
      if (idx === state.index) btn.classList.add('current');
      else if (answered) btn.classList.add('answered');
      btn.textContent = String(idx + 1);
      btn.title = `${idx + 1}번 문항 (${answered ? '응답함' : '미응답'})`;
      btn.setAttribute('aria-label', `${idx + 1}번 문항으로 이동`);
      btn.addEventListener('click', () => {
        saveCurrentAnswer();
        state.index = idx;
        $('submit-guard').classList.add('hidden');
        renderQuestion();
      });
      nav.append(btn);
    });
  }

  function updateAnsweredCounter() {
    const qs = state.activePack.questions;
    const answeredCount = qs.filter((q, i) => isAnswered(q, state.responses[i])).length;
    $('answered-counter').textContent = `응답 ${answeredCount} / ${qs.length}`;
  }

  function renderQuestion() {
    const pack = state.activePack;
    const q = pack.questions[state.index];
    const total = pack.questions.length;

    $('pack-label').textContent = `${pack.year} · ${formatKind(pack.kind)} · ${pack.department}`;
    const vInfo = getVerificationBadgeInfo(pack);
    $('quiz-verified-badge').textContent = vInfo.text;
    $('quiz-verified-badge').className = `badge ${vInfo.cls}`;

    $('counter').textContent = `${state.index + 1} / ${total} 문항`;
    updateAnsweredCounter();

    const pct = Math.round(((state.index + 1) / total) * 100);
    $('progress-fill').style.width = `${pct}%`;
    $('progress-bar').setAttribute('aria-valuenow', String(pct));

    renderQuestionNav();

    // Unverified / flagged / multi-answer banner
    const flagBanner = $('question-flags-banner');
    const flagLabels = (q.flags || []).map(fk => FLAG_META.find(m => m.key === fk)?.label || fk);
    const notices = [];
    if (!pack.isDemo && !q.verified) notices.push('원본 대조 검수 전 문항');
    if (q.answerMode === 'multi_all') notices.push('복수정답: 해당하는 보기를 모두 선택하세요');
    if (q.answerMode === 'multi_any') notices.push('복수정답 인정 문항: 정답 보기 중 하나를 선택하세요');
    if (flagLabels.length > 0) notices.push(`검수 표시: ${flagLabels.join(', ')}`);

    if (notices.length > 0) {
      flagBanner.textContent = notices.join(' · ');
      flagBanner.classList.remove('hidden');
    } else {
      flagBanner.classList.add('hidden');
    }

    // Optional passage
    const passageEl = $('passage');
    if (q.passage) {
      passageEl.textContent = q.passage;
      passageEl.classList.remove('hidden');
    } else {
      passageEl.classList.add('hidden');
    }

    const origNumText = q.number && q.number !== state.index + 1 ? ` (원본 ${q.number}번)` : '';
    const pageText = q.sourcePage ? ` · ${q.sourcePage}쪽` : '';
    $('question-number').textContent = `문제 ${state.index + 1}${origNumText}${pageText}`;

    const pts = Number.isFinite(q.points) && q.points >= 0 ? q.points : 1;
    $('question-points').textContent =
      q.answerMode === 'excluded'
        ? '채점 제외'
        : pack.pointsPolicy === 'unweighted_practice'
          ? '연습 문항'
          : `${formatPoints(pts)}점`;

    $('question').textContent = q.prompt;

    const optionsBox = $('options');
    optionsBox.replaceChildren();

    if (q.answerMode === 'excluded') {
      const box = document.createElement('div');
      box.className = 'excluded-notice';
      box.textContent = `이 문항은 원본 기준 제외/정답없음 처리되어 채점에서 제외됩니다.${q.excludedReason ? ` (사유: ${q.excludedReason})` : ''}`;
      optionsBox.append(box);
    } else if (q.type === 'choice') {
      const isMultiCheck = q.answerMode === 'multi_all';
      const list = document.createElement('div');
      list.className = 'options-list';
      list.setAttribute('role', isMultiCheck ? 'group' : 'radiogroup');
      list.setAttribute('aria-labelledby', 'question');

      const currentResp = state.responses[state.index];

      q.choices.forEach((choice, i) => {
        const label = document.createElement('label');
        label.className = 'option-card';

        const input = document.createElement('input');
        input.type = isMultiCheck ? 'checkbox' : 'radio';
        input.name = 'answer';
        input.value = String(i);
        input.checked = isMultiCheck
          ? Array.isArray(currentResp) && currentResp.includes(i)
          : currentResp === i;

        input.addEventListener('change', () => {
          saveCurrentAnswer();
          updateAnsweredCounter();
          renderQuestionNav();
        });

        const marker = document.createElement('span');
        marker.className = 'option-marker';
        marker.textContent = CIRCLED_NUMS[i] || `${i + 1}.`;

        const text = document.createElement('span');
        text.className = 'option-text';
        text.textContent = choice;

        label.append(input, marker, text);
        list.append(label);
      });
      optionsBox.append(list);
    } else {
      const wrap = document.createElement('div');
      wrap.className = 'short-answer-wrap';

      const input = document.createElement('input');
      input.id = 'short-answer';
      input.type = 'text';
      input.placeholder = '정답을 입력하세요';
      input.autocomplete = 'off';
      input.value = state.responses[state.index] ?? '';
      input.addEventListener('input', () => {
        state.responses[state.index] = input.value.trim() || null;
        updateAnsweredCounter();
        renderQuestionNav();
      });
      input.addEventListener('keydown', e => {
        if (e.key === 'Enter') {
          e.preventDefault();
          handleNext();
        }
      });

      const hint = document.createElement('span');
      hint.className = 'muted';
      hint.textContent = '공백·대소문자·전각/반각은 채점 시 자동 정규화됩니다. Enter 키로 다음 문제로 이동합니다.';

      wrap.append(input, hint);
      optionsBox.append(wrap);
      requestAnimationFrame(() => input.focus());
    }

    $('previous').disabled = state.index === 0;
    $('next').textContent = state.index === total - 1 ? '제출하고 채점' : '다음 문제';
  }

  function handleNext() {
    saveCurrentAnswer();
    if (state.index < state.activePack.questions.length - 1) {
      state.index += 1;
      $('submit-guard').classList.add('hidden');
      renderQuestion();
      return;
    }

    const unansweredIndices = state.activePack.questions
      .map((q, i) => (isAnswered(q, state.responses[i]) ? -1 : i))
      .filter(i => i >= 0);

    if (unansweredIndices.length > 0 && $('submit-guard').classList.contains('hidden')) {
      const previewNums = unansweredIndices.slice(0, 8).map(i => `${i + 1}번`).join(', ');
      const suffix = unansweredIndices.length > 8 ? ` 외 ${unansweredIndices.length - 8}개` : '';
      $('submit-guard-text').textContent =
        `아직 답하지 않은 문항이 ${unansweredIndices.length}개 있습니다 (${previewNums}${suffix}). 그대로 채점할까요?`;
      $('submit-guard').classList.remove('hidden');
      return;
    }

    gradeQuiz();
  }

  /* ---------- Grading & Wrong-Answer Review ---------- */

  function formatChoiceIndices(choices, indices) {
    return indices
      .map(i => `${CIRCLED_NUMS[i] || `${i + 1}.`} ${choices[i] ?? ''}`)
      .join(' / ');
  }

  function gradeQuiz() {
    const pack = state.activePack;
    let earned = 0;
    let total = 0;
    let correctCount = 0;
    let wrongCount = 0;
    let unansweredCount = 0;
    let excludedCount = 0;

    const items = pack.questions.map((q, i) => {
      const pts = Number.isFinite(q.points) && q.points >= 0 ? q.points : 1;
      const given = state.responses[i];

      if (q.answerMode === 'excluded') {
        excludedCount += 1;
        return {
          index: i,
          question: q,
          points: 0,
          given,
          givenDisplay: '채점 제외',
          expectedDisplay: q.excludedReason || '제외/정답없음 문항',
          isCorrect: true,
          isUnanswered: false,
          isExcluded: true
        };
      }

      total += pts;
      const answered = isAnswered(q, given);
      let isCorrect = false;

      if (answered) {
        if (q.type === 'choice') {
          if (q.answerMode === 'multi_any') {
            isCorrect = Array.isArray(q.answers) && q.answers.includes(given);
          } else if (q.answerMode === 'multi_all') {
            const expectedSorted = [...(q.answers || [])].sort((a, b) => a - b);
            const givenSorted = Array.isArray(given) ? [...given].sort((a, b) => a - b) : [];
            isCorrect =
              expectedSorted.length === givenSorted.length &&
              expectedSorted.every((v, idx) => v === givenSorted[idx]);
          } else {
            isCorrect = given === q.answer;
          }
        } else {
          isCorrect = q.answers.some(ans => normalizeText(ans) === normalizeText(given));
        }
      }

      if (isCorrect) {
        earned += pts;
        correctCount += 1;
      } else if (!answered) {
        unansweredCount += 1;
      } else {
        wrongCount += 1;
      }

      let givenDisplay = '미응답';
      if (answered) {
        if (q.type === 'choice') {
          givenDisplay =
            q.answerMode === 'multi_all'
              ? formatChoiceIndices(q.choices, given)
              : `${CIRCLED_NUMS[given] || `${given + 1}.`} ${q.choices[given] ?? '미응답'}`;
        } else {
          givenDisplay = String(given);
        }
      }

      let expectedDisplay = '';
      if (q.type === 'choice') {
        if (q.answerMode === 'multi_any' || q.answerMode === 'multi_all') {
          expectedDisplay = formatChoiceIndices(q.choices, q.answers || []);
        } else {
          expectedDisplay = `${CIRCLED_NUMS[q.answer] || `${q.answer + 1}.`} ${q.choices[q.answer]}`;
        }
      } else {
        expectedDisplay = q.answers.join(' / ');
      }

      return {
        index: i,
        question: q,
        points: pts,
        given,
        givenDisplay,
        expectedDisplay,
        isCorrect,
        isUnanswered: !answered,
        isExcluded: false
      };
    });

    state.lastResults = {
      pack,
      earned,
      total,
      correctCount,
      wrongCount,
      unansweredCount,
      excludedCount,
      items
    };

    const pct = total > 0 ? Math.round((earned / total) * 100) : 0;
    $('results-subtitle').textContent = `${pack.year} · ${formatKind(pack.kind)} · ${pack.department} — ${pack.title}`;

    const vInfo = getVerificationBadgeInfo(pack);
    $('results-verified-badge').textContent = vInfo.text;
    $('results-verified-badge').className = `badge ${vInfo.cls}`;
    $('results-unverified-note').classList.toggle('hidden', Boolean(pack.verified || pack.isDemo));

    $('score').textContent =
      pack.pointsPolicy === 'unweighted_practice'
        ? `${correctCount} / ${pack.questions.length - excludedCount}문항 (${pct}%)`
        : `${formatPoints(earned)} / ${formatPoints(total)}점 (${pct}%)`;
    $('stat-correct').textContent = `${correctCount}문항`;
    $('stat-wrong').textContent = `${wrongCount}문항`;
    $('stat-unanswered').textContent = `${unansweredCount}문항`;

    const missedCount = wrongCount + unansweredCount;
    $('retry-wrong').disabled = missedCount === 0;
    $('retry-wrong').textContent = missedCount > 0 ? `오답·미응답만 다시 풀기 (${missedCount})` : '오답 없음';

    state.reviewFilter = missedCount > 0 ? 'wrong' : 'all';
    renderReviewItems();
    showScreen('results');
  }

  function renderReviewItems() {
    if (!state.lastResults) return;
    const { items } = state.lastResults;

    $('filter-wrong').setAttribute('aria-pressed', String(state.reviewFilter === 'wrong'));
    $('filter-all').setAttribute('aria-pressed', String(state.reviewFilter === 'all'));

    const filtered = state.reviewFilter === 'wrong' ? items.filter(it => !it.isCorrect) : items;
    const container = $('review');
    container.replaceChildren();

    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'inline-alert ok';
      empty.textContent = '모든 문항을 맞혔습니다! 전체 문항 보기에서 정답과 출제 참고를 다시 확인할 수 있습니다.';
      container.append(empty);
      return;
    }

    filtered.forEach(it => {
      const card = document.createElement('article');
      card.className = `review-item ${it.isCorrect ? 'is-correct' : 'is-wrong'}`;

      const head = document.createElement('div');
      head.className = 'review-item-head';

      const statusBadge = document.createElement('span');
      if (it.isExcluded) {
        statusBadge.className = 'badge badge-neutral';
        statusBadge.textContent = `${it.index + 1}번 · 채점 제외`;
      } else if (it.isCorrect) {
        statusBadge.className = 'badge badge-ok';
        statusBadge.textContent = `${it.index + 1}번 · 정답`;
      } else if (it.isUnanswered) {
        statusBadge.className = 'badge badge-warn';
        statusBadge.textContent = `${it.index + 1}번 · 미응답`;
      } else {
        statusBadge.className = 'badge badge-danger';
        statusBadge.textContent = `${it.index + 1}번 · 오답`;
      }

      const ptsBadge = document.createElement('span');
      ptsBadge.className = 'muted';
      ptsBadge.textContent = it.isExcluded
        ? '제외 문항'
        : `${it.isCorrect ? formatPoints(it.points) : '0'} / ${formatPoints(it.points)}점`;

      head.append(statusBadge, ptsBadge);

      const promptP = document.createElement('p');
      promptP.className = 'review-prompt';
      promptP.textContent = it.question.prompt;

      const compare = document.createElement('div');
      compare.className = 'answer-compare';

      const mineCell = document.createElement('div');
      mineCell.className = `answer-cell ${it.isCorrect ? '' : 'mine-wrong'}`;
      const mineLabel = document.createElement('span');
      mineLabel.className = 'cell-label';
      mineLabel.textContent = '내 답';
      const mineVal = document.createElement('div');
      mineVal.textContent = it.givenDisplay;
      mineCell.append(mineLabel, mineVal);

      const keyCell = document.createElement('div');
      keyCell.className = 'answer-cell correct-key';
      const keyLabel = document.createElement('span');
      keyLabel.className = 'cell-label';
      keyLabel.textContent = '정답';
      const keyVal = document.createElement('div');
      keyVal.textContent = it.expectedDisplay;
      keyCell.append(keyLabel, keyVal);

      compare.append(mineCell, keyCell);
      card.append(head, promptP, compare);

      if (it.question.sourceHint || it.question.reference || it.question.explanation) {
        const extra = document.createElement('div');
        extra.className = 'review-extra';
        const lines = [];
        if (it.question.sourceHint) lines.push(`출제 참고: ${it.question.sourceHint}`);
        if (it.question.reference) lines.push(`성경 구절: ${it.question.reference}`);
        if (it.question.explanation) lines.push(`해설: ${it.question.explanation}`);
        extra.textContent = lines.join('\n');
        card.append(extra);
      }

      container.append(card);
    });
  }

  /* ---------- Pack Management & Import ---------- */

  function showImportStatus(message, type = 'info') {
    const el = $('import-status');
    el.textContent = message;
    el.className = `inline-alert ${type}`;
    el.style.whiteSpace = 'pre-wrap';
    el.classList.remove('hidden');
  }

  function importJsonText(jsonText) {
    try {
      const parsed = JSON.parse(jsonText);
      const list = Array.isArray(parsed) ? parsed : [parsed];
      if (list.length === 0) {
        throw new Error('가져올 문항 세트가 비어 있습니다.');
      }

      const validated = list.map(validatePack);
      const map = new Map(state.localPacks.map(p => [p.id, p]));
      const allWarnings = [];
      validated.forEach(({ pack, warnings }) => {
        pack._origin = builtInIdSet.has(pack.id) ? 'builtin_override' : 'local';
        map.set(pack.id, pack);
        warnings.forEach(w => allWarnings.push(`[${pack.id}] ${w}`));
      });

      state.localPacks = [...map.values()];
      const saved = saveLocalPacks();
      refreshSetup();

      const summary = `${validated.length}개 세트를 로컬 저장소에 반영했습니다. 같은 ID는 내장본보다 우선 적용됩니다.${saved ? '' : ' (주의: 브라우저 저장소 쓰기 실패)'}`;
      if (allWarnings.length > 0) {
        showImportStatus(`${summary}\n주의 사항:\n- ${allWarnings.slice(0, 8).join('\n- ')}`, 'warn');
      } else {
        showImportStatus(summary, 'ok');
      }
    } catch (err) {
      showImportStatus(`가져오기 실패: ${err.message}`, 'danger');
    }
  }

  function exportPackJson(pack) {
    const clean = { ...pack };
    delete clean._origin;
    delete clean.isDemo;
    const blob = new Blob([JSON.stringify(clean, null, 2) + '\n'], {
      type: 'application/json;charset=utf-8'
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${clean.id || 'bible-quiz-pack'}.json`;
    document.body.append(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function renderSavedPacksList() {
    $('builtin-pack-count').textContent = String(state.builtInPacks.length);
    $('local-pack-count').textContent = String(state.localPacks.length);

    const originFilter = $('pack-origin-filter').value;
    const search = normalizeText($('pack-search').value);

    const visible = state.packs
      .filter(pack => {
        if (originFilter === 'local' && pack._origin === 'builtin') return false;
        if (originFilter === 'builtin' && pack._origin === 'local') return false;
        if (search) {
          const hay = normalizeText(
            `${pack.year} ${pack.department} ${pack.title} ${pack.id} ${pack.sourceFile} ${pack.originalFilename}`
          );
          if (!hay.includes(search)) return false;
        }
        return true;
      })
      .sort((a, b) => b.year - a.year || a.id.localeCompare(b.id));

    const list = $('saved-pack-list');
    list.replaceChildren();

    if (visible.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'muted';
      empty.style.margin = '4px 0 0';
      empty.textContent = '조건에 맞는 세트가 없습니다.';
      list.append(empty);
      return;
    }

    const frag = document.createDocumentFragment();
    visible.forEach(pack => {
      const row = document.createElement('div');
      row.className = 'pack-row';

      const info = document.createElement('div');
      info.className = 'pack-row-info';

      const title = document.createElement('div');
      title.className = 'pack-row-title';
      title.textContent = pack.title;

      const meta = document.createElement('div');
      meta.className = 'pack-row-meta';

      const vInfo = getVerificationBadgeInfo(pack);
      const vBadge = document.createElement('span');
      vBadge.className = `badge ${vInfo.cls}`;
      vBadge.textContent = vInfo.text;

      const originBadge = document.createElement('span');
      originBadge.className = 'badge badge-neutral';
      originBadge.textContent =
        pack._origin === 'builtin_override'
          ? '내장+로컬 검수본'
          : pack._origin === 'local'
            ? '로컬 가져옴'
            : '내장 자동추출';

      const verifiedQs = pack.questions.filter(q => q.verified).length;
      const filePart = pack.sourceFile ? ` · ${pack.sourceFile}` : '';
      const metaText = document.createElement('span');
      metaText.textContent = `${pack.year} · ${formatKind(pack.kind)} · ${pack.department} · ${pack.questions.length}문항 (대조 ${verifiedQs}/${pack.questions.length})${filePart}`;

      meta.append(vBadge, originBadge, metaText);

      const srcUrl = pack.source?.postUrl || pack.sourceUrl;
      if (srcUrl) {
        const srcLink = document.createElement('a');
        srcLink.href = srcUrl;
        srcLink.target = '_blank';
        srcLink.rel = 'noopener noreferrer';
        srcLink.textContent = '원본 게시물';
        meta.append(srcLink);
      }

      info.append(title, meta);

      const actions = document.createElement('div');
      actions.className = 'row';

      const playBtn = document.createElement('button');
      playBtn.type = 'button';
      playBtn.className = 'btn btn-primary btn-sm';
      playBtn.textContent = '풀기';
      playBtn.addEventListener('click', () => startQuiz(pack));

      const qaBtn = document.createElement('button');
      qaBtn.type = 'button';
      qaBtn.className = 'btn btn-secondary btn-sm';
      qaBtn.textContent = '원문 대조 검수';
      qaBtn.addEventListener('click', () => openQaReview(pack));

      const exportBtn = document.createElement('button');
      exportBtn.type = 'button';
      exportBtn.className = 'btn btn-ghost btn-sm';
      exportBtn.textContent = 'JSON 내보내기';
      exportBtn.addEventListener('click', () => exportPackJson(pack));

      actions.append(playBtn, qaBtn, exportBtn);

      if (pack._origin === 'builtin_override' || pack._origin === 'local') {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn btn-danger btn-sm';
        delBtn.textContent = pack._origin === 'builtin_override' ? '내장본 복원' : '삭제';
        delBtn.addEventListener('click', () => {
          const msg =
            pack._origin === 'builtin_override'
              ? `'${pack.title}'의 로컬 검수 수정본을 지우고 내장 자동추출본으로 복원할까요?`
              : `'${pack.title}' 세트를 브라우저 저장소에서 삭제할까요?`;
          if (!window.confirm(msg)) return;
          state.localPacks = state.localPacks.filter(p => p.id !== pack.id);
          saveLocalPacks();
          refreshSetup();
        });
        actions.append(delBtn);
      }

      row.append(info, actions);
      frag.append(row);
    });

    list.append(frag);
  }

  /* ---------- QA Review Workspace ---------- */

  function openQaReview(pack) {
    state.qaOriginalId = pack.id;
    state.qaPackDraft = JSON.parse(JSON.stringify(pack));
    renderQaReview();
    showScreen('qa-view');
  }

  function syncQaFormToDraft() {
    const draft = state.qaPackDraft;
    if (!draft) return;
    draft.source = draft.source || {};
    draft.review = draft.review || {};
    draft.review.checklist = draft.review.checklist || {};

    draft.source.postUrl = $('qa-source-url').value.trim();
    draft.sourceUrl = draft.source.postUrl;
    draft.source.answerPostUrl = $('qa-answer-url').value.trim();
    draft.source.fileName = $('qa-file-name').value.trim();
    draft.sourceFile = draft.source.fileName;
    draft.source.fileSha256 = $('qa-file-sha').value.trim();
    draft.source.revision = $('qa-revision').value.trim();
    draft.review.reviewedBy = $('qa-reviewer').value.trim();
    draft.review.notes = $('qa-notes').value;

    draft.review.checklist.promptMatchesOriginal = $('chk-prompt').checked;
    draft.review.checklist.choicesMatchOriginal = $('chk-choices').checked;
    draft.review.checklist.answerMatchesKey = $('chk-answer').checked;
    draft.review.checklist.scriptureVerified = $('chk-scripture').checked;
    draft.review.checklist.formattingChecked = $('chk-format').checked;
  }

  function updateQaGuardrailDisplay() {
    const draft = state.qaPackDraft;
    if (!draft) return;
    const missing = evaluatePromotionRequirements(draft);
    const verifiedCount = draft.questions.filter(q => q.verified).length;
    $('qa-q-progress').textContent = `${verifiedCount}/${draft.questions.length} 대조 완료`;

    const badgeInfo = getVerificationBadgeInfo(draft);
    $('qa-status-badge').textContent = badgeInfo.text;
    $('qa-status-badge').className = `badge ${badgeInfo.cls}`;

    const box = $('qa-guardrail-box');
    const promoteBtn = $('qa-promote');

    if (missing.length === 0) {
      box.className = 'inline-alert ok';
      box.textContent = draft.verified
        ? `검증 완료 상태입니다 (검수자: ${draft.review.reviewedBy}, 일시: ${draft.review.reviewedAt || '방금'}). JSON 내보내기 후 validate_pack.py --strict로 최종 확인하세요.`
        : '모든 원문 대조 요건이 충족되었습니다. [검증 완료로 승격] 버튼을 눌러 verified: true로 전환할 수 있습니다.';
      promoteBtn.disabled = false;
      promoteBtn.textContent = draft.verified ? '검증 완료 갱신' : '검증 완료로 승격';
    } else {
      box.className = 'inline-alert warn';
      box.style.whiteSpace = 'pre-wrap';
      box.textContent = `검증 완료(verified: true) 승격 전 남은 요건:\n- ${missing.join('\n- ')}`;
      promoteBtn.disabled = true;
      promoteBtn.textContent = '검증 완료로 승격';
      if (draft.verified) {
        draft.verified = false;
        draft.status = 'in_review';
      }
    }
  }

  function renderQaReview() {
    const draft = state.qaPackDraft;
    if (!draft) return;

    const origFilePart = draft.originalFilename ? ` · 원본명: ${draft.originalFilename}` : '';
    $('qa-subtitle').textContent = `${draft.year} · ${formatKind(draft.kind)} · ${draft.department} — ${draft.title} (${draft.id}${origFilePart})`;
    $('qa-source-url').value = draft.source?.postUrl || draft.sourceUrl || '';
    $('qa-answer-url').value = draft.source?.answerPostUrl || '';
    $('qa-file-name').value = draft.source?.fileName || draft.sourceFile || '';
    $('qa-file-sha').value = draft.source?.fileSha256 || '';
    $('qa-reviewer').value = draft.review?.reviewedBy || '';
    $('qa-revision').value = draft.source?.revision || '';
    $('qa-notes').value = draft.review?.notes || '';

    const c = draft.review?.checklist || {};
    $('chk-prompt').checked = Boolean(c.promptMatchesOriginal);
    $('chk-choices').checked = Boolean(c.choicesMatchOriginal);
    $('chk-answer').checked = Boolean(c.answerMatchesKey);
    $('chk-scripture').checked = Boolean(c.scriptureVerified);
    $('chk-format').checked = Boolean(c.formattingChecked);

    const list = $('qa-questions-list');
    list.replaceChildren();

    draft.questions.forEach((q, idx) => {
      const card = document.createElement('div');
      card.className = `qa-q-card ${q.verified ? 'verified-q' : 'unverified-q'}`;

      const topRow = document.createElement('div');
      topRow.className = 'row-between';

      const titleSpan = document.createElement('strong');
      titleSpan.textContent = `${idx + 1}번 (id: ${q.id} · ${q.type === 'choice' ? '객관식' : '단답형'} · ${formatPoints(q.points)}점)`;

      const checkLabel = document.createElement('label');
      checkLabel.className = 'checkbox-row';
      const checkInput = document.createElement('input');
      checkInput.type = 'checkbox';
      checkInput.checked = Boolean(q.verified);
      checkInput.addEventListener('change', () => {
        q.verified = checkInput.checked;
        if (draft.status === 'draft' && q.verified) draft.status = 'in_review';
        card.className = `qa-q-card ${q.verified ? 'verified-q' : 'unverified-q'}`;
        syncQaFormToDraft();
        updateQaGuardrailDisplay();
      });
      const checkText = document.createElement('span');
      checkText.textContent = '원문·정답지 대조 완료';
      checkLabel.append(checkInput, checkText);

      topRow.append(titleSpan, checkLabel);

      const promptP = document.createElement('p');
      promptP.style.margin = '0';
      promptP.style.whiteSpace = 'pre-wrap';
      promptP.textContent = q.prompt;

      card.append(topRow, promptP);

      if (q.sourceHint) {
        const hintP = document.createElement('span');
        hintP.className = 'muted';
        hintP.textContent = `출제 참고: ${q.sourceHint}`;
        card.append(hintP);
      }

      if (q.type === 'choice') {
        const ul = document.createElement('ul');
        ul.className = 'qa-choices-preview';
        const multiKeys = new Set(Array.isArray(q.answers) ? q.answers : []);
        q.choices.forEach((ch, ci) => {
          const isKey =
            q.answerMode === 'multi_any' || q.answerMode === 'multi_all'
              ? multiKeys.has(ci)
              : ci === q.answer;
          const li = document.createElement('li');
          if (isKey) li.className = 'is-key';
          li.textContent = `${CIRCLED_NUMS[ci] || `${ci + 1}.`} [인덱스 ${ci}] ${ch}${isKey ? '  ← 정답' : ''}`;
          ul.append(li);
        });
        card.append(ul);
      } else {
        const ansBox = document.createElement('div');
        ansBox.className = 'inline-alert ok';
        ansBox.style.marginTop = '0';
        ansBox.textContent = `허용 정답: ${(q.answers || []).join(' / ')}`;
        card.append(ansBox);
      }

      const flagsWrap = document.createElement('div');
      flagsWrap.className = 'flag-chips';
      FLAG_META.forEach(fm => {
        const chip = document.createElement('button');
        chip.type = 'button';
        const isActive = (q.flags || []).includes(fm.key);
        chip.className = `flag-chip ${fm.blocking ? 'blocking' : ''} ${isActive ? 'active' : ''}`;
        chip.textContent = `${fm.blocking ? '[차단] ' : ''}${fm.label}`;
        chip.addEventListener('click', () => {
          q.flags = q.flags || [];
          if (q.flags.includes(fm.key)) {
            q.flags = q.flags.filter(x => x !== fm.key);
          } else {
            q.flags.push(fm.key);
          }
          chip.classList.toggle('active');
          syncQaFormToDraft();
          updateQaGuardrailDisplay();
        });
        flagsWrap.append(chip);
      });

      const noteInput = document.createElement('input');
      noteInput.type = 'text';
      noteInput.placeholder = '문항별 검수 메모 (예: 원본 HWP 표/그림 대조 완료, 오탈자 수정)';
      noteInput.value = q.reviewNote || '';
      noteInput.addEventListener('input', () => {
        q.reviewNote = noteInput.value;
      });

      card.append(flagsWrap, noteInput);
      list.append(card);
    });

    updateQaGuardrailDisplay();
  }

  function persistQaDraft(promote = false) {
    syncQaFormToDraft();
    const draft = state.qaPackDraft;
    if (!draft) return;

    if (promote) {
      const missing = evaluatePromotionRequirements(draft);
      if (missing.length > 0) {
        updateQaGuardrailDisplay();
        return;
      }
      draft.verified = true;
      draft.status = 'verified';
      draft.review.reviewedAt = new Date().toISOString();
    } else {
      const anyVerified = draft.questions.some(q => q.verified);
      if (!draft.verified) {
        draft.status = anyVerified ? 'in_review' : 'draft';
      }
    }

    const copy = JSON.parse(JSON.stringify(draft));
    copy._origin = builtInIdSet.has(copy.id) ? 'builtin_override' : 'local';

    const idx = state.localPacks.findIndex(p => p.id === state.qaOriginalId);
    if (idx >= 0) {
      state.localPacks[idx] = copy;
    } else {
      state.localPacks.push(copy);
    }
    saveLocalPacks();
    refreshSetup();
    updateQaGuardrailDisplay();
  }

  /* ---------- Original Sources & Holdback Catalog ---------- */

  function initSourceCatalog() {
    state.catalog = buildCatalog();
    const extractedCnt = state.catalog.filter(c => c.queue === 'P1_verify_extracted').length;
    const holdbackCnt = state.catalog.length - extractedCnt;
    const q1Cnt = state.catalog.filter(c => c.queue === 'Q1_past_hwp_minor_errors').length;
    const q2Cnt = state.catalog.filter(c => c.queue === 'Q2_past_hwp_major_errors').length;
    const q3Cnt = state.catalog.filter(c => c.queue === 'Q3_2022_pdf_2col').length;
    const q4Cnt = state.catalog.filter(c => c.queue === 'Q4_expected_and_study_banks').length;
    const totalQ = state.builtInPacks.reduce((acc, p) => acc + p.questions.length, 0);

    $('source-count').textContent = String(state.catalog.length);
    if ($('holdback-summary-count')) $('holdback-summary-count').textContent = String(holdbackCnt);
    if ($('notice-extracted-sets')) $('notice-extracted-sets').textContent = String(extractedCnt);
    if ($('notice-extracted-questions')) $('notice-extracted-questions').textContent = totalQ.toLocaleString();
    if ($('notice-holdback-count')) $('notice-holdback-count').textContent = String(holdbackCnt);
    if ($('opt-origin-builtin')) $('opt-origin-builtin').textContent = `내장 자동추출 ${state.builtInPacks.length}세트`;

    $('header-catalog-badge').textContent =
      `원본 ${state.catalog.length}건 · 자동추출 ${extractedCnt}세트(${totalQ.toLocaleString()}문항, 검수 전) · 보류 ${holdbackCnt}건`;

    const banner = $('catalog-summary-banner');
    if (banner) {
      banner.textContent =
        `원본 ${state.catalog.length}개 파일은 별도 아카이브(성경고사_원본자료_2019-2026.zip)에 보관 중입니다. ` +
        `자동추출 탑재 ${extractedCnt}건(${totalQ.toLocaleString()}문항, 검수 전) · ` +
        `기출 HWP 소수오류 ${q1Cnt}건 · 기출 HWP 다수오류 ${q2Cnt}건 · ` +
        `2022 PDF 2단 배치 미변환 ${q3Cnt}건 · 예상문제 게시판 ${q4Cnt}건(복수정답·제외문항·배점 확인 필요).`;
    }

    const queueSel = $('source-queue-filter');
    const prevQueue = queueSel.value;
    queueSel.replaceChildren(
      new Option(`전체 상태 (${state.catalog.length}건)`, ''),
      new Option(`자동추출 탑재 · 검수 전 (${extractedCnt}건)`, 'P1_verify_extracted'),
      new Option(`검수 보류 전체 (${holdbackCnt}건)`, 'holdback_all'),
      new Option(`↳ 기출 HWP 소수오류 1~5건 (${q1Cnt}건)`, 'Q1_past_hwp_minor_errors'),
      new Option(`↳ 기출 HWP 다수오류 (${q2Cnt}건)`, 'Q2_past_hwp_major_errors'),
      new Option(`↳ 2022 PDF 2단 배치 미변환 (${q3Cnt}건)`, 'Q3_2022_pdf_2col'),
      new Option(`↳ 예상문제 게시판 (${q4Cnt}건)`, 'Q4_expected_and_study_banks')
    );
    queueSel.value = prevQueue;

    const years = [...new Set(state.catalog.map(s => s.year).filter(Boolean))].sort((a, b) => b - a);
    $('source-year-filter').replaceChildren(
      new Option('전체 연도', ''),
      ...years.map(y => new Option(`${y}년`, String(y)))
    );

    renderSources();
  }

  function renderSources() {
    const queueFilter = $('source-queue-filter').value;
    const yearFilter = $('source-year-filter').value;
    const catFilter = $('source-category-filter').value;
    const term = normalizeText($('source-filter').value);

    const visible = state.catalog.filter(item => {
      if (queueFilter === 'holdback_all') {
        if (item.queue === 'P1_verify_extracted') return false;
      } else if (queueFilter && item.queue !== queueFilter) {
        return false;
      }
      if (yearFilter && String(item.year) !== yearFilter) return false;
      if (catFilter && item.category !== catFilter) return false;
      if (term) {
        const hay = normalizeText(
          `${item.title} ${item.seq} ${item.revision} ${item.sourceFile} ${item.originalFilename} ${item.reasonText}`
        );
        if (!hay.includes(term)) return false;
      }
      return true;
    });

    $('source-visible-count').textContent = `표시 ${visible.length} / 전체 ${state.catalog.length}건`;

    const list = $('source-list');
    list.replaceChildren();

    if (visible.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'muted';
      empty.style.padding = '16px';
      empty.style.margin = '0';
      empty.textContent = '조건에 맞는 게시물이 없습니다.';
      list.append(empty);
      return;
    }

    const frag = document.createDocumentFragment();
    visible.forEach(item => {
      const row = document.createElement('div');
      row.className = 'source-row';

      const main = document.createElement('div');
      main.className = 'source-main';

      const a = document.createElement('a');
      a.href = item.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = item.title;

      const sub = document.createElement('span');
      sub.className = 'source-sub';
      sub.textContent = [item.category, item.seq ? `seq ${item.seq}` : '', item.reasonText]
        .filter(Boolean)
        .join(' · ');

      main.append(a, sub);

      const meta = document.createElement('div');
      meta.className = 'source-meta';

      const statusEl = document.createElement('span');
      statusEl.className = `badge ${item.statusBadgeCls}`;
      statusEl.textContent = item.statusLabel;
      meta.append(statusEl);

      if (item.revision) {
        const revEl = document.createElement('span');
        revEl.className = 'badge badge-warn';
        revEl.textContent = item.revision;
        meta.append(revEl);
      }

      if (item.packId) {
        const qaBtn = document.createElement('button');
        qaBtn.type = 'button';
        qaBtn.className = 'btn btn-ghost btn-sm';
        qaBtn.textContent = '검수';
        qaBtn.addEventListener('click', () => {
          const target = state.packs.find(p => p.id === item.packId);
          if (target) openQaReview(target);
        });
        meta.append(qaBtn);
      }

      row.append(main, meta);
      frag.append(row);
    });

    list.append(frag);
  }

  /* ---------- Event Wiring ---------- */

  function bindEvents() {
    $('kind-past').addEventListener('click', () => setKind('past'));
    $('kind-expected').addEventListener('click', () => setKind('expected'));
    $('kind').addEventListener('change', () => setKind($('kind').value));
    $('year').addEventListener('change', refreshSetup);
    $('department').addEventListener('change', refreshSetup);
    $('pack').addEventListener('change', refreshSetup);
    $('verified-only').addEventListener('change', refreshSetup);

    $('start').addEventListener('click', () => {
      const chosen = state.packs.find(p => p.id === $('pack').value);
      if (chosen) startQuiz(chosen);
    });

    $('open-selected-qa').addEventListener('click', () => {
      const chosen = state.packs.find(p => p.id === $('pack').value);
      if (chosen) openQaReview(chosen);
    });

    $('demo').addEventListener('click', () => startQuiz(DEMO_PACK));

    $('exit-quiz').addEventListener('click', () => {
      saveCurrentAnswer();
      const answered = state.activePack
        ? state.activePack.questions.filter((q, i) => q.answerMode !== 'excluded' && isAnswered(q, state.responses[i])).length
        : 0;
      if (answered > 0 && !window.confirm('현재 풀이 진행을 종료하고 시험 선택 화면으로 돌아갈까요?')) {
        return;
      }
      showScreen('setup');
      refreshSetup();
    });

    $('previous').addEventListener('click', () => {
      saveCurrentAnswer();
      if (state.index > 0) {
        state.index -= 1;
        $('submit-guard').classList.add('hidden');
        renderQuestion();
      }
    });

    $('next').addEventListener('click', handleNext);

    $('jump-unanswered').addEventListener('click', () => {
      const firstEmpty = state.activePack.questions.findIndex((q, i) => !isAnswered(q, state.responses[i]));
      if (firstEmpty >= 0) {
        state.index = firstEmpty;
        $('submit-guard').classList.add('hidden');
        renderQuestion();
      }
    });

    $('confirm-submit').addEventListener('click', () => {
      $('submit-guard').classList.add('hidden');
      gradeQuiz();
    });

    $('cancel-submit').addEventListener('click', () => {
      $('submit-guard').classList.add('hidden');
    });

    document.addEventListener('keydown', e => {
      if ($('quiz').classList.contains('hidden') || !state.activePack) return;
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const q = state.activePack.questions[state.index];
      if (q?.type === 'choice' && q.answerMode !== 'excluded' && /^[1-9]$/.test(e.key)) {
        const idx = Number(e.key) - 1;
        if (idx < q.choices.length) {
          const input = document.querySelector(`input[name="answer"][value="${idx}"]`);
          if (input) {
            input.checked = input.type === 'checkbox' ? !input.checked : true;
            input.dispatchEvent(new Event('change'));
          }
        }
      }
    });

    $('filter-wrong').addEventListener('click', () => {
      state.reviewFilter = 'wrong';
      renderReviewItems();
    });

    $('filter-all').addEventListener('click', () => {
      state.reviewFilter = 'all';
      renderReviewItems();
    });

    $('retry-wrong').addEventListener('click', () => {
      if (!state.lastResults) return;
      const missedQuestions = state.lastResults.items
        .filter(it => !it.isCorrect && !it.isExcluded)
        .map(it => it.question);
      if (missedQuestions.length === 0) return;
      const retryPack = {
        ...state.lastResults.pack,
        title: `${state.lastResults.pack.title} (오답 다시 풀기)`,
        questions: missedQuestions
      };
      startQuiz(retryPack, state.basePackForRetry);
    });

    $('retry-all').addEventListener('click', () => {
      if (state.basePackForRetry) {
        startQuiz(state.basePackForRetry, state.basePackForRetry);
      }
    });

    $('again').addEventListener('click', () => {
      showScreen('setup');
      refreshSetup();
    });

    $('import').addEventListener('change', async e => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        importJsonText(text);
      } catch (err) {
        showImportStatus(`파일을 읽지 못했습니다: ${err.message}`, 'danger');
      } finally {
        e.target.value = '';
      }
    });

    $('import-paste-btn').addEventListener('click', () => {
      const text = $('import-paste').value.trim();
      if (!text) {
        showImportStatus('붙여넣은 JSON 내용이 비어 있습니다.', 'warn');
        return;
      }
      importJsonText(text);
    });

    $('pack-origin-filter').addEventListener('change', renderSavedPacksList);
    $('pack-search').addEventListener('input', renderSavedPacksList);

    [
      'qa-source-url',
      'qa-answer-url',
      'qa-file-name',
      'qa-file-sha',
      'qa-reviewer',
      'qa-revision',
      'qa-notes',
      'chk-prompt',
      'chk-choices',
      'chk-answer',
      'chk-scripture',
      'chk-format'
    ].forEach(id => {
      const el = $(id);
      const evt = el.type === 'checkbox' ? 'change' : 'input';
      el.addEventListener(evt, () => {
        syncQaFormToDraft();
        updateQaGuardrailDisplay();
      });
    });

    $('qa-save').addEventListener('click', () => {
      persistQaDraft(false);
      $('qa-guardrail-box').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });

    $('qa-promote').addEventListener('click', () => {
      persistQaDraft(true);
    });

    $('qa-export').addEventListener('click', () => {
      syncQaFormToDraft();
      if (state.qaPackDraft) exportPackJson(state.qaPackDraft);
    });

    $('qa-close').addEventListener('click', () => {
      showScreen('setup');
      refreshSetup();
    });

    $('source-queue-filter').addEventListener('change', renderSources);
    $('source-year-filter').addEventListener('change', renderSources);
    $('source-category-filter').addEventListener('change', renderSources);
    $('source-filter').addEventListener('input', renderSources);
  }

  /* ---------- Cross-Platform PWA Support ---------- */

  function initPwa() {
    const installBtn = $('pwa-install-btn');
    const statusPill = $('pwa-status-pill');
    const guideEl = $('pwa-install-guide');
    const guideEnv = $('pwa-guide-env');
    const guideClose = $('pwa-guide-close');
    if (!installBtn || !guideEl) return;

    const isSecureForSw =
      location.protocol === 'https:' ||
      location.hostname === 'localhost' ||
      location.hostname === '127.0.0.1';

    const isStandalone = () =>
      window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;

    let deferredPrompt = null;

    function updatePwaStatus() {
      const offline = !navigator.onLine;
      if (isStandalone()) {
        installBtn.classList.add('hidden');
        guideEl.classList.add('hidden');
        statusPill.textContent = offline ? '오프라인 앱 실행 중' : '앱 모드 · 오프라인 지원';
        statusPill.classList.remove('hidden');
      } else if (offline) {
        statusPill.textContent = '오프라인 실행 중';
        statusPill.classList.remove('hidden');
      } else {
        statusPill.classList.add('hidden');
      }
    }

    if ('serviceWorker' in navigator && isSecureForSw) {
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(() => {
          // Non-fatal if browser blocks SW registration
        });
      });
    }

    window.addEventListener('beforeinstallprompt', e => {
      e.preventDefault();
      deferredPrompt = e;
      installBtn.textContent = '앱으로 설치';
      installBtn.classList.remove('hidden');
    });

    window.addEventListener('appinstalled', () => {
      deferredPrompt = null;
      guideEl.classList.add('hidden');
      updatePwaStatus();
    });

    window.addEventListener('online', updatePwaStatus);
    window.addEventListener('offline', updatePwaStatus);

    installBtn.addEventListener('click', async () => {
      if (deferredPrompt) {
        deferredPrompt.prompt();
        try {
          await deferredPrompt.userChoice;
        } catch {
          // Ignore dismissed prompt
        }
        deferredPrompt = null;
        updatePwaStatus();
        return;
      }

      if (guideEnv) {
        guideEnv.textContent = isSecureForSw
          ? '현재 브라우저에서는 아래 기기별 안내대로 설치하면 인터넷 없이도 앱처럼 바로 실행할 수 있습니다.'
          : '로컬 파일(file://)로 열려 있습니다. GitHub Pages(HTTPS) 주소로 열면 스마트폰과 컴퓨터에 앱으로 설치할 수 있습니다.';
      }
      guideEl.classList.toggle('hidden');
    });

    if (guideClose) {
      guideClose.addEventListener('click', () => guideEl.classList.add('hidden'));
    }

    updatePwaStatus();
  }

  rebuildMergedPacks();
  initSourceCatalog();
  bindEvents();
  refreshSetup();
  initPwa();
})();

