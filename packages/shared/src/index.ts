import { z } from 'zod';

// --- Preserved v1 contracts (do not break existing clients) ---
export const question = z.strictObject({ question: z.string().trim().min(1).max(500) });
export const upload = z.strictObject({
  key: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  headerRows: z.coerce.number().int().min(1).max(8).default(1),
});
export const location = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('xlsx'), sheet: z.string(), row: z.number().int().positive() }),
  z.object({ kind: z.literal('pdf'), page: z.number().int().positive() }),
  z.object({ kind: z.literal('docx'), paragraph: z.number().int().positive() }),
  z.object({ kind: z.literal('text'), line: z.number().int().positive() }),
]);
export type Chunk = { text: string; location: z.infer<typeof location> };
export const source = z.object({
  id: z.uuid(),
  key: z.string(),
  versionId: z.uuid(),
  text: z.string(),
  location,
});
export type Source = z.infer<typeof source>;
export const answer = z.object({
  status: z.enum(['green', 'yellow', 'red']),
  reason: z.enum(['NO_EVIDENCE', 'PARTIAL', 'AMBIGUOUS', 'UNVERIFIED', 'SUPPORTED']),
  answer: z.string().nullable(),
  citations: z.array(source),
  generationCalled: z.boolean(),
});
export type Answer = z.infer<typeof answer>;

// --- v2 domain contracts, compat downgrade mapper, and OpenAPI generator ---
export * from './v2.js';
export * from './compat.js';
export * from './openapi.js';
