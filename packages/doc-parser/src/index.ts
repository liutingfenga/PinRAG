import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import type { Chunk } from '@pinrag/shared';
import { excel, word } from './office.js';

export { excel, word, excelV2, wordV2 } from './office.js';
export type { ExcelDiagnostic, DocxTableCellMeta, ParsedBlockV2 } from './office.js';
export {
  parseV2,
  chunkText,
  diffChunks,
  inspectImageHeader,
  callDoclingService,
  checkDoclingHealth,
} from './v2.js';
export type { ParseOptionsV2, ParseResultV2, ChunkDiffItem, DoclingConfig } from './v2.js';

export function resolvePdfStandardFontDataUrl(): string {
  const entryPath = fileURLToPath(import.meta.resolve('pdfjs-dist/legacy/build/pdf.mjs'));
  const dir = join(dirname(entryPath), '../../standard_fonts');
  const url = pathToFileURL(dir).href;
  return url.endsWith('/') ? url : url + '/';
}

async function pdf(bytes: Uint8Array) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({
    data: new Uint8Array(bytes),
    standardFontDataUrl: resolvePdfStandardFontDataUrl(),
    useSystemFonts: false,
    stopAtErrors: true,
  });
  try {
    const doc = await task.promise;
    if (doc.numPages > 100) throw Error('PAGE_LIMIT');
    const chunks: Chunk[] = [];
    const missing: number[] = [];
    for (let page = 1; page <= doc.numPages; page++) {
      const content = await (await doc.getPage(page)).getTextContent();
      const text = content.items
        .map((item) => ('str' in item ? item.str : ''))
        .join(' ')
        .trim();
      if (!text) missing.push(page);
      else chunks.push({ text, location: { kind: 'pdf', page } });
    }
    if (missing.length) throw Error('NO_TEXT_PAGES:' + missing.join(','));
    return chunks;
  } finally {
    await task.destroy();
  }
}

export const formats = ['xlsx', 'pdf', 'docx', 'md', 'txt'];

export async function parse(bytes: Uint8Array, format: string, headers = 1): Promise<Chunk[]> {
  let chunks: Chunk[];
  switch (format) {
    case 'xlsx':
      chunks = excel(bytes, headers);
      break;
    case 'docx':
      chunks = word(bytes);
      break;
    case 'pdf':
      chunks = await pdf(bytes);
      break;
    case 'txt':
    case 'md':
      chunks = new TextDecoder('utf-8', { fatal: true })
        .decode(bytes)
        .split(/\r?\n/)
        .flatMap((line, i) =>
          line.trim() ? [{ text: line.trim(), location: { kind: 'text', line: i + 1 } }] : [],
        );
      break;
    default:
      throw Error('FORMAT');
  }
  if (!chunks.length || chunks.length > 2000) throw Error('CHUNK_COUNT');
  if (chunks.some((c) => c.text.length > 8000 || c.text.includes('\0')))
    throw Error('INVALID_CHUNK');
  return chunks;
}
