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
  ['客服方案', '首次响应', null, '单位'],
  [null, '渠道', '时限', null],
  ['CS-03', '在线客服', '60', '分钟'],
  ['CS-03', '邮件', '12', '小时'],
  ['CS-02', '在线客服', '30', '分钟'],
  ['CS-02', '邮件', '4', '小时'],
  ['CS-01', '邮件', '2', '小时'],
  ['CS-01', '在线客服', '15', '分钟'],
  ['CS-01', '电话回拨', '15', '分钟'],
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
                (version === 1 && i === 7 && j === 2 ? '30' : value) +
                '</t></is></c>',
          )
          .join('') +
        '</row>',
    )
    .join('');
  office(
    'support-v' + version + '.xlsx',
    'xl/workbook.xml',
    {
      'xl/workbook.xml':
        '<workbook xmlns="' +
        ns +
        '" xmlns:r="' +
        rel +
        '"><sheets><sheet name="客服响应" sheetId="1" r:id="rId1"/></sheets></workbook>',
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
function document(name, paragraphs) {
  office(
    name,
    'word/document.xml',
    {
      'word/document.xml':
        '<w:document xmlns:w="' +
        base +
        'wordprocessingml/2006/main"><w:body>' +
        paragraphs.map((text) => '<w:p><w:r><w:t>' + text + '</w:t></w:r></w:p>').join('') +
        '</w:body></w:document>',
    },
    { 'word/document.xml': 'wordprocessingml.document.main' },
  );
}
document('helpdesk.docx', [
  '重复扣款工单需要提供交易流水号和付款截图。',
  '投诉升级由客服值班主管跟进。',
]);
document('contract.docx', [
  '虚构合同示例：保密期限为合作结束后 24 个月。',
  '虚构合同示例：续约通知应提前 30 天书面发出。',
  '虚构合同示例：成果验收期限为收到交付物后 5 个工作日。',
  '虚构合同示例：变更服务范围需要双方签署补充协议。',
  '虚构内部流程：非标准条款由法务经理复核。',
  '虚构内部流程：合同用印申请需附审批记录和定稿文件。',
  '虚构内部流程：签署后的合同正本交档案管理员保管。',
]);
const pdf = await PDFDocument.create();
pdf.setCreationDate(new Date(0));
pdf.setModificationDate(new Date(0));
for (const text of [
  'Clause L-12: Notices go to the Legal Desk.',
  'Clause L-24: Amendments require a signed annex.',
]) {
  const page = pdf.addPage();
  page.drawText('FICTIONAL AGREEMENT  /  TRAINING EXHIBIT', { x: 48, y: 756, size: 12 });
  page.drawText(text, { x: 48, y: 705, size: 16 });
}
writeFileSync(dir + 'clauses.pdf', await pdf.save());
