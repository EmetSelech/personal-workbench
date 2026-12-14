const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const XLSX = require('xlsx');
const { extractFile, extractDocx, extractPptx, extractPdf, extractRtf, htmlToText } = require('./file-extract');

function makeStoredZip(files) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const nameBuf = Buffer.from(name, 'utf8');
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    localParts.push(local, nameBuf, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(files).length, 8);
  eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, centralBuf, eocd]);
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-extract-'));

test('纯文本与 Markdown 直读', () => {
  const file = path.join(tmpDir, 'note.md');
  fs.writeFileSync(file, '# 标题\n\n- 事项一\n- 事项二\n', 'utf8');
  const out = extractFile(file);
  assert.match(out.text, /事项一/);
  assert.strictEqual(out.ext, '.md');
  assert.ok(out.chars > 0);
});

test('HTML 转纯文本', () => {
  const text = htmlToText('<h1>标题</h1><p>正文&nbsp;内容</p><script>x()</script>');
  assert.match(text, /标题/);
  assert.match(text, /正文/);
  assert.doesNotMatch(text, /x\(\)/);
});

test('docx 提取段落文本', () => {
  const xml = '<w:document><w:body><w:p><w:r><w:t>第一段</w:t></w:r></w:p><w:p><w:r><w:t>第二段</w:t></w:r></w:p></w:body></w:document>';
  const buf = makeStoredZip({ 'word/document.xml': xml });
  const text = extractDocx(buf);
  assert.match(text, /第一段/);
  assert.match(text, /第二段/);
  assert.ok(text.indexOf('第一段') < text.indexOf('第二段'));
});

test('pptx 按页提取文字', () => {
  const buf = makeStoredZip({
    'ppt/slides/slide1.xml': '<p:sld><a:t>封面标题</a:t></p:sld>',
    'ppt/slides/slide2.xml': '<p:sld><a:t>第二页</a:t></p:sld>'
  });
  const text = extractPptx(buf);
  assert.match(text, /幻灯片 1/);
  assert.match(text, /封面标题/);
  assert.match(text, /第二页/);
});

test('xlsx 转 CSV 文本', () => {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([
    ['日期', '事项'],
    ['2026-12-20', '体检']
  ]);
  XLSX.utils.book_append_sheet(wb, ws, '计划');
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  const file = path.join(tmpDir, 'plan.xlsx');
  fs.writeFileSync(file, buf);
  const out = extractFile(file);
  assert.match(out.text, /工作表：计划/);
  assert.match(out.text, /体检/);
});

test('PDF 提取基础文本', () => {
  const pdf = '%PDF-1.4\n1 0 obj << /Length 44 >>\nstream\nBT /F1 12 Tf 72 720 Td (Hello PDF) Tj ET\nendstream\nendobj\n%%EOF';
  const text = extractPdf(Buffer.from(pdf, 'latin1'));
  assert.match(text, /Hello PDF/);
});

test('扫描件 PDF 给出明确错误', () => {
  const pdf = '%PDF-1.4\n1 0 obj << >>\nstream\nq 1 0 0 1 0 0 cm /Im0 Do Q\nendstream\nendobj\n%%EOF';
  assert.throws(() => extractPdf(Buffer.from(pdf, 'latin1')), /未能从 PDF 中提取文字/);
});

test('RTF 去除控制符', () => {
  const text = extractRtf('{\\rtf1\\ansi 你好\\par 世界}');
  assert.match(text, /你好/);
  assert.match(text, /世界/);
});

test('旧版 doc 给出转换提示', () => {
  const file = path.join(tmpDir, 'old.doc');
  fs.writeFileSync(file, 'legacy', 'latin1');
  assert.throws(() => extractFile(file), /另存为 \.docx/);
});

test('不支持的类型给出提示', () => {
  const file = path.join(tmpDir, 'clip.exe');
  fs.writeFileSync(file, 'MZ', 'latin1');
  assert.throws(() => extractFile(file), /暂不支持/);
});

test.after(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
