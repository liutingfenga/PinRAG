import { writeFileSync } from 'node:fs';
import { zipSync, strToU8 } from 'fflate';
import { PDFDocument } from 'pdf-lib';
const base = 'http://schemas.openxmlformats.org/';
const rel = base + 'officeDocument/2006/relationships';
const dir = 'deploy/sample-data/';
function links(type, target) {
  return (
    '<Relationships xmlns="' +
    base +
    'package/2006/relationships"><Relationship Id="rId1" Type="' +
    rel +
    '/' +
    type +
    '" Target="' +
    target +
    '"/></Relationships>'
  );
}
function office(name, root, parts, types) {
  const files = {
    '[Content_Types].xml':
      '<Types xmlns="' +
      base +
      'package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      Object.entries(types)
        .map(
          ([path, type]) =>
            '<Override PartName="/' +
            path +
            '" ContentType="application/vnd.openxmlformats-officedocument.' +
            type +
            '+xml"/>',
        )
        .join('') +
      '</Types>',
    '_rels/.rels': links('officeDocument', root),
    ...parts,
  };
  writeFileSync(
    dir + name,
    zipSync(
      Object.fromEntries(Object.entries(files).map(([name, value]) => [name, strToU8(value)])),
      { mtime: new Date(2026, 0, 1) },
    ),
  );
}
const rows = [
  ['仓库', '仓储费', null, '币种'],
  [null, '计费单位', '单价', null],
  ['AMS-02', '每托每天', '8', 'EUR'],
  ['AMS-02', '每箱每天', '2', 'EUR'],
  ['LAX-03', '每托每天', '7', 'USD'],
  ['LAX-03', '每箱每天', '3', 'USD'],
  ['SHA-01', '每件每天', '1', 'CNY'],
  ['SHA-01', '每托每天', '6', 'CNY'],
  ['SHA-01', '每箱每天', '6', 'CNY'],
];
const ns = base + 'spreadsheetml/2006/main';
for (const version of [1, 2]) {
  const sheet = rows
    .map(
      (row, i) =>
        '<row r="' +
        (i + 1) +
        '">' +
        row
          .map((value, j) =>
            value === null
              ? ''
              : '<c r="' +
                String.fromCharCode(65 + j) +
                (i + 1) +
                '" t="inlineStr"><is><t>' +
                (version === 1 && i === 7 && j === 2 ? '5' : value) +
                '</t></is></c>',
          )
          .join('') +
        '</row>',
    )
    .join('');
  office(
    'rates-v' + version + '.xlsx',
    'xl/workbook.xml',
    {
      'xl/workbook.xml':
        '<workbook xmlns="' +
        ns +
        '" xmlns:r="' +
        rel +
        '"><sheets><sheet name="报价" sheetId="1" r:id="rId1"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels': links('worksheet', 'worksheets/sheet1.xml'),
      'xl/worksheets/sheet1.xml':
        '<worksheet xmlns="' +
        ns +
        '"><sheetData>' +
        sheet +
        '</sheetData><mergeCells count="3"><mergeCell ref="A1:A2"/><mergeCell ref="B1:C1"/><mergeCell ref="D1:D2"/></mergeCells></worksheet>',
    },
    {
      'xl/workbook.xml': 'spreadsheetml.sheet.main',
      'xl/worksheets/sheet1.xml': 'spreadsheetml.worksheet',
    },
  );
}
const sop = [
  '入库预约需要提前 24 小时提交。',
  '破损包裹需要拍照留档并通知仓库主管。',
  '退货申请时限为签收后 7 天。',
  '库存盘点安排在每月最后一个工作日。',
  '出库复核需要核对订单号和商品编码。',
  '异常签收由客服主管负责。',
  '地址修改需要客户书面确认。',
  '冷藏区温度范围为 2 至 8 摄氏度。',
  '装箱清单需保存 90 天。',
];
office(
  'warehouse.docx',
  'word/document.xml',
  {
    'word/document.xml':
      '<w:document xmlns:w="' +
      base +
      'wordprocessingml/2006/main"><w:body>' +
      sop.map((text) => '<w:p><w:r><w:t>' + text + '</w:t></w:r></w:p>').join('') +
      '</w:body></w:document>',
  },
  { 'word/document.xml': 'wordprocessingml.document.main' },
);
const pdf = await PDFDocument.create();
pdf.setCreationDate(new Date(0));
pdf.setModificationDate(new Date(0));
for (const text of ['Dock code D-12: East entrance.', 'Returns desk R-04: North entrance.']) {
  pdf.addPage().drawText(text, { x: 40, y: 700, size: 14 });
}
writeFileSync(dir + 'docks.pdf', await pdf.save());
