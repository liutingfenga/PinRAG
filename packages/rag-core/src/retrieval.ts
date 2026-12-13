import { createHash } from 'node:crypto';
import type { Source, Answer } from '@pinrag/shared';

export type Candidate = Source & { similarity: number };
export type Models = {
  profile: string;
  embed: (input: string[]) => Promise<number[][]>;
  rerank?: (query: string, texts: string[]) => Promise<number[]>;
  generate?: (query: string, text: string) => Promise<string>;
};

function tokens(value: string) {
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

export function localVector(text: string) {
  const vector = Array<number>(256).fill(0);
  for (const term of tokens(text)) {
    const digest = createHash('sha256').update(term).digest();
    vector[digest[0]] += digest[1] % 2 ? 1 : -1;
  }
  if (!vector.some(Boolean)) vector[0] = 1;
  return vector;
}

// Exact BM25 on the active snapshot. Suitable for small, trusted corpora.
export function rank(question: string, docs: Candidate[]) {
  const terms = [
    ...new Set(
      tokens(question.replace(/请问|是多少|多少钱|多少|是什么|如何|怎么|什么|[吗呢的了]/g, ' ')),
    ),
  ];
  if (!terms.length || !docs.length) return [];
  const df = new Map<string, number>();
  const rows = docs.map((doc) => {
    const words = tokens(doc.text);
    const counts = new Map<string, number>();
    for (const t of words) counts.set(t, (counts.get(t) ?? 0) + 1);
    for (const t of counts.keys()) df.set(t, (df.get(t) ?? 0) + 1);
    return { doc, counts, length: words.length };
  });
  const avg = rows.reduce((sum, row) => sum + row.length, 0) / rows.length || 1;
  const required = terms.filter((t) => /^[a-z0-9]/.test(t) || [...t].length === 1);
  const ranked = rows.map(({ doc, counts, length }) => {
    let bm25 = 0;
    for (const t of terms) {
      const tf = counts.get(t) ?? 0;
      const n = df.get(t) ?? 0;
      const idf = Math.log(1 + (docs.length - n + 0.5) / (n + 0.5));
      bm25 += (idf * tf * 2.2) / (tf + 1.2 * (0.25 + (0.75 * length) / avg));
    }
    const coverage = terms.filter((t) => counts.has(t)).length / terms.length;
    const all = required.every((t) => counts.has(t));
    const missingCode = required.some((t) => /\d/.test(t) && !counts.has(t));
    return { doc, bm25, coverage, all, missingCode, score: 0 };
  });
  const max = Math.max(...ranked.map((r) => r.bm25)) || 1;
  for (const r of ranked) r.score = (0.6 * r.bm25) / max + 0.4 * Math.max(0, r.doc.similarity);
  return ranked.sort((a, b) => b.score - a.score || a.doc.id.localeCompare(b.doc.id));
}

export async function decide(question: string, docs: Candidate[], model: Models): Promise<Answer> {
  const ranked = rank(question, docs).filter((r) => !r.missingCode && r.coverage >= 0.42);
  if (!ranked.length)
    return {
      status: 'red',
      reason: 'NO_EVIDENCE',
      citations: [],
      answer: null,
      generationCalled: false,
    };
  const limit = ranked.slice(0, 10);
  if (model.rerank) {
    const scores = await model.rerank(
      question,
      limit.map((r) => r.doc.text),
    );
    limit.forEach((r, i) => {
      r.score = 0.4 * r.score + 0.6 * scores[i];
    });
    limit.sort((a, b) => b.score - a.score);
  }
  const best = limit[0];
  const candidates = limit.slice(0, 3).map(({ doc: { similarity, ...source } }) => source);
  // A high rank cannot compensate for missing conditions or conflicting rows.
  const ambiguous = ranked.some((r) => r !== best && r.all && r.coverage >= 0.8);
  if (!best.all || best.coverage < 0.8 || ambiguous || best.score < 0.45)
    return {
      status: 'yellow',
      reason: ambiguous ? 'AMBIGUOUS' : 'PARTIAL',
      answer: null,
      citations: candidates,
      generationCalled: false,
    };
  const [source] = candidates;
  // Until claim-level checking is available, only an exact reproduction is publishable.
  const answer = model.generate ? await model.generate(question, source.text) : source.text;
  const generationCalled = !!model.generate;
  if (answer !== source.text)
    return {
      status: 'yellow',
      reason: 'UNVERIFIED',
      answer: null,
      citations: [source],
      generationCalled,
    };
  return { status: 'green', reason: 'SUPPORTED', answer, citations: [source], generationCalled };
}
