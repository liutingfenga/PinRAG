import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import { unzipSync, zipSync, strToU8, strFromU8 } from 'fflate';
import { parse } from '../packages/doc-parser/dist/index.js';

const fixture = (name) => readFile('deploy/sample-data/' + name);
test('retains original row and full merged header path for identical deadlines', async () => {
  const chunks = await parse(await fixture('support-v2.xlsx'), 'xlsx', 2);
  assert.equal(chunks.length, 7);
  assert.deepEqual(chunks[5].location, { kind: 'xlsx', sheet: '客服响应', row: 8 });
  assert.match(chunks[5].text, /首次响应\/渠道=在线客服 .*首次响应\/时限=15/);
  assert.match(chunks[6].text, /电话回拨/);
});
test('unsupported formulas fail instead of using stale cached results', async () => {
  const files = unzipSync(await fixture('support-v2.xlsx'));
  const path = 'xl/worksheets/sheet1.xml';
  files[path] = strToU8(strFromU8(files[path]).replace('<is>', '<f>2+2</f><is>'));
  await assert.rejects(parse(zipSync(files), 'xlsx', 2), /FORMULA_OR_ERROR_CELL/);
});
test('resolves shared strings, including rich text, in a real sheet part', async () => {
  const files = unzipSync(await fixture('support-v2.xlsx'));
  const path = 'xl/worksheets/sheet1.xml';
  files[path] = strToU8(
    strFromU8(files[path]).replace('t="inlineStr"><is><t>客服方案</t></is>', 't="s"><v>0</v>'),
  );
  files['xl/sharedStrings.xml'] = strToU8(
    '<sst><si><r><t>客服</t></r><r><t>方案</t></r></si></sst>',
  );
  assert.match((await parse(zipSync(files), 'xlsx', 2))[0].text, /客服方案=CS-03/);
});
test('DOCX keeps body paragraph positions and TXT counts blank lines', async () => {
  const rows = await parse(await fixture('contract.docx'), 'docx');
  assert.equal(rows[6].location.paragraph, 7);
  assert.match(rows[6].text, /档案管理员/);
  assert.equal((await parse(Buffer.from('\n\n业务'), 'txt'))[0].location.line, 3);
});
test('PDF keeps page numbers and refuses silent page loss', async () => {
  const input = await fixture('clauses.pdf');
  const pages = await parse(input, 'pdf');
  assert.equal(pages[1].location.page, 2);
  assert.match(pages[1].text, /L-24/);
  const pdf = await PDFDocument.load(input);
  pdf.addPage();
  await assert.rejects(parse(await pdf.save(), 'pdf'), /NO_TEXT_PAGES:3/);
});
