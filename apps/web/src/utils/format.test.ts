import { describe, expect, it } from 'vitest';
import { formatRatio, jobErrorGuidance, resolveEmbeddingDisplay } from './format';

describe('format utilities (F02 / F04 / F08)', () => {
  it('never labels hash or unknown embedding mode as Cloud', () => {
    expect(resolveEmbeddingDisplay({ status: 'ok', embedding: 'hash' }).mode).toBe('local_hash');
    expect(resolveEmbeddingDisplay({ status: 'ok', embedding: 'hash-256-v1' }).label).toContain('Hash');
    expect(resolveEmbeddingDisplay({ status: 'ok', embedding: 'mystery' }).mode).toBe('unknown');
    expect(resolveEmbeddingDisplay({ status: 'ok', embedding: 'mystery' }).shortLabel).not.toBe('Cloud');
    expect(resolveEmbeddingDisplay(null).mode).toBe('disconnected');
  });

  it('formats zero-denominator evaluation metrics safely', () => {
    expect(formatRatio({ numerator: 0, denominator: 0, ratio: null })).toBe('无样本 (0/0)');
    expect(formatRatio({ numerator: 18, denominator: 30, ratio: 0.6 })).toBe('60.0% (18/30)');
  });

  it('maps parser error codes to actionable Chinese guidance', () => {
    expect(jobErrorGuidance('NO_TEXT_PAGES:2,3')).toContain('OCR');
    expect(jobErrorGuidance('MERGED_DATA')).toContain('合并单元格');
  });
});
