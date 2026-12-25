import { unzipSync, strFromU8 } from 'fflate';
import { XMLParser } from 'fast-xml-parser';
import { posix } from 'node:path';
import type { Chunk, LocationV2 } from '@pinrag/shared';

export interface ExcelDiagnostic {
  sheet: string;
  row: number;
  col: number;
  cellRef: string;
  kind: 'date_serial' | 'leading_zero' | 'formatted_number';
  rawValue: string;
  formattedValue: string;
  formatCode: string;
}

export interface DocxTableCellMeta {
  tableIndex: number;
  row: number;
  col: number;
}

export interface ParsedBlockV2 {
  blockId: string;
  kind: 'heading' | 'paragraph' | 'table' | 'figure' | 'list';
  text: string;
  location: LocationV2;
  readingOrder: number;
}

function archive(bytes: Uint8Array) {
  let size = 0;
  const files = unzipSync(bytes, {
    filter(entry) {
      if (
        !/^(word\/document.xml|xl\/(workbook.xml|_rels\/workbook.xml.rels|sharedStrings.xml|styles.xml|worksheets\/[^/]+\.xml))$/.test(
          entry.name,
        )
      )
        return false;
      size += entry.originalSize;
      if (size > 12 * 1024 * 1024) throw Error('ARCHIVE_TOO_LARGE');
      return true;
    },
  });
  return (name: string, optional = false) => {
    if (!files[name] && optional) return '';
    if (!files[name]) throw Error('MISSING_PART');
    const value = strFromU8(files[name]);
    if (/<!DOCTYPE|<!ENTITY/i.test(value)) throw Error('UNSUPPORTED_XML');
    return value;
  };
}

type WordNode = Record<string, WordNode[] | string>;

/**
 * Preserved linear DOCX paragraph collector.
 * Crucially keeps paragraph numbering identical to v1 even inside tables
 * (required for contract.docx / helpdesk.docx 30-case baseline compatibility).
 */
export function word(bytes: Uint8Array): Chunk[] {
  const xml = archive(bytes)('word/document.xml');
  const nodes: WordNode[] = new XMLParser({
    preserveOrder: true,
    removeNSPrefix: true,
    trimValues: false,
    parseTagValue: false,
  }).parse(xml);
  const chunks: Chunk[] = [];
  let paragraph = 0;
  function collect(nodes: WordNode[], insideText = false): string {
    let value = '';
    for (const node of nodes)
      for (const [tag, children] of Object.entries(node)) {
        if (tag === 'del' || tag === 'instrText') continue;
        if (tag === '#text' && insideText) value += children;
        if (tag === 'tab' || tag === 'br') value += ' ';
        if (Array.isArray(children)) {
          const content = collect(children, tag === 't');
          if (tag === 'p') {
            paragraph++;
            if (content.trim())
              chunks.push({ text: content.trim(), location: { kind: 'docx', paragraph } });
          } else value += content;
        }
      }
    return value;
  }
  collect(nodes);
  return chunks;
}

/**
 * v2 DOCX parser: preserves the exact same linear `paragraph` index as v1,
 * while also attaching `table: { tableIndex, row, col }` metadata and `blockId`
 * via schemaVersion: 2.
 */
export function wordV2(bytes: Uint8Array): ParsedBlockV2[] {
  const xml = archive(bytes)('word/document.xml');
  const nodes: WordNode[] = new XMLParser({
    preserveOrder: true,
    removeNSPrefix: true,
    trimValues: false,
    parseTagValue: false,
  }).parse(xml);
  const blocks: ParsedBlockV2[] = [];
  let paragraph = 0;
  let tableCounter = -1;
  let readingOrder = 0;

  function collect(
    list: WordNode[],
    insideText: boolean,
    tableCtx: { tableIndex: number; row: number; col: number } | null,
  ): string {
    let value = '';
    let localRow = tableCtx?.row ?? 0;
    let localCol = tableCtx?.col ?? 0;
    for (const node of list) {
      for (const [tag, children] of Object.entries(node)) {
        if (tag === 'del' || tag === 'instrText') continue;
        if (tag === '#text' && insideText) value += children;
        if (tag === 'tab' || tag === 'br') value += ' ';
        if (!Array.isArray(children)) continue;

        if (tag === 'tbl') {
          tableCounter++;
          value += collect(children, false, { tableIndex: tableCounter, row: 0, col: 0 });
        } else if (tag === 'tr' && tableCtx) {
          localRow++;
          value += collect(children, false, {
            tableIndex: tableCtx.tableIndex,
            row: localRow,
            col: 0,
          });
        } else if (tag === 'tc' && tableCtx) {
          localCol++;
          value += collect(children, false, {
            tableIndex: tableCtx.tableIndex,
            row: tableCtx.row,
            col: localCol,
          });
        } else {
          const content = collect(children, tag === 't', tableCtx);
          if (tag === 'p') {
            paragraph++;
            const trimmed = content.trim();
            if (trimmed) {
              const blockId = `docx-p${paragraph}`;
              const loc: LocationV2 = {
                schemaVersion: 2,
                kind: 'docx',
                paragraph,
                blockId,
                engine: 'pinrag-doc-parser',
                engineVersion: '2.0.0',
                evidenceOrigin: 'native_text',
                reviewStatus: 'approved',
                ...(tableCtx && tableCtx.row > 0 && tableCtx.col > 0
                  ? {
                      table: {
                        tableIndex: tableCtx.tableIndex,
                        row: tableCtx.row,
                        col: tableCtx.col,
                      },
                    }
                  : {}),
              };
              blocks.push({
                blockId,
                kind: tableCtx ? 'table' : 'paragraph',
                text: trimmed,
                location: loc,
                readingOrder: readingOrder++,
              });
            }
          } else {
            value += content;
          }
        }
      }
    }
    return value;
  }

  collect(nodes, false, null);
  return blocks;
}

type Cell = { r: string; s?: string; t?: string; v?: string; is?: Rich; f?: unknown };
type Rich = { t?: string; r?: { t?: string }[] };
type Sheet = {
  sheetData: { row?: { r: string; c?: Cell[] }[] };
  mergeCells?: { mergeCell: { ref: string }[] };
};

// Standard ECMA-376 built-in date/number format IDs
const BUILTIN_NUM_FMTS: Record<number, string> = {
  14: 'yyyy-mm-dd',
  15: 'd-mmm-yy',
  16: 'd-mmm',
  17: 'mmm-yy',
  18: 'h:mm AM/PM',
  19: 'h:mm:ss AM/PM',
  20: 'h:mm',
  21: 'h:mm:ss',
  22: 'yyyy-mm-dd h:mm',
  9: '0%',
  10: '0.00%',
  11: '0.00E+00',
  45: 'mm:ss',
  46: '[h]:mm:ss',
  47: 'mm:ss.0',
};

function rich(s?: Rich) {
  return s?.t ?? s?.r?.map((x) => x.t ?? '').join('') ?? '';
}

function address(ref: string) {
  const match = /^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(ref);
  if (!match) throw Error('BAD_CELL');
  return [
    Number(match[2]),
    [...match[1]].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0),
  ] as const;
}

function excelSerialToIsoDate(serial: number, date1904: boolean): string {
  // Excel 1900 epoch quirk (1900-02-29 bug): base is 1899-12-30
  const baseMs = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  const adjusted = date1904 ? serial : serial < 60 ? serial + 1 : serial;
  const wholeDays = Math.floor(adjusted);
  const frac = adjusted - wholeDays;
  const d = new Date(baseMs + wholeDays * 86400000 + Math.round(frac * 86400000));
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  if (frac > 1e-6) {
    const hh = String(d.getUTCHours()).padStart(2, '0');
    const mm = String(d.getUTCMinutes()).padStart(2, '0');
    return `${y}-${m}-${day} ${hh}:${mm}`;
  }
  return `${y}-${m}-${day}`;
}

function loadStyleFormats(stylesXml: string): Map<number, string> {
  const styleToFmt = new Map<number, string>();
  if (!stylesXml) return styleToFmt;
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '',
    removeNSPrefix: true,
    parseTagValue: false,
    isArray: (name) => ['numFmt', 'xf'].includes(name),
  });
  const parsed = parser.parse(stylesXml)?.styleSheet;
  const custom = new Map<number, string>();
  for (const nf of parsed?.numFmts?.numFmt ?? []) {
    if (nf.numFmtId && nf.formatCode) custom.set(Number(nf.numFmtId), String(nf.formatCode));
  }
  const cellXfs = parsed?.cellXfs?.xf ?? [];
  cellXfs.forEach((xf: { numFmtId?: string }, idx: number) => {
    const id = Number(xf.numFmtId ?? 0);
    const fmt = custom.get(id) ?? BUILTIN_NUM_FMTS[id];
    if (fmt) styleToFmt.set(idx, fmt);
  });
  return styleToFmt;
}

function detectFormat(
  raw: string,
  fmtCode: string | undefined,
  date1904: boolean,
): { kind: ExcelDiagnostic['kind']; formatted: string } | null {
  if (!fmtCode || !/^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(raw)) return null;
  const num = Number(raw);
  if (!Number.isFinite(num)) return null;

  // Strip quoted literals and color brackets
  const stripped = fmtCode.replace(/"[^"]*"/g, '').replace(/\[[^\]]*\]/g, '');
  if (/[ymdhs]/i.test(stripped) && num >= 1 && num <= 2958465) {
    return { kind: 'date_serial', formatted: excelSerialToIsoDate(num, date1904) };
  }
  // Leading-zero fixed-width numeric code e.g. "00000" or "0000"
  if (/^0{2,}$/.test(stripped.trim()) && Number.isInteger(num) && num >= 0) {
    return {
      kind: 'leading_zero',
      formatted: String(num).padStart(stripped.trim().length, '0'),
    };
  }
  // Percentage format
  if (stripped.includes('%')) {
    const decimals = (stripped.match(/0\.(0+)%/)?.[1]?.length ?? 0);
    return {
      kind: 'formatted_number',
      formatted: `${(num * 100).toFixed(decimals)}%`,
    };
  }
  return null;
}

export function excel(bytes: Uint8Array, headers: number): Chunk[] {
  const { blocks } = excelInternal(bytes, headers, false);
  return blocks.map((b) => ({
    text: b.text,
    location: { kind: 'xlsx', sheet: b.location.sheet!, row: b.location.row! },
  }));
}

export function excelV2(
  bytes: Uint8Array,
  headers: number,
  options?: { applyFormattedValues?: boolean },
): { blocks: ParsedBlockV2[]; diagnostics: ExcelDiagnostic[] } {
  return excelInternal(bytes, headers, options?.applyFormattedValues ?? true);
}

function excelInternal(
  bytes: Uint8Array,
  headers: number,
  applyFormatted: boolean,
): { blocks: ParsedBlockV2[]; diagnostics: ExcelDiagnostic[] } {
  const read = archive(bytes);
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '',
    removeNSPrefix: true,
    parseTagValue: false,
    isArray: (name) => ['sheet', 'Relationship', 'si', 'row', 'c', 'mergeCell', 'r'].includes(name),
  });
  const wb = parser.parse(read('xl/workbook.xml')).workbook;
  const date1904 = wb?.workbookPr?.date1904 === '1' || wb?.workbookPr?.date1904 === 'true';
  const sheets: { name: string; id: string; state?: string }[] = wb.sheets.sheet;
  const rels: { Id: string; Target: string }[] = parser.parse(read('xl/_rels/workbook.xml.rels'))
    .Relationships.Relationship;
  const shared: Rich[] = parser.parse(read('xl/sharedStrings.xml', true)).sst?.si ?? [];
  const styleFormats = loadStyleFormats(read('xl/styles.xml', true));

  const blocks: ParsedBlockV2[] = [];
  const diagnostics: ExcelDiagnostic[] = [];
  let readingOrder = 0;

  for (const sheet of sheets) {
    if (sheet.state && sheet.state !== 'visible') continue;
    const target = rels.find((r) => r.Id === sheet.id)?.Target;
    if (!target) throw Error('MISSING_SHEET');
    const path = posix.resolve('/xl', target).slice(1);
    const data: Sheet = parser.parse(read(path)).worksheet;
    const cells = new Map<string, string>();
    const rows = data.sheetData.row ?? [];
    for (const row of rows) {
      for (const cell of row.c ?? []) {
        if (cell.f !== undefined || cell.t === 'e') throw Error('FORMULA_OR_ERROR_CELL');
        const [r, c] = address(cell.r);
        if (r !== Number(row.r)) throw Error('ROW_MISMATCH');
        let value =
          cell.t === 's'
            ? rich(shared[Number(cell.v)])
            : cell.t === 'inlineStr'
              ? rich(cell.is)
              : (cell.v ?? '');
        value = value.trim();

        // Check Excel number/date/leading-zero formatting on numeric cells
        if (value && (!cell.t || cell.t === 'n') && cell.s !== undefined) {
          const fmtCode = styleFormats.get(Number(cell.s));
          const detected = detectFormat(value, fmtCode, date1904);
          if (detected) {
            diagnostics.push({
              sheet: sheet.name,
              row: r,
              col: c,
              cellRef: cell.r,
              kind: detected.kind,
              rawValue: value,
              formattedValue: detected.formatted,
              formatCode: fmtCode!,
            });
            if (applyFormatted) value = detected.formatted;
          }
        }
        cells.set([r, c].join(), value);
      }
    }
    let expanded = 0;
    for (const merge of data.mergeCells?.mergeCell ?? []) {
      const [[r, c], [endR, endC]] = merge.ref.split(':').map(address);
      if (endR > headers) throw Error('MERGED_DATA');
      const value = cells.get([r, c].join()) ?? '';
      for (let i = r; i <= endR; i++) {
        for (let j = c; j <= endC; j++) {
          if (++expanded > 20000) throw Error('MERGE_LIMIT');
          cells.set([i, j].join(), value);
        }
      }
    }
    for (const row of rows) {
      const r = Number(row.r);
      if (r <= headers) continue;
      const fields: string[] = [];
      const headerPaths: string[] = [];
      for (const cell of row.c ?? []) {
        const [, c] = address(cell.r);
        const value = cells.get([r, c].join());
        if (!value) continue;
        const labels = new Set<string>();
        for (let i = 1; i <= headers; i++) {
          const title = cells.get([i, c].join());
          if (title) labels.add(title);
        }
        if (!labels.size) throw Error('MISSING_HEADER');
        const label = [...labels].join('/');
        headerPaths.push(label);
        fields.push(label + '=' + value);
      }
      if (fields.length) {
        const blockId = `xlsx-${sheet.name}-r${r}`;
        blocks.push({
          blockId,
          kind: 'table',
          text: fields.join(' | '),
          readingOrder: readingOrder++,
          location: {
            schemaVersion: 2,
            kind: 'xlsx',
            sheet: sheet.name,
            row: r,
            headerPath: headerPaths,
            blockId,
            engine: 'pinrag-doc-parser',
            engineVersion: '2.0.0',
            evidenceOrigin: 'native_text',
            reviewStatus: 'approved',
          },
        });
      }
    }
  }
  return { blocks, diagnostics };
}
