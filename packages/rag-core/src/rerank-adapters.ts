import { z } from 'zod';
import type { RerankAdapterId } from '@pinrag/shared';
import { ProviderError } from './models.js';

export interface RerankAdapterSpec {
  id: RerankAdapterId;
  version: string;
  label: string;
  scoreSemantics: string;
  scoreMin: number;
  scoreMax: number;
  buildRequest: (query: string, documents: string[], model: string) => Record<string, unknown>;
  parseResponse: (payload: unknown, expectedCount: number) => number[];
}

function validateStrictIndices(
  rows: Array<{ index: number; score: number }>,
  expectedCount: number,
  min: number,
  max: number,
  normalize?: (score: number) => number,
): number[] {
  if (rows.length !== expectedCount) {
    throw new ProviderError(`RERANK_COUNT_MISMATCH:${rows.length}:${expectedCount}`);
  }
  const seen = new Set<number>();
  const out = new Array<number>(expectedCount);
  for (const row of rows) {
    if (!Number.isInteger(row.index) || row.index < 0 || row.index >= expectedCount) {
      throw new ProviderError(`RERANK_BAD_INDEX:${row.index}`);
    }
    if (seen.has(row.index)) {
      throw new ProviderError(`RERANK_DUPLICATE_INDEX:${row.index}`);
    }
    if (!Number.isFinite(row.score) || row.score < min || row.score > max) {
      throw new ProviderError(`RERANK_SCORE_OUT_OF_RANGE:${row.score}`);
    }
    seen.add(row.index);
    out[row.index] = normalize ? normalize(row.score) : row.score;
  }
  return out;
}

const cohereSchema = z.object({
  results: z.array(
    z.object({
      index: z.number().int().nonnegative(),
      relevance_score: z.number().finite(),
    }),
  ),
});

const teiSchema = z.array(
  z.object({
    index: z.number().int().nonnegative(),
    score: z.number().finite(),
  }),
);

const bgeSchema = z.object({
  scores: z.array(z.number().finite()),
});

const dashscopeSchema = z.object({
  output: z.object({
    results: z.array(
      z.object({
        index: z.number().int().nonnegative(),
        relevance_score: z.number().finite(),
      }),
    ),
  }),
});

/**
 * Declarative multi-provider Rerank adapters (F09).
 * Strictly rejects mismatched counts, duplicate indices, or out-of-range scores.
 * NEVER clamps invalid scores or pads missing items with 0.
 */
export const RERANK_ADAPTERS: Record<RerankAdapterId, RerankAdapterSpec> = {
  cohere_v1: {
    id: 'cohere_v1',
    version: '1.0.0',
    label: 'Cohere / SiliconFlow / OpenAI-Style Rerank',
    scoreSemantics: 'normalized relevance probability in [0, 1]',
    scoreMin: 0,
    scoreMax: 1,
    buildRequest: (query, documents, model) => ({ query, documents, model }),
    parseResponse: (payload, count) => {
      const parsed = cohereSchema.safeParse(payload);
      if (!parsed.success) throw new ProviderError('RERANK_SCHEMA_MISMATCH');
      return validateStrictIndices(
        parsed.data.results.map((r) => ({ index: r.index, score: r.relevance_score })),
        count,
        0,
        1,
      );
    },
  },
  jina_v1: {
    id: 'jina_v1',
    version: '1.0.0',
    label: 'Jina Reranker v1/v2',
    scoreSemantics: 'relevance probability in [0, 1]',
    scoreMin: 0,
    scoreMax: 1,
    buildRequest: (query, documents, model) => ({ query, documents, model, top_n: documents.length }),
    parseResponse: (payload, count) => {
      const parsed = cohereSchema.safeParse(payload);
      if (!parsed.success) throw new ProviderError('RERANK_SCHEMA_MISMATCH');
      return validateStrictIndices(
        parsed.data.results.map((r) => ({ index: r.index, score: r.relevance_score })),
        count,
        0,
        1,
      );
    },
  },
  tei_v1: {
    id: 'tei_v1',
    version: '1.0.0',
    label: 'HuggingFace TEI /rerank',
    scoreSemantics: 'probability score in [0, 1] returned as top-level array',
    scoreMin: 0,
    scoreMax: 1,
    buildRequest: (query, documents, _model) => ({ query, texts: documents, truncate: true }),
    parseResponse: (payload, count) => {
      const parsed = teiSchema.safeParse(payload);
      if (!parsed.success) throw new ProviderError('RERANK_SCHEMA_MISMATCH');
      return validateStrictIndices(
        parsed.data.map((r) => ({ index: r.index, score: r.score })),
        count,
        0,
        1,
      );
    },
  },
  bge_raw_v1: {
    id: 'bge_raw_v1',
    version: '1.0.0',
    label: 'Self-hosted BGE Logit Rerank',
    scoreSemantics: 'raw logit in [-20, 20] mapped via sigmoid to (0, 1)',
    scoreMin: -20,
    scoreMax: 20,
    buildRequest: (query, documents, model) => ({ query, documents, model }),
    parseResponse: (payload, count) => {
      const parsed = bgeSchema.safeParse(payload);
      if (!parsed.success) throw new ProviderError('RERANK_SCHEMA_MISMATCH');
      return validateStrictIndices(
        parsed.data.scores.map((score, index) => ({ index, score })),
        count,
        -20,
        20,
        (s) => 1 / (1 + Math.exp(-s)),
      );
    },
  },
  dashscope_v1: {
    id: 'dashscope_v1',
    version: '1.0.0',
    label: 'Aliyun DashScope Text Rerank',
    scoreSemantics: 'relevance score in [0, 1] under output.results',
    scoreMin: 0,
    scoreMax: 1,
    buildRequest: (query, documents, model) => ({
      model,
      input: { query, documents },
      parameters: { top_n: documents.length },
    }),
    parseResponse: (payload, count) => {
      const parsed = dashscopeSchema.safeParse(payload);
      if (!parsed.success) throw new ProviderError('RERANK_SCHEMA_MISMATCH');
      return validateStrictIndices(
        parsed.data.output.results.map((r) => ({ index: r.index, score: r.relevance_score })),
        count,
        0,
        1,
      );
    },
  },
};

export function getRerankAdapter(id: RerankAdapterId = 'cohere_v1'): RerankAdapterSpec {
  return RERANK_ADAPTERS[id];
}
