import { unzipSync, strFromU8 } from 'fflate';
import { XMLParser } from 'fast-xml-parser';
import { posix } from 'node:path';
import type { Chunk } from '@pinrag/shared';

function archive(bytes: Uint8Array) {
  let size = 0;
  const files = unzipSync(bytes, {
    filter(entry) {
      if (
        !/^(word\/document.xml|xl\/(workbook.xml|_rels\/workbook.xml.rels|sharedStrings.xml|worksheets\/[^/]+\.xml))$/.test(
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

type Cell = { r: string; t?: string; v?: string; is?: Rich; f?: unknown };
type Rich = { t?: string; r?: { t?: string }[] };
type Sheet = {
  sheetData: { row?: { r: string; c?: Cell[] }[] };
  mergeCells?: { mergeCell: { ref: string }[] };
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

export function excel(bytes: Uint8Array, headers: number): Chunk[] {
  const read = archive(bytes);
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '',
    removeNSPrefix: true,
    parseTagValue: false,
    isArray: (name) => ['sheet', 'Relationship', 'si', 'row', 'c', 'mergeCell', 'r'].includes(name),
  });
  const sheets: { name: string; id: string; state?: string }[] = parser.parse(
    read('xl/workbook.xml'),
  ).workbook.sheets.sheet;
  const rels: { Id: string; Target: string }[] = parser.parse(read('xl/_rels/workbook.xml.rels'))
    .Relationships.Relationship;
  const shared: Rich[] = parser.parse(read('xl/sharedStrings.xml', true)).sst?.si ?? [];
  const chunks: Chunk[] = [];
  for (const sheet of sheets) {
    if (sheet.state && sheet.state !== 'visible') continue;
    const target = rels.find((r) => r.Id === sheet.id)?.Target;
    if (!target) throw Error('MISSING_SHEET');
    const path = posix.resolve('/xl', target).slice(1);
    const data: Sheet = parser.parse(read(path)).worksheet;
    const cells = new Map<string, string>();
    const rows = data.sheetData.row ?? [];
    for (const row of rows)
      for (const cell of row.c ?? []) {
        if (cell.f !== undefined || cell.t === 'e') throw Error('FORMULA_OR_ERROR_CELL');
        const [r, c] = address(cell.r);
        if (r !== Number(row.r)) throw Error('ROW_MISMATCH');
        const value =
          cell.t === 's'
            ? rich(shared[Number(cell.v)])
            : cell.t === 'inlineStr'
              ? rich(cell.is)
              : (cell.v ?? '');
        cells.set([r, c].join(), value.trim());
      }
    let expanded = 0;
    for (const merge of data.mergeCells?.mergeCell ?? []) {
      const [[r, c], [endR, endC]] = merge.ref.split(':').map(address);
      if (endR > headers) throw Error('MERGED_DATA');
      const value = cells.get([r, c].join()) ?? '';
      for (let i = r; i <= endR; i++)
        for (let j = c; j <= endC; j++) {
          if (++expanded > 20000) throw Error('MERGE_LIMIT');
          cells.set([i, j].join(), value);
        }
    }
    for (const row of rows) {
      const r = Number(row.r);
      if (r <= headers) continue;
      const fields: string[] = [];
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
        fields.push([...labels].join('/') + '=' + value);
      }
      if (fields.length)
        chunks.push({
          text: fields.join(' | '),
          location: { kind: 'xlsx', sheet: sheet.name, row: r },
        });
    }
  }
  return chunks;
}
