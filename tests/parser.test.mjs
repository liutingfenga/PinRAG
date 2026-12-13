import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import { unzipSync, zipSync, strToU8, strFromU8 } from 'fflate';
import { parse } from '../packages/doc-parser/dist/index.js';

const fixture = (name) => readFile('deploy/sample-data/' + name);
test('retains original row and full merged header path for identical prices', async () => {
  const chunks = await parse(await fixture('rates-v2.xlsx'), 'xlsx', 2);
  assert.equal(chunks.length, 7);
  assert.deepEqual(chunks[5].location, { kind: 'xlsx', sheet: '报价', row: 8 });
  assert.match(chunks[5].text, /仓储费\/计费单位=每托每天 .*仓储费\/单价=6/);
  assert.match(chunks[6].text, /每箱每天/);
});
test('unsupported formulas fail instead of using stale cached results', async () => {
  const files = unzipSync(await fixture('rates-v2.xlsx'));
  const path = 'xl/worksheets/sheet1.xml';
  files[path] = strToU8(strFromU8(files[path]).replace('<is>', '<f>2+2</f><is>'));
  await assert.rejects(parse(zipSync(files), 'xlsx', 2), /FORMULA_OR_ERROR_CELL/);
});
test('resolves shared strings, including rich text, in a real sheet part', async () => {
  const files = unzipSync(await fixture('rates-v2.xlsx'));
  const path = 'xl/worksheets/sheet1.xml';
  files[path] = strToU8(
    strFromU8(files[path]).replace('t="inlineStr"><is><t>仓库</t></is>', 't="s"><v>0</v>'),
  );
  files['xl/sharedStrings.xml'] = strToU8('<sst><si><r><t>仓</t></r><r><t>库</t></r></si></sst>');
  assert.match((await parse(zipSync(files), 'xlsx', 2))[0].text, /仓库=AMS-02/);
});
test('DOCX keeps body paragraph positions and TXT counts blank lines', async () => {
  const rows = await parse(await fixture('warehouse.docx'), 'docx');
  assert.equal(rows[8].location.paragraph, 9);
  assert.match(rows[8].text, /90 天/);
  assert.equal((await parse(Buffer.from('\n\n业务'), 'txt'))[0].location.line, 3);
});
test('PDF keeps page numbers and refuses silent page loss', async () => {
  const input = await fixture('docks.pdf');
  const pages = await parse(input, 'pdf');
  assert.equal(pages[1].location.page, 2);
  assert.match(pages[1].text, /R-04/);
  const pdf = await PDFDocument.load(input);
  pdf.addPage();
  await assert.rejects(parse(await pdf.save(), 'pdf'), /NO_TEXT_PAGES:3/);
});
