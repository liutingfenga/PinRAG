import type { ChunkStrategy, LocationV2 } from '@pinrag/shared';
import { excelV2, wordV2, type ExcelDiagnostic, type ParsedBlockV2 } from './office.js';
import { resolvePdfStandardFontDataUrl } from './index.js';

export interface DoclingConfig {
  url: string;
  token: string;
  timeoutMs?: number;
}

export interface ParseOptionsV2 {
  format: string;
  headerRows?: number;
  chunkStrategy?: ChunkStrategy;
  chunkSize?: number;
  chunkOverlap?: number;
  enableOcr?: boolean;
  enableVision?: boolean;
  maxPages?: number;
  maxPixels?: number;
  docling?: DoclingConfig;
  taskId?: string;
  requestId?: string;
  signal?: AbortSignal;
}

export interface ParseResultV2 {
  schemaVersion: 2;
  engine: string;
  engineVersion: string;
  complete: boolean;
  requiresOcr: boolean;
  missingPages: number[];
  warnings: string[];
  excelDiagnostics: ExcelDiagnostic[];
  blocks: ParsedBlockV2[];
  chunks: Array<{ text: string; location: LocationV2; blockId: string }>;
}

export interface ChunkDiffItem {
  status: 'added' | 'removed' | 'modified';
  anchorKey: string;
  oldText?: string;
  newText?: string;
  location: LocationV2 | { kind: string; [k: string]: unknown };
}

/**
 * Inspect PNG/JPEG binary headers to extract pixel dimensions and block decompression bombs.
 */
export function inspectImageHeader(
  bytes: Uint8Array,
  format: 'png' | 'jpg' | 'jpeg',
  maxPixels = 40_000_000,
): { width: number; height: number; pixels: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (format === 'png') {
    if (
      bytes.length < 24 ||
      bytes[0] !== 0x89 ||
      bytes[1] !== 0x50 ||
      bytes[2] !== 0x4e ||
      bytes[3] !== 0x47
    ) {
      throw Error('INVALID_PNG');
    }
    const width = view.getUint32(16, false);
    const height = view.getUint32(20, false);
    const pixels = width * height;
    if (!width || !height || pixels > maxPixels) throw Error('PIXEL_LIMIT');
    return { width, height, pixels };
  }
  // JPEG SOF marker parsing
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    throw Error('INVALID_JPEG');
  }
  let offset = 2;
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset++;
      continue;
    }
    const marker = bytes[offset + 1];
    if (marker === 0xd9 || marker === 0xda) break;
    const length = view.getUint16(offset + 2, false);
    if (marker >= 0xc0 && marker <= 0xc3) {
      const height = view.getUint16(offset + 5, false);
      const width = view.getUint16(offset + 7, false);
      const pixels = width * height;
      if (!width || !height || pixels > maxPixels) throw Error('PIXEL_LIMIT');
      return { width, height, pixels };
    }
    if (length < 2) break;
    offset += 2 + length;
  }
  throw Error('INVALID_JPEG');
}

/**
 * Chunk text with structural, fixed-length, or recursive splitting.
 */
export function chunkText(
  blocks: ParsedBlockV2[],
  strategy: ChunkStrategy = 'structural',
  chunkSize = 800,
  chunkOverlap = 120,
): Array<{ text: string; location: LocationV2; blockId: string }> {
  if (strategy === 'structural') {
    return blocks.map((b) => ({ text: b.text, location: b.location, blockId: b.blockId }));
  }
  const safeOverlap = Math.min(chunkOverlap, Math.max(0, chunkSize - 1));
  const out: Array<{ text: string; location: LocationV2; blockId: string }> = [];

  for (const block of blocks) {
    if (block.text.length <= chunkSize) {
      out.push({ text: block.text, location: block.location, blockId: block.blockId });
      continue;
    }
    if (strategy === 'fixed') {
      let start = 0;
      let idx = 0;
      while (start < block.text.length) {
        const piece = block.text.slice(start, start + chunkSize).trim();
        if (piece) {
          out.push({
            text: piece,
            location: { ...block.location, blockId: `${block.blockId}-c${idx}` },
            blockId: `${block.blockId}-c${idx}`,
          });
          idx++;
        }
        if (start + chunkSize >= block.text.length) break;
        start += chunkSize - safeOverlap;
      }
      continue;
    }
    // Recursive strategy: split on paragraph -> sentence -> punctuation -> space -> hard slice
    const separators = ['\n\n', '\n', '。', '；', '. ', '; ', ' '];
    const pieces = splitRecursive(block.text, separators, chunkSize, safeOverlap);
    pieces.forEach((piece, idx) => {
      const trimmed = piece.trim();
      if (trimmed) {
        out.push({
          text: trimmed,
          location: { ...block.location, blockId: `${block.blockId}-r${idx}` },
          blockId: `${block.blockId}-r${idx}`,
        });
      }
    });
  }
  return out;
}

function splitRecursive(
  text: string,
  separators: string[],
  maxSize: number,
  overlap: number,
): string[] {
  if (text.length <= maxSize) return [text];
  if (!separators.length) {
    const hard: string[] = [];
    for (let i = 0; i < text.length; i += maxSize - overlap) {
      hard.push(text.slice(i, i + maxSize));
      if (i + maxSize >= text.length) break;
    }
    return hard;
  }
  const [sep, ...rest] = separators;
  const parts = text.split(sep);
  if (parts.length === 1) return splitRecursive(text, rest, maxSize, overlap);

  const chunks: string[] = [];
  let buf = '';
  for (const part of parts) {
    const candidate = buf ? `${buf}${sep}${part}` : part;
    if (candidate.length <= maxSize) {
      buf = candidate;
    } else {
      if (buf) chunks.push(buf);
      if (part.length > maxSize) {
        chunks.push(...splitRecursive(part, rest, maxSize, overlap));
        buf = '';
      } else {
        buf = part;
      }
    }
  }
  if (buf) chunks.push(buf);
  return chunks;
}

async function pdfV2(
  bytes: Uint8Array,
  maxPages = 100,
): Promise<{ blocks: ParsedBlockV2[]; missingPages: number[] }> {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({
    data: new Uint8Array(bytes),
    standardFontDataUrl: resolvePdfStandardFontDataUrl(),
    useSystemFonts: false,
    stopAtErrors: true,
  });
  try {
    const doc = await task.promise;
    if (doc.numPages > maxPages) throw Error('PAGE_LIMIT');
    const blocks: ParsedBlockV2[] = [];
    const missingPages: number[] = [];
    let readingOrder = 0;
    for (let page = 1; page <= doc.numPages; page++) {
      const pdfPage = await doc.getPage(page);
      const viewport = pdfPage.getViewport({ scale: 1 });
      const content = await pdfPage.getTextContent();
      const parts: string[] = [];
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const item of content.items) {
        if (!('str' in item) || !item.str) continue;
        parts.push(item.str);
        const tx = item.transform?.[4] ?? 0;
        const ty = item.transform?.[5] ?? 0;
        const w = item.width ?? 0;
        const h = item.height ?? 10;
        const topY = viewport.height - ty - h;
        minX = Math.min(minX, tx);
        minY = Math.min(minY, topY);
        maxX = Math.max(maxX, tx + w);
        maxY = Math.max(maxY, topY + h);
      }
      const text = parts.join(' ').trim();
      if (!text) {
        missingPages.push(page);
      } else {
        const blockId = `pdf-p${page}`;
        const hasBbox = Number.isFinite(minX) && Number.isFinite(minY) && maxX >= minX && maxY >= minY;
        blocks.push({
          blockId,
          kind: 'paragraph',
          text,
          readingOrder: readingOrder++,
          location: {
            schemaVersion: 2,
            kind: 'pdf',
            page,
            pageSize: {
              width: Math.round(viewport.width * 100) / 100,
              height: Math.round(viewport.height * 100) / 100,
            },
            coordSystem: 'top-left-pt',
            ...(hasBbox
              ? {
                  bbox: [
                    Math.max(0, Math.round(minX * 100) / 100),
                    Math.max(0, Math.round(minY * 100) / 100),
                    Math.round(maxX * 100) / 100,
                    Math.round(maxY * 100) / 100,
                  ] as [number, number, number, number],
                }
              : {}),
            blockId,
            engine: 'pdfjs-dist',
            engineVersion: '6.5.438',
            evidenceOrigin: 'native_text',
            reviewStatus: 'approved',
          },
        });
      }
    }
    return { blocks, missingPages };
  } finally {
    await task.destroy();
  }
}

/**
 * ADR-004 cross-language Docling/OCR HTTP client.
 */
export async function checkDoclingHealth(config: DoclingConfig) {
  const res = await fetch(`${config.url.replace(/\/$/, '')}/health`, {
    headers: { Authorization: `Bearer ${config.token}` },
    redirect: 'error',
    signal: AbortSignal.timeout(config.timeoutMs ?? 5000),
  });
  if (!res.ok) throw Error(`PARSER_SERVICE_HTTP_${res.status}`);
  return (await res.json()) as {
    status: string;
    engine: string;
    engineVersion: string;
    ocrLanguages: string[];
    doclingAvailable: boolean;
    tesseractAvailable: boolean;
    vlmAvailable: boolean;
  };
}

export async function callDoclingService(
  bytes: Uint8Array,
  options: ParseOptionsV2,
): Promise<ParseResultV2> {
  if (!options.docling) throw Error('PARSER_SERVICE_NOT_CONFIGURED');
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(bytes)]), `upload.${options.format}`);
  form.append(
    'options',
    JSON.stringify({
      format: options.format,
      ocrLanguages: ['chi_sim', 'eng'],
      enableLayout: true,
      enableTableStructure: true,
      extractFigures: Boolean(options.enableVision),
      maxPages: options.maxPages ?? 100,
      maxPixels: options.maxPixels ?? 40_000_000,
    }),
  );
  const timeoutSignal = AbortSignal.timeout(options.docling.timeoutMs ?? 60_000);
  const signal = options.signal
    ? AbortSignal.any([options.signal, timeoutSignal])
    : timeoutSignal;
  const res = await fetch(`${options.docling.url.replace(/\/$/, '')}/v1/parse`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${options.docling.token}`,
      ...(options.taskId ? { 'X-Task-Id': options.taskId } : {}),
      ...(options.requestId ? { 'X-Request-Id': options.requestId } : {}),
    },
    body: form,
    redirect: 'error',
    signal,
  });
  if (!res.ok) throw Error(`PARSER_SERVICE_HTTP_${res.status}`);
  const payload = (await res.json()) as {
    engine: string;
    engineVersion: string;
    complete: boolean;
    missingPages: number[];
    warnings: string[];
    blocks: Array<{
      blockId: string;
      kind: 'heading' | 'paragraph' | 'table' | 'figure' | 'list';
      text: string;
      page?: number;
      pageSize?: { width: number; height: number };
      coordSystem?: 'top-left-pt' | 'top-left-px';
      bbox?: [number, number, number, number];
      readingOrder: number;
      evidenceOrigin: 'native_text' | 'ocr_text' | 'vlm_description';
      ocrConfidence?: number | null;
      table?: { tableIndex: number; row: number; col?: number; headerPath?: string[] };
    }>;
  };
  const blocks: ParsedBlockV2[] = payload.blocks.map((b) => ({
    blockId: b.blockId,
    kind: b.kind,
    text: b.text,
    readingOrder: b.readingOrder,
    location: {
      schemaVersion: 2,
      kind: options.format === 'pdf' ? 'pdf' : 'image',
      page: b.page,
      pageSize: b.pageSize,
      coordSystem: b.coordSystem ?? 'top-left-px',
      bbox: b.bbox,
      blockId: b.blockId,
      table: b.table,
      engine: payload.engine,
      engineVersion: payload.engineVersion,
      evidenceOrigin: b.evidenceOrigin,
      // Strict evidence qualification: OCR and VLM outputs start unreviewed!
      reviewStatus: b.evidenceOrigin === 'native_text' ? 'approved' : 'unreviewed',
      ocrConfidence: b.ocrConfidence ?? null,
    },
  }));
  const chunks = chunkText(blocks, options.chunkStrategy, options.chunkSize, options.chunkOverlap);
  return {
    schemaVersion: 2,
    engine: payload.engine,
    engineVersion: payload.engineVersion,
    complete: payload.complete,
    requiresOcr: false,
    missingPages: payload.missingPages ?? [],
    warnings: payload.warnings ?? [],
    excelDiagnostics: [],
    blocks,
    chunks,
  };
}

/**
 * Full v2 parser supporting native formats, Excel diagnostics, DOCX table metadata,
 * PDF bbox extraction, image header safety checks, and optional Docling/OCR routing.
 */
export async function parseV2(bytes: Uint8Array, options: ParseOptionsV2): Promise<ParseResultV2> {
  const format = options.format.toLowerCase();
  const warnings: string[] = [];
  let excelDiagnostics: ExcelDiagnostic[] = [];
  let blocks: ParsedBlockV2[] = [];
  let missingPages: number[] = [];
  let engine = 'pinrag-doc-parser';
  let engineVersion = '2.0.0';
  let requiresOcr = false;

  if (format === 'png' || format === 'jpg' || format === 'jpeg') {
    const dims = inspectImageHeader(bytes, format, options.maxPixels);
    if (options.docling && (options.enableOcr || options.enableVision)) {
      return callDoclingService(bytes, options);
    }
    requiresOcr = true;
    warnings.push(
      `图片尺寸 ${dims.width}×${dims.height}；当前未启用 Docling/OCR 解析服务，无法提取文字`,
    );
    return {
      schemaVersion: 2,
      engine,
      engineVersion,
      complete: false,
      requiresOcr: true,
      missingPages: [1],
      warnings,
      excelDiagnostics: [],
      blocks: [],
      chunks: [],
    };
  }

  switch (format) {
    case 'xlsx': {
      const result = excelV2(bytes, options.headerRows ?? 1, { applyFormattedValues: true });
      blocks = result.blocks;
      excelDiagnostics = result.diagnostics;
      if (excelDiagnostics.length) {
        const dates = excelDiagnostics.filter((d) => d.kind === 'date_serial').length;
        const zeros = excelDiagnostics.filter((d) => d.kind === 'leading_zero').length;
        const fmts = excelDiagnostics.filter((d) => d.kind === 'formatted_number').length;
        warnings.push(
          `检测到 ${excelDiagnostics.length} 处 Excel 格式化单元格（日期 ${dates}，前导零 ${zeros}，其他数字格式 ${fmts}），已按样式格式化`,
        );
      }
      break;
    }
    case 'docx':
      blocks = wordV2(bytes);
      break;
    case 'pdf': {
      const result = await pdfV2(bytes, options.maxPages ?? 100);
      blocks = result.blocks;
      missingPages = result.missingPages;
      engine = 'pdfjs-dist';
      engineVersion = '6.5.438';
      if (missingPages.length) {
        if (options.docling && options.enableOcr) {
          return callDoclingService(bytes, options);
        }
        requiresOcr = true;
        warnings.push(`第 ${missingPages.join(', ')} 页无原生文本层，需启用 OCR 解析服务`);
      }
      break;
    }
    case 'txt':
    case 'md': {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      let readingOrder = 0;
      blocks = text.split(/\r?\n/).flatMap((line, i) => {
        const trimmed = line.trim();
        if (!trimmed) return [];
        const blockId = `text-l${i + 1}`;
        return [
          {
            blockId,
            kind: (format === 'md' && /^#{1,6}\s/.test(trimmed) ? 'heading' : 'paragraph') as
              | 'heading'
              | 'paragraph',
            text: trimmed,
            readingOrder: readingOrder++,
            location: {
              schemaVersion: 2 as const,
              kind: 'text' as const,
              line: i + 1,
              blockId,
              engine,
              engineVersion,
              evidenceOrigin: 'native_text' as const,
              reviewStatus: 'approved' as const,
            },
          },
        ];
      });
      break;
    }
    default:
      throw Error('FORMAT');
  }

  const chunks = chunkText(blocks, options.chunkStrategy, options.chunkSize, options.chunkOverlap);
  if (chunks.length > 2000) throw Error('CHUNK_COUNT');
  if (chunks.some((c) => c.text.length > 8000 || c.text.includes('\0')))
    throw Error('INVALID_CHUNK');
  const complete = blocks.length > 0 && missingPages.length === 0;

  return {
    schemaVersion: 2,
    engine,
    engineVersion,
    complete,
    requiresOcr,
    missingPages,
    warnings,
    excelDiagnostics,
    blocks,
    chunks,
  };
}

function anchorKeyOf(loc: LocationV2 | { kind: string; [k: string]: unknown }): string {
  if (loc.kind === 'xlsx') {
    const header = Array.isArray(loc.headerPath) ? loc.headerPath.join(',') : '';
    return `xlsx:${String(loc.sheet ?? '')}:${String(loc.row ?? '')}:${header}`;
  }
  if (loc.kind === 'pdf') return `pdf:${String(loc.page ?? '')}:${String(loc.blockId ?? '')}`;
  if (loc.kind === 'docx') return `docx:${String(loc.paragraph ?? '')}`;
  if (loc.kind === 'text') return `text:${String(loc.line ?? '')}`;
  return `${loc.kind}:${String(loc.blockId ?? '')}`;
}

export function diffChunks(
  oldChunks: Array<{ text: string; location: LocationV2 | { kind: string; [k: string]: unknown } }>,
  newChunks: Array<{ text: string; location: LocationV2 | { kind: string; [k: string]: unknown } }>,
): ChunkDiffItem[] {
  const oldMap = new Map<string, (typeof oldChunks)[number]>();
  const newMap = new Map<string, (typeof newChunks)[number]>();
  for (const c of oldChunks) oldMap.set(anchorKeyOf(c.location), c);
  for (const c of newChunks) newMap.set(anchorKeyOf(c.location), c);

  const diffs: ChunkDiffItem[] = [];
  for (const [key, oldItem] of oldMap) {
    const next = newMap.get(key);
    if (!next) {
      diffs.push({ status: 'removed', anchorKey: key, oldText: oldItem.text, location: oldItem.location });
    } else if (next.text !== oldItem.text) {
      diffs.push({
        status: 'modified',
        anchorKey: key,
        oldText: oldItem.text,
        newText: next.text,
        location: next.location,
      });
    }
  }
  for (const [key, newItem] of newMap) {
    if (!oldMap.has(key)) {
      diffs.push({ status: 'added', anchorKey: key, newText: newItem.text, location: newItem.location });
    }
  }
  return diffs;
}
