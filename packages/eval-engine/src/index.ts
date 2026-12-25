import { z } from 'zod';
import { answer } from '@pinrag/shared';

export * from './v2.js';

const testCase = z.union([
  z.tuple([z.string(), z.literal('red')]),
  z.tuple([
    z.string(),
    z.enum(['green', 'yellow']),
    z.enum(['support', 'helpdesk', 'contract', 'clauses']),
    z.number().int(),
    z.string(),
  ]),
]);

export async function evaluate(
  data: unknown,
  versions: Record<string, string>,
  ask: (question: string) => Promise<unknown>,
) {
  const cases = z.array(testCase).min(1).parse(data);
  const results = [];
  for (const [question, expected, key, position, fragment] of cases) {
    const response = answer.parse(await ask(question));
    const { status, reason, citations, answer: text, generationCalled } = response;
    const located = key
      ? citations.some((c) => {
          if (c.key !== key || c.versionId !== versions[key] || !c.text.includes(fragment!))
            return false;
          const loc = c.location;
          if (key === 'support')
            return loc.kind === 'xlsx' && loc.sheet === '客服响应' && loc.row === position;
          if (key === 'contract' || key === 'helpdesk')
            return loc.kind === 'docx' && loc.paragraph === position;
          return loc.kind === 'pdf' && loc.page === position;
        })
      : citations.length === 0;
    const supported =
      status === 'green' ? citations.length === 1 && text === citations[0].text : text === null;
    const pass =
      expected === status && located && supported && (expected !== 'red' || !generationCalled);
    results.push({ question, expected, status, reason, located, pass });
  }
  const green = results.filter((r) => r.status === 'green');
  const outside = results.filter((r) => r.expected === 'red');
  const count = (rows: { pass: boolean }[]) => rows.filter((r) => r.pass).length;
  return {
    results,
    summary: {
      passed: count(results),
      total: results.length,
      greenCorrect: count(green),
      green: green.length,
      redCorrect: count(outside),
      outside: outside.length,
    },
  };
}
