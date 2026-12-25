/**
 * Shared deterministic Chinese/ASCII tokenizer for both in-memory ranking
 * and PostgreSQL inverted BM25 term indexing (ADR-001).
 */
export function tokenizeText(value: string): string[] {
  const runs =
    value
      .normalize('NFKC')
      .toLowerCase()
      .match(/[a-z0-9]+(?:[.-][a-z0-9]+)*|\p{Script=Han}+/gu) ?? [];
  return runs.flatMap((run) => {
    if (!/\p{Script=Han}/u.test(run)) return [run];
    const chars = [...run];
    return chars.concat(chars.slice(1).map((c, i) => chars[i] + c));
  });
}

export function extractQueryTerms(question: string): string[] {
  const stripped = question.replace(/请问|是多少|多少钱|多少|是什么|如何|怎么|什么|[吗呢的了]/g, ' ');
  return [...new Set(tokenizeText(stripped))];
}

export function getRequiredTerms(terms: string[]): string[] {
  return terms.filter((t) => /^[a-z0-9]/.test(t) || [...t].length === 1);
}

export function countTermFrequencies(tokens: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const t of tokens) counts.set(t, (counts.get(t) ?? 0) + 1);
  return counts;
}

export function computeBm25Score(
  terms: string[],
  termCounts: Map<string, number>,
  docLength: number,
  avgDocLength: number,
  docCount: number,
  dfMap: Map<string, number>,
  k1 = 1.2,
  b = 0.75,
): number {
  const avg = avgDocLength || 1;
  let score = 0;
  for (const t of terms) {
    const tf = termCounts.get(t) ?? 0;
    if (tf === 0) continue;
    const n = dfMap.get(t) ?? 0;
    const idf = Math.log(1 + (docCount - n + 0.5) / (n + 0.5));
    score += (idf * tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * docLength) / avg));
  }
  return score;
}
