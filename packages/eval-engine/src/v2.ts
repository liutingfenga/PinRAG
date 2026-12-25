import { z } from 'zod';
import { answerV2, gateReason, gateStatus, type AnswerV2 } from '@pinrag/shared';

export const evalCaseV2Schema = z.object({
  id: z.string().optional(),
  question: z.string().trim().min(1).max(500),
  expectedStatus: gateStatus,
  expectedReason: gateReason.optional(),
  targetDocumentId: z.string().uuid().optional(),
  targetKey: z.string().optional(),
  targetVersionId: z.string().uuid().optional(),
  expectedLocation: z
    .object({
      kind: z.string(),
      sheet: z.string().optional(),
      row: z.number().int().positive().optional(),
      page: z.number().int().positive().optional(),
      paragraph: z.number().int().positive().optional(),
      line: z.number().int().positive().optional(),
    })
    .optional(),
  expectedFragment: z.string().optional(),
  tags: z.array(z.string()).default([]),
  sourceRequestId: z.string().optional(),
});
export type EvalCaseV2 = z.infer<typeof evalCaseV2Schema>;

export const evalSnapshotV2Schema = z.object({
  corpusVersions: z.record(z.string(), z.string()),
  indexRevisionId: z.string().nullable(),
  modelProfile: z.string(),
  policyRevisionId: z.string().nullable(),
  workflowRevisionId: z.string().nullable().default(null),
  annotationRevision: z.number().int().nonnegative(),
  metadataRevision: z.number().int().nonnegative(),
  graphRevision: z.number().int().nonnegative(),
  actorUserId: z.string().nullable(),
  workspaceId: z.string(),
  knowledgeBaseIds: z.array(z.string()),
  aclRevision: z.number().int().nonnegative(),
});
export type EvalSnapshotV2 = z.infer<typeof evalSnapshotV2Schema>;

export interface RatioMetric {
  numerator: number;
  denominator: number;
  ratio: number | null;
}

export interface EvalCaseResultV2 {
  caseId: string;
  question: string;
  expectedStatus: 'green' | 'yellow' | 'red';
  actualStatus: 'green' | 'yellow' | 'red';
  actualReason: string;
  located: boolean;
  versionError: boolean;
  missedCitation: boolean;
  supportedContractOk: boolean;
  pass: boolean;
  durationMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
  requestId: string;
  citationIds: string[];
}

export interface EvalMetricsV2 {
  overallPassRate: RatioMetric;
  greenPrecision: RatioMetric;
  greenCoverage: RatioMetric;
  outOfScopeRefusalRate: RatioMetric;
  missedCitationRate: RatioMetric;
  locationAccuracy: RatioMetric;
  versionErrors: number;
  confusionMatrix: Record<'green' | 'yellow' | 'red', Record<'green' | 'yellow' | 'red', number>>;
  p50LatencyMs: number | null;
  p95LatencyMs: number | null;
  totalInputTokens: number | null;
  totalOutputTokens: number | null;
  isDemoSet: boolean;
}

function ratio(numerator: number, denominator: number): RatioMetric {
  return { numerator, denominator, ratio: denominator > 0 ? numerator / denominator : null };
}

function percentile(values: number[], p: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

export function migrateGoldenV1ToV2(
  legacyRows: unknown,
  docKeyToId: Record<string, string> = {},
): EvalCaseV2[] {
  if (!Array.isArray(legacyRows)) throw Error('INVALID_GOLDEN_ARRAY');
  return legacyRows.map((row, idx) => {
    const [question, expected, key, pos, fragment] = row as [
      string,
      'green' | 'yellow' | 'red',
      string?,
      number?,
      string?,
    ];
    if (expected === 'red') {
      return {
        id: `golden-${idx + 1}`,
        question,
        expectedStatus: 'red',
        tags: ['sample-demo', 'out-of-scope'],
      };
    }
    const loc =
      key === 'support'
        ? { kind: 'xlsx', sheet: '客服响应', row: pos }
        : key === 'contract' || key === 'helpdesk'
          ? { kind: 'docx', paragraph: pos }
          : { kind: 'pdf', page: pos };
    return {
      id: `golden-${idx + 1}`,
      question,
      expectedStatus: expected,
      targetKey: key,
      targetDocumentId: key ? docKeyToId[key] : undefined,
      expectedLocation: loc,
      expectedFragment: fragment,
      tags: ['sample-demo', key === 'support' || key === 'helpdesk' ? 'customer-service' : 'contract'],
    };
  });
}

export function exportCasesToCsv(cases: EvalCaseV2[]): string {
  const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const header = [
    'question',
    'expectedStatus',
    'expectedReason',
    'targetKey',
    'locationKind',
    'sheet',
    'row',
    'page',
    'paragraph',
    'expectedFragment',
    'tags',
  ].join(',');
  const lines = cases.map((c) =>
    [
      c.question,
      c.expectedStatus,
      c.expectedReason ?? '',
      c.targetKey ?? '',
      c.expectedLocation?.kind ?? '',
      c.expectedLocation?.sheet ?? '',
      c.expectedLocation?.row ?? '',
      c.expectedLocation?.page ?? '',
      c.expectedLocation?.paragraph ?? '',
      c.expectedFragment ?? '',
      c.tags.join(';'),
    ]
      .map(esc)
      .join(','),
  );
  return [header, ...lines].join('\n');
}

export function parseCasesFromCsv(csv: string): EvalCaseV2[] {
  const lines = csv.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return [];
  const parseLine = (line: string) => {
    const fields: string[] = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"' && inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = !inQuotes;
      } else if (ch === ',' && !inQuotes) {
        fields.push(cur);
        cur = '';
      } else {
        cur += ch;
      }
    }
    fields.push(cur);
    return fields;
  };
  const headers = parseLine(lines[0]);
  return lines.slice(1).map((line) => {
    const cols = parseLine(line);
    const get = (k: string) => cols[headers.indexOf(k)]?.trim() ?? '';
    const locKind = get('locationKind');
    const row = get('row');
    const page = get('page');
    const paragraph = get('paragraph');
    return evalCaseV2Schema.parse({
      question: get('question'),
      expectedStatus: get('expectedStatus'),
      expectedReason: get('expectedReason') || undefined,
      targetKey: get('targetKey') || undefined,
      expectedLocation: locKind
        ? {
            kind: locKind,
            sheet: get('sheet') || undefined,
            row: row ? Number(row) : undefined,
            page: page ? Number(page) : undefined,
            paragraph: paragraph ? Number(paragraph) : undefined,
          }
        : undefined,
      expectedFragment: get('expectedFragment') || undefined,
      tags: get('tags') ? get('tags').split(';').filter(Boolean) : [],
    });
  });
}

function matchLocation(actual: Record<string, unknown>, expected: NonNullable<EvalCaseV2['expectedLocation']>): boolean {
  if (actual.kind !== expected.kind) return false;
  if (expected.sheet !== undefined && actual.sheet !== expected.sheet) return false;
  if (expected.row !== undefined && actual.row !== expected.row) return false;
  if (expected.page !== undefined && actual.page !== expected.page) return false;
  if (expected.paragraph !== undefined && actual.paragraph !== expected.paragraph) return false;
  if (expected.line !== undefined && actual.line !== expected.line) return false;
  return true;
}

export async function evaluateV2(
  cases: EvalCaseV2[],
  askFn: (question: string) => Promise<AnswerV2>,
  options: { isDemoSet?: boolean } = {},
): Promise<{ results: EvalCaseResultV2[]; metrics: EvalMetricsV2 }> {
  const results: EvalCaseResultV2[] = [];
  for (let i = 0; i < cases.length; i++) {
    const c = cases[i];
    const started = Date.now();
    const res = answerV2.parse(await askFn(c.question));
    const durationMs = res.calls?.durationMs || Date.now() - started;

    const expectsSource = c.expectedStatus !== 'red' && Boolean(c.targetDocumentId || c.targetKey || c.expectedLocation || c.expectedFragment);
    let located = !expectsSource ? res.citations.length === 0 : false;
    let versionError = false;
    let missedCitation = false;

    if (expectsSource) {
      if (res.citations.length === 0) {
        missedCitation = true;
      } else {
        located = res.citations.some((cit) => {
          if (c.targetDocumentId && cit.documentId !== c.targetDocumentId) return false;
          if (c.targetKey && cit.key !== c.targetKey) return false;
          if (c.targetVersionId && cit.versionId !== c.targetVersionId) {
            versionError = true;
            return false;
          }
          if (c.expectedFragment && !cit.text.includes(c.expectedFragment)) return false;
          if (c.expectedLocation && !matchLocation(cit.location as Record<string, unknown>, c.expectedLocation)) {
            return false;
          }
          return true;
        });
      }
    }

    const supportedContractOk =
      res.status === 'green'
        ? res.citations.length === 1 && res.answer === res.citations[0].text
        : res.answer === null && (res.status !== 'red' || !res.generationCalled);

    const reasonOk = !c.expectedReason || c.expectedReason === res.reason;
    const pass =
      res.status === c.expectedStatus && reasonOk && located && supportedContractOk;

    results.push({
      caseId: c.id ?? `case-${i + 1}`,
      question: c.question,
      expectedStatus: c.expectedStatus,
      actualStatus: res.status,
      actualReason: res.reason,
      located,
      versionError,
      missedCitation,
      supportedContractOk,
      pass,
      durationMs,
      inputTokens: res.calls?.inputTokens ?? null,
      outputTokens: res.calls?.outputTokens ?? null,
      requestId: res.requestId,
      citationIds: res.citations.map((cit) => cit.id),
    });
  }

  return { results, metrics: computeMetrics(results, options.isDemoSet ?? false) };
}

export function computeMetrics(results: EvalCaseResultV2[], isDemoSet = false): EvalMetricsV2 {
  const confusionMatrix: EvalMetricsV2['confusionMatrix'] = {
    green: { green: 0, yellow: 0, red: 0 },
    yellow: { green: 0, yellow: 0, red: 0 },
    red: { green: 0, yellow: 0, red: 0 },
  };
  for (const r of results) {
    confusionMatrix[r.expectedStatus][r.actualStatus]++;
  }
  const actualGreen = results.filter((r) => r.actualStatus === 'green');
  const expectedRed = results.filter((r) => r.expectedStatus === 'red');
  const expectedPositive = results.filter((r) => r.expectedStatus !== 'red');
  const durations = results.map((r) => r.durationMs);
  const inputKnown = results.filter((r) => r.inputTokens !== null);
  const outputKnown = results.filter((r) => r.outputTokens !== null);

  return {
    overallPassRate: ratio(results.filter((r) => r.pass).length, results.length),
    greenPrecision: ratio(actualGreen.filter((r) => r.pass).length, actualGreen.length),
    greenCoverage: ratio(actualGreen.length, results.length),
    outOfScopeRefusalRate: ratio(expectedRed.filter((r) => r.pass).length, expectedRed.length),
    missedCitationRate: ratio(expectedPositive.filter((r) => r.missedCitation).length, expectedPositive.length),
    locationAccuracy: ratio(expectedPositive.filter((r) => r.located).length, expectedPositive.length),
    versionErrors: results.filter((r) => r.versionError).length,
    confusionMatrix,
    p50LatencyMs: percentile(durations, 50),
    p95LatencyMs: percentile(durations, 95),
    totalInputTokens: inputKnown.length ? inputKnown.reduce((s, r) => s + (r.inputTokens ?? 0), 0) : null,
    totalOutputTokens: outputKnown.length ? outputKnown.reduce((s, r) => s + (r.outputTokens ?? 0), 0) : null,
    isDemoSet,
  };
}

/**
 * Checks whether an evaluation run's immutable snapshot has been invalidated by
 * corpus version, chunk annotation, metadata, graph, or ACL revision changes.
 */
export function detectSnapshotInvalidation(
  initial: EvalSnapshotV2,
  current: EvalSnapshotV2,
): { invalidated: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (JSON.stringify(initial.corpusVersions) !== JSON.stringify(current.corpusVersions)) {
    reasons.push('CORPUS_VERSIONS_CHANGED');
  }
  if (initial.indexRevisionId !== current.indexRevisionId) reasons.push('INDEX_REVISION_CHANGED');
  if (initial.modelProfile !== current.modelProfile) reasons.push('MODEL_PROFILE_CHANGED');
  if (initial.policyRevisionId !== current.policyRevisionId) reasons.push('POLICY_REVISION_CHANGED');
  if (initial.annotationRevision !== current.annotationRevision) reasons.push('ANNOTATION_REVISION_CHANGED');
  if (initial.metadataRevision !== current.metadataRevision) reasons.push('METADATA_REVISION_CHANGED');
  if (initial.graphRevision !== current.graphRevision) reasons.push('GRAPH_REVISION_CHANGED');
  if (initial.aclRevision !== current.aclRevision) reasons.push('ACL_REVISION_CHANGED');
  if (JSON.stringify([...initial.knowledgeBaseIds].sort()) !== JSON.stringify([...current.knowledgeBaseIds].sort())) {
    reasons.push('KNOWLEDGE_BASE_SCOPE_CHANGED');
  }
  return { invalidated: reasons.length > 0, reasons };
}

export function compareEvaluationRuns(
  baseline: { id: string; snapshot: EvalSnapshotV2; results: EvalCaseResultV2[]; metrics: EvalMetricsV2 },
  candidate: { id: string; snapshot: EvalSnapshotV2; results: EvalCaseResultV2[]; metrics: EvalMetricsV2 },
) {
  const nonComparableReasons: string[] = [];
  if (baseline.snapshot.workspaceId !== candidate.snapshot.workspaceId) {
    nonComparableReasons.push('WORKSPACE_MISMATCH');
  }
  if (baseline.snapshot.aclRevision !== candidate.snapshot.aclRevision) {
    nonComparableReasons.push('ACL_REVISION_MISMATCH');
  }
  if (
    JSON.stringify([...baseline.snapshot.knowledgeBaseIds].sort()) !==
    JSON.stringify([...candidate.snapshot.knowledgeBaseIds].sort())
  ) {
    nonComparableReasons.push('SCOPE_MISMATCH');
  }

  const baseMap = new Map(baseline.results.map((r) => [r.caseId, r]));
  const regressions: Array<{ caseId: string; question: string; before: string; after: string }> = [];
  const improvements: Array<{ caseId: string; question: string; before: string; after: string }> = [];
  for (const cand of candidate.results) {
    const prev = baseMap.get(cand.caseId);
    if (!prev) continue;
    if (prev.pass && !cand.pass) {
      regressions.push({
        caseId: cand.caseId,
        question: cand.question,
        before: `${prev.actualStatus}/${prev.actualReason}`,
        after: `${cand.actualStatus}/${cand.actualReason}`,
      });
    } else if (!prev.pass && cand.pass) {
      improvements.push({
        caseId: cand.caseId,
        question: cand.question,
        before: `${prev.actualStatus}/${prev.actualReason}`,
        after: `${cand.actualStatus}/${cand.actualReason}`,
      });
    }
  }

  return {
    comparable: nonComparableReasons.length === 0,
    nonComparableReasons,
    baselineId: baseline.id,
    candidateId: candidate.id,
    passRateDelta:
      baseline.metrics.overallPassRate.ratio !== null && candidate.metrics.overallPassRate.ratio !== null
        ? Number((candidate.metrics.overallPassRate.ratio - baseline.metrics.overallPassRate.ratio).toFixed(4))
        : null,
    regressions,
    improvements,
  };
}
