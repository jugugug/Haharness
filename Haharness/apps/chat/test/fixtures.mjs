import { strToU8, zipSync } from 'fflate';
import { createCanvas, PDFDocument } from '@napi-rs/canvas';

export function card() {
  const canvas = createCanvas(480, 200);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#145ea8';
  ctx.fillRect(0, 0, 480, 200);
  ctx.fillStyle = 'white';
  ctx.font = 'bold 76px Arial';
  ctx.fillText('KITE 839', 58, 126);
  return canvas.toBuffer('image/png');
}
export function labeledCard(label, bg, width = 320, height = 160) {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 42px Arial';
  ctx.fillText(label, 24, Math.round(height * 0.62));
  return canvas.toBuffer('image/png');
}
export function report() {
  const doc = new PDFDocument();
  for (const label of ['North: 52', 'South: 716']) {
    const page = doc.beginPage(360, 160);
    page.font = '30px Arial';
    page.fillText(label, 40, 64);
    doc.endPage();
  }
  const scan = doc.beginPage(480, 200);
  scan.fillStyle = '#087352';
  scan.fillRect(70, 40, 200, 120);
  doc.endPage();
  return doc.close();
}
export function twoPageScan() {
  const doc = new PDFDocument();
  for (const color of ['#087352', '#145ea8']) {
    const scan = doc.beginPage(360, 180);
    scan.fillStyle = color;
    scan.fillRect(40, 30, 160, 90);
    doc.endPage();
  }
  return doc.close();
}
export const sheet = Buffer.from('地区,库存\n北区,61\n南区,932');

export function officeExamples() {
  const docx = zipSync({ 'word/document.xml': strToU8('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
    ['会务记录', '白桦展厅的签到处在东门。'].map((v) => '<w:p><w:r><w:t>' + v + '</w:t></w:r></w:p>').join('') +
    '</w:body></w:document>') });
  const xlsx = zipSync({
    'xl/workbook.xml': strToU8('<workbook><sheets><sheet name="销售" r:id="tab"/></sheets></workbook>'),
    'xl/_rels/workbook.xml.rels': strToU8('<Relationships><Relationship Id="tab" Target="worksheets/sheet3.xml"/></Relationships>'),
    'xl/sharedStrings.xml': strToU8('<sst><si><t>南区</t></si></sst>'),
    'xl/worksheets/sheet3.xml': strToU8('<worksheet><sheetData><row r="8"><c r="A8" t="s"><v>0</v></c><c r="C8"><f>3*2</f><v>6</v></c></row></sheetData></worksheet>'),
  });
  return { docx, xlsx };
}
