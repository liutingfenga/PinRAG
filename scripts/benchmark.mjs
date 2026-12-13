import { readFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { parse } from '../packages/doc-parser/dist/index.js';
import { localVector, rank } from '../packages/rag-core/dist/index.js';

const read = (name) => readFile('deploy/sample-data/' + name);
const chunks = [];
for (const [key, name] of Object.entries({
  support: 'support-v2.xlsx',
  helpdesk: 'helpdesk.docx',
  contract: 'contract.docx',
  clauses: 'clauses.pdf',
})) {
  const rows = await parse(await read(name), name.split('.')[1], 2);
  for (const row of rows)
    chunks.push({ ...row, key, id: String(chunks.length), embedding: localVector(row.text) });
}
const norm = (a) => Math.hypot(...a);
function cosine(a, b) {
  return a.reduce((s, n, i) => s + n * b[i], 0) / (norm(a) * norm(b));
}
const questions = JSON.parse(await read('golden.json')).filter((row) => row[1] === 'green');
const scores = { BM25: [], Hash: [], Hybrid: [] };
const start = performance.now();
for (const [query, , key, position] of questions) {
  const embedding = localVector(query);
  const ranked = rank(
    query,
    chunks.map((doc) => ({ ...doc, similarity: cosine(doc.embedding, embedding) })),
  );
  const groups = {
    BM25: ranked.toSorted((a, b) => b.bm25 - a.bm25 || a.doc.id.localeCompare(b.doc.id)),
    Hash: ranked.toSorted(
      (a, b) => b.doc.similarity - a.doc.similarity || a.doc.id.localeCompare(b.doc.id),
    ),
    Hybrid: ranked,
  };
  for (const [name, rows] of Object.entries(groups)) {
    scores[name].push(
      rows.findIndex(
        ({ doc: { key: k, location: l } }) =>
          k === key && (l.row ?? l.page ?? l.paragraph) === position,
      ),
    );
  }
}
console.log(
  'Local ranking only, ms across all three rankings:',
  (performance.now() - start).toFixed(1),
);
for (const [name, ranks] of Object.entries(scores)) {
  const recall = (k) => ranks.filter((r) => r >= 0 && r < k).length + '/' + ranks.length;
  console.log(name, 'Recall@1', recall(1), 'Recall@3', recall(3));
}
