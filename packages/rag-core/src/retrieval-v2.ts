import type {
  AnyLocation,
  CitationV2,
  EvidenceOrigin,
  GateReason,
  GateStatus,
  RetrievalPolicy,
  ReviewStatus,
} from '@pinrag/shared';
import {
  computeBm25Score,
  countTermFrequencies,
  extractQueryTerms,
  getRequiredTerms,
  tokenizeText,
} from './tokenizer.js';

export interface CandidateV2 {
  id: string;
  documentId: string;
  displayName: string;
  key?: string;
  versionId: string;
  knowledgeBaseId?: string;
  text: string;
  location: AnyLocation;
  similarity: number;
  bm25Raw?: number;
  evidenceOrigin: EvidenceOrigin;
  reviewStatus: ReviewStatus;
  engine?: string;
  engineVersion?: string;
  ocrConfidence?: number | null;
  cropAssetId?: string | null;
  verifier?: string | null;
}

export interface DiagnosticCandidate {
  id: string;
  documentId: string;
  displayName: string;
  versionId: string;
  text: string;
  location: AnyLocation;
  evidenceOrigin: EvidenceOrigin;
  reviewStatus: ReviewStatus;
  bm25Raw: number;
  bm25Norm: number;
  vectorSimilarity: number;
  rerankScore: number | null;
  finalScore: number;
  termCoverage: number;
  allRequiredMatched: boolean;
  missingCode: boolean;
  missingTerms: string[];
  filteredReason: string | null;
  rank: number;
}

export interface RetrievalDiagnostics {
  query: string;
  queryTerms: string[];
  requiredTerms: string[];
  statsScope: string;
  corpusDocCount: number;
  avgDocLength: number;
  bm25Max: number;
  candidates: DiagnosticCandidate[];
  filteredOut: Array<{ id: string; displayName: string; reason: string }>;
  ambiguityCheck: {
    unboundedConflictCount: number;
    conflictCandidateIds: string[];
    ambiguous: boolean;
    checkedBeyondTopK: boolean;
  };
  gate: {
    status: GateStatus;
    reason: GateReason;
    answer: string | null;
    generationCalled: boolean;
    rerankCalled: boolean;
    explanation: string;
  };
  citations: CitationV2[];
  durationMs: number;
}

export interface AmbiguityExternalResult {
  conflictCount: number;
  conflictIds: string[];
}

export function isOriginEligibleForGreen(origin: EvidenceOrigin, review: ReviewStatus): boolean {
  if (review === 'rejected') return false;
  if (origin === 'native_text' || origin === 'human_curated') return true;
  if (origin === 'ocr_text' || origin === 'vlm_description') {
    return review === 'approved';
  }
  // graph_relation and synthesized_text can NEVER directly support green / SUPPORTED
  return false;
}

/**
 * Multi-turn ambiguity detector: prevents silently guessing antecedents like "它" or "上述规则".
 */
export function resolveMultiTurnQuery(
  question: string,
  history: Array<{ role: 'user' | 'assistant'; content: string; resolvedQuery?: string }>,
): { resolvedQuery: string; needsClarification: boolean; clarificationPrompt: string | null } {
  const trimmed = question.trim();
  const hasPronoun = /^(它|它们|这个|那个|上述规则|上述条款|该条款|这条|那条|那它|它的|其)/.test(trimmed) ||
    /(它|上述规则|上述条款|该规则|该条款)/.test(trimmed);
  if (!hasPronoun) {
    return { resolvedQuery: trimmed, needsClarification: false, clarificationPrompt: null };
  }
  // Only consider user turns (NEVER treat prior assistant answers as evidence!)
  const userTurns = history.filter((h) => h.role === 'user').map((h) => h.content.trim()).filter(Boolean);
  if (userTurns.length === 0) {
    return {
      resolvedQuery: trimmed,
      needsClarification: true,
      clarificationPrompt: '当前问题包含指代词（如“它/上述规则”），但缺少可唯一对应的历史提问，请补充具体对象或编号。',
    };
  }
  // Extract alphanumeric codes or quoted terms from prior user turns to check unique antecedent
  const recent = userTurns.slice(-3);
  const entities = new Set<string>();
  for (const turn of recent) {
    const matches = turn.match(/[A-Za-z]+[-_]\d+|\b[A-Z]{2,}\d*\b/g) ?? [];
    for (const m of matches) entities.add(m);
  }
  if (entities.size > 1) {
    return {
      resolvedQuery: trimmed,
      needsClarification: true,
      clarificationPrompt: `历史提问中出现多个可能指代对象（${[...entities].join('、')}），请明确你要查询的具体对象。`,
    };
  }
  const antecedent = entities.size === 1 ? [...entities][0] : recent[recent.length - 1];
  return {
    resolvedQuery: `${antecedent} ${trimmed}`,
    needsClarification: false,
    clarificationPrompt: null,
  };
}

export async function decideV2(
  question: string,
  docs: CandidateV2[],
  options: {
    policy?: Partial<RetrievalPolicy>;
    rerank?: (query: string, texts: string[]) => Promise<number[]>;
    generate?: (query: string, evidence: string) => Promise<string>;
    skipGeneration?: boolean;
    externalBm25Stats?: { docCount: number; avgDocLength: number; bm25Max?: number };
    externalAmbiguity?: AmbiguityExternalResult;
    statsScope?: string;
  } = {},
): Promise<RetrievalDiagnostics> {
  const started = Date.now();
  const policy: RetrievalPolicy = {
    mode: options.policy?.mode ?? 'hybrid',
    topK: options.policy?.topK ?? 10,
    candidatePool: options.policy?.candidatePool ?? 50,
    bm25Weight: options.policy?.bm25Weight ?? 0.6,
    vectorWeight: options.policy?.vectorWeight ?? 0.4,
    rerankEnabled: options.policy?.rerankEnabled ?? true,
    rerankWeight: options.policy?.rerankWeight ?? 0.6,
    minCoverage: options.policy?.minCoverage ?? 0.42,
    strongCoverage: options.policy?.strongCoverage ?? 0.8,
    minScore: options.policy?.minScore ?? 0.45,
  };

  const terms = extractQueryTerms(question);
  const required = getRequiredTerms(terms);
  const filteredOut: Array<{ id: string; displayName: string; reason: string }> = [];

  // Filter out rejected evidence strictly before ranking or rerank
  const eligibleDocs = docs.filter((d) => {
    if (d.reviewStatus === 'rejected') {
      filteredOut.push({ id: d.id, displayName: d.displayName, reason: 'REVIEW_REJECTED' });
      return false;
    }
    return true;
  });

  if (!terms.length || !eligibleDocs.length) {
    return {
      query: question,
      queryTerms: terms,
      requiredTerms: required,
      statsScope: options.statsScope ?? 'authorized_query_scope',
      corpusDocCount: options.externalBm25Stats?.docCount ?? eligibleDocs.length,
      avgDocLength: options.externalBm25Stats?.avgDocLength ?? 0,
      bm25Max: 0,
      candidates: [],
      filteredOut,
      ambiguityCheck: {
        unboundedConflictCount: 0,
        conflictCandidateIds: [],
        ambiguous: false,
        checkedBeyondTopK: Boolean(options.externalAmbiguity),
      },
      gate: {
        status: 'red',
        reason: 'NO_EVIDENCE',
        answer: null,
        generationCalled: false,
        rerankCalled: false,
        explanation: !terms.length ? '问题未包含有效检索词项' : '授权范围内没有可用候选切片',
      },
      citations: [],
      durationMs: Date.now() - started,
    };
  }

  // Compute in-memory BM25 stats when SQL stats not supplied
  const df = new Map<string, number>();
  const rows = eligibleDocs.map((doc) => {
    const words = tokenizeText(doc.text);
    const counts = countTermFrequencies(words);
    for (const t of counts.keys()) df.set(t, (df.get(t) ?? 0) + 1);
    return { doc, counts, length: words.length };
  });
  const docCount = options.externalBm25Stats?.docCount ?? rows.length;
  const avgDocLength =
    options.externalBm25Stats?.avgDocLength ??
    (rows.reduce((sum, r) => sum + r.length, 0) / rows.length || 1);

  const scoredAll = rows.map(({ doc, counts, length }) => {
    const bm25Raw =
      typeof doc.bm25Raw === 'number'
        ? doc.bm25Raw
        : computeBm25Score(terms, counts, length, avgDocLength, docCount, df);
    const missingTerms = terms.filter((t) => !counts.has(t));
    const termCoverage = (terms.length - missingTerms.length) / terms.length;
    const allRequiredMatched = required.every((t) => counts.has(t));
    const missingCode = required.some((t) => /\d/.test(t) && !counts.has(t));
    return { doc, bm25Raw, termCoverage, allRequiredMatched, missingCode, missingTerms };
  });

  const bm25Max =
    options.externalBm25Stats?.bm25Max ?? (Math.max(...scoredAll.map((r) => r.bm25Raw)) || 1);

  const passedFilter = [];
  for (const r of scoredAll) {
    if (r.missingCode) {
      filteredOut.push({
        id: r.doc.id,
        displayName: r.doc.displayName,
        reason: 'MISSING_REQUIRED_CODE',
      });
      continue;
    }
    if (r.termCoverage < policy.minCoverage) {
      filteredOut.push({
        id: r.doc.id,
        displayName: r.doc.displayName,
        reason: `LOW_COVERAGE:${r.termCoverage.toFixed(2)}<${policy.minCoverage}`,
      });
      continue;
    }
    const bm25Norm = bm25Max > 0 ? r.bm25Raw / bm25Max : 0;
    const vecSim = Math.max(0, r.doc.similarity);
    let baseScore = 0;
    if (policy.mode === 'keyword') baseScore = bm25Norm;
    else if (policy.mode === 'vector') baseScore = vecSim;
    else baseScore = policy.bm25Weight * bm25Norm + policy.vectorWeight * vecSim;

    passedFilter.push({
      ...r,
      bm25Norm,
      vectorSimilarity: vecSim,
      rerankScore: null as number | null,
      finalScore: baseScore,
    });
  }

  passedFilter.sort((a, b) => b.finalScore - a.finalScore || a.doc.id.localeCompare(b.doc.id));

  if (!passedFilter.length) {
    return {
      query: question,
      queryTerms: terms,
      requiredTerms: required,
      statsScope: options.statsScope ?? 'authorized_query_scope',
      corpusDocCount: docCount,
      avgDocLength,
      bm25Max,
      candidates: [],
      filteredOut,
      ambiguityCheck: {
        unboundedConflictCount: 0,
        conflictCandidateIds: [],
        ambiguous: false,
        checkedBeyondTopK: Boolean(options.externalAmbiguity),
      },
      gate: {
        status: 'red',
        reason: 'NO_EVIDENCE',
        answer: null,
        generationCalled: false,
        rerankCalled: false,
        explanation: '全部候选因缺失编码词项或词项覆盖率低于阈值被前置排除，未调用最终生成模型',
      },
      citations: [],
      durationMs: Date.now() - started,
    };
  }

  const topK = passedFilter.slice(0, policy.topK);
  let rerankCalled = false;
  if (policy.rerankEnabled && options.rerank) {
    const scores = await options.rerank(
      question,
      topK.map((r) => r.doc.text),
    );
    rerankCalled = true;
    topK.forEach((r, i) => {
      r.rerankScore = scores[i];
      r.finalScore = (1 - policy.rerankWeight) * r.finalScore + policy.rerankWeight * scores[i];
    });
    topK.sort((a, b) => b.finalScore - a.finalScore || a.doc.id.localeCompare(b.doc.id));
  }

  const best = topK[0];

  // CRITICAL (ADR-001): Ambiguity check scans ALL `passedFilter` (NOT just topK!)
  // AND incorporates any unbounded SQL conflict result when querying >5,000 chunks.
  const localConflicts = passedFilter.filter(
    (r) =>
      r.doc.id !== best.doc.id && r.allRequiredMatched && r.termCoverage >= policy.strongCoverage,
  );
  const externalConflicts = options.externalAmbiguity;
  const totalConflictCount = externalConflicts
    ? Math.max(externalConflicts.conflictCount, localConflicts.length + (best.allRequiredMatched && best.termCoverage >= policy.strongCoverage ? 1 : 0))
    : localConflicts.length + (best.allRequiredMatched && best.termCoverage >= policy.strongCoverage ? 1 : 0);
  const conflictIds = externalConflicts
    ? [...new Set([...localConflicts.map((c) => c.doc.id), ...externalConflicts.conflictIds.filter((id) => id !== best.doc.id)])]
    : localConflicts.map((c) => c.doc.id);
  const ambiguous = totalConflictCount > 1 && best.allRequiredMatched && best.termCoverage >= policy.strongCoverage
    ? true
    : localConflicts.length > 0;

  const diagnosticCandidates: DiagnosticCandidate[] = topK.map((r, i) => ({
    id: r.doc.id,
    documentId: r.doc.documentId,
    displayName: r.doc.displayName,
    versionId: r.doc.versionId,
    text: r.doc.text,
    location: r.doc.location,
    evidenceOrigin: r.doc.evidenceOrigin,
    reviewStatus: r.doc.reviewStatus,
    bm25Raw: Number(r.bm25Raw.toFixed(6)),
    bm25Norm: Number(r.bm25Norm.toFixed(6)),
    vectorSimilarity: Number(r.vectorSimilarity.toFixed(6)),
    rerankScore: r.rerankScore !== null ? Number(r.rerankScore.toFixed(6)) : null,
    finalScore: Number(r.finalScore.toFixed(6)),
    termCoverage: Number(r.termCoverage.toFixed(4)),
    allRequiredMatched: r.allRequiredMatched,
    missingCode: r.missingCode,
    missingTerms: r.missingTerms,
    filteredReason: null,
    rank: i + 1,
  }));

  const toCitation = (doc: CandidateV2): CitationV2 => ({
    id: doc.id,
    documentId: doc.documentId,
    displayName: doc.displayName,
    key: doc.key,
    versionId: doc.versionId,
    knowledgeBaseId: doc.knowledgeBaseId,
    text: doc.text,
    location: doc.location,
    evidenceOrigin: doc.evidenceOrigin,
    reviewStatus: doc.reviewStatus,
    engine: doc.engine,
    engineVersion: doc.engineVersion,
    ocrConfidence: doc.ocrConfidence ?? null,
    cropAssetId: doc.cropAssetId ?? null,
    verifier: doc.verifier ?? null,
    active: true,
    verifiedAt: new Date().toISOString(),
  });

  const topCitations = topK.slice(0, 3).map((r) => toCitation(r.doc));

  // Gate 1: missing required terms, low coverage, ambiguity, or score below threshold
  if (
    !best.allRequiredMatched ||
    best.termCoverage < policy.strongCoverage ||
    ambiguous ||
    best.finalScore < policy.minScore
  ) {
    const reason: GateReason = ambiguous ? 'AMBIGUOUS' : 'PARTIAL';
    const explanation = ambiguous
      ? `全量冲突检查发现 ${totalConflictCount} 条满足高覆盖条件的候选切片（含 Top-K 外检查），禁止直答`
      : !best.allRequiredMatched
        ? `最佳候选缺少必须词项（${best.missingTerms.join('、')}）`
        : best.termCoverage < policy.strongCoverage
          ? `词项覆盖率 ${best.termCoverage.toFixed(2)} 低于直答阈值 ${policy.strongCoverage}`
          : `综合得分 ${best.finalScore.toFixed(3)} 低于直答阈值 ${policy.minScore}`;
    return {
      query: question,
      queryTerms: terms,
      requiredTerms: required,
      statsScope: options.statsScope ?? 'authorized_query_scope',
      corpusDocCount: docCount,
      avgDocLength,
      bm25Max,
      candidates: diagnosticCandidates,
      filteredOut,
      ambiguityCheck: {
        unboundedConflictCount: totalConflictCount,
        conflictCandidateIds: conflictIds.slice(0, 20),
        ambiguous,
        checkedBeyondTopK: true,
      },
      gate: {
        status: 'yellow',
        reason,
        answer: null,
        generationCalled: false,
        rerankCalled,
        explanation,
      },
      citations: topCitations,
      durationMs: Date.now() - started,
    };
  }

  // Gate 2: strict evidenceOrigin / reviewStatus eligibility (§3.1.2)
  // Unreviewed OCR, unreviewed VLM descriptions, graph relations, and synthesized text
  // are STRICTLY prohibited from supporting green / SUPPORTED even on verbatim match!
  if (!isOriginEligibleForGreen(best.doc.evidenceOrigin, best.doc.reviewStatus)) {
    return {
      query: question,
      queryTerms: terms,
      requiredTerms: required,
      statsScope: options.statsScope ?? 'authorized_query_scope',
      corpusDocCount: docCount,
      avgDocLength,
      bm25Max,
      candidates: diagnosticCandidates,
      filteredOut,
      ambiguityCheck: {
        unboundedConflictCount: totalConflictCount,
        conflictCandidateIds: conflictIds.slice(0, 20),
        ambiguous: false,
        checkedBeyondTopK: true,
      },
      gate: {
        status: 'yellow',
        reason: 'UNVERIFIED',
        answer: null,
        generationCalled: false,
        rerankCalled,
        explanation: `候选来源类型为 ${best.doc.evidenceOrigin}（复核状态：${best.doc.reviewStatus}），未经人工复核确认前不得标绿直答`,
      },
      citations: [toCitation(best.doc)],
      durationMs: Date.now() - started,
    };
  }

  if (options.skipGeneration) {
    return {
      query: question,
      queryTerms: terms,
      requiredTerms: required,
      statsScope: options.statsScope ?? 'authorized_query_scope',
      corpusDocCount: docCount,
      avgDocLength,
      bm25Max,
      candidates: diagnosticCandidates,
      filteredOut,
      ambiguityCheck: {
        unboundedConflictCount: totalConflictCount,
        conflictCandidateIds: conflictIds.slice(0, 20),
        ambiguous: false,
        checkedBeyondTopK: true,
      },
      gate: {
        status: 'green',
        reason: 'SUPPORTED',
        answer: best.doc.text,
        generationCalled: false,
        rerankCalled,
        explanation: '检索前置诊断通过（未调用最终生成模型）',
      },
      citations: [toCitation(best.doc)],
      durationMs: Date.now() - started,
    };
  }

  const generationCalled = Boolean(options.generate);
  const generatedText = options.generate
    ? await options.generate(question, best.doc.text)
    : best.doc.text;

  if (generatedText !== best.doc.text) {
    return {
      query: question,
      queryTerms: terms,
      requiredTerms: required,
      statsScope: options.statsScope ?? 'authorized_query_scope',
      corpusDocCount: docCount,
      avgDocLength,
      bm25Max,
      candidates: diagnosticCandidates,
      filteredOut,
      ambiguityCheck: {
        unboundedConflictCount: totalConflictCount,
        conflictCandidateIds: conflictIds.slice(0, 20),
        ambiguous: false,
        checkedBeyondTopK: true,
      },
      gate: {
        status: 'yellow',
        reason: 'UNVERIFIED',
        answer: null,
        generationCalled,
        rerankCalled,
        explanation: '生成结果未与唯一来源切片逐字一致，已拦截并降级为黄标核对',
      },
      citations: [toCitation(best.doc)],
      durationMs: Date.now() - started,
    };
  }

  return {
    query: question,
    queryTerms: terms,
    requiredTerms: required,
    statsScope: options.statsScope ?? 'authorized_query_scope',
    corpusDocCount: docCount,
    avgDocLength,
    bm25Max,
    candidates: diagnosticCandidates,
    filteredOut,
    ambiguityCheck: {
      unboundedConflictCount: totalConflictCount,
      conflictCandidateIds: conflictIds.slice(0, 20),
      ambiguous: false,
      checkedBeyondTopK: true,
    },
    gate: {
      status: 'green',
      reason: 'SUPPORTED',
      answer: generatedText,
      generationCalled,
      rerankCalled,
      explanation: '单一有效原文来源满足全部关键词、覆盖率、无全量冲突且通过逐字核验',
    },
    citations: [toCitation(best.doc)],
    durationMs: Date.now() - started,
  };
}
