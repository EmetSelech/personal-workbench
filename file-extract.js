// 文件内容提取：把常见文档转成纯文本，供 AI 阅读理解并整理进待办/日历/文档。
// 仅依赖 Node 内置模块与项目已有的 xlsx，便于宿主测试。
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const MAX_CHARS = 120000;

const TEXT_EXTS = new Set([
  '.txt', '.md', '.markdown', '.csv', '.tsv', '.json', '.jsonl', '.log',
  '.xml', '.yml', '.yaml', '.ini', '.conf', '.cfg', '.srt', '.vtt',
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.java', '.c', '.h',
  '.cpp', '.hpp', '.cs', '.go', '.rs', '.php', '.rb', '.sh', '.bat', '.ps1',
  '.sql', '.css', '.scss', '.less'
]);
const HTML_EXTS = new Set(['.html', '.htm', '.xhtml']);
const LEGACY_HINTS = {
  '.doc': '旧版 Word（.doc）无法直接解析，请在 Word 中另存为 .docx 后重试',
  '.ppt': '旧版 PowerPoint（.ppt）无法直接解析，请另存为 .pptx 后重试',
  '.wps': 'WPS 专有格式无法解析，请另存为 .docx 或 .xlsx 后重试',
  '.et': 'WPS 表格专有格式无法解析，请另存为 .xlsx 后重试'
};

function decodeEntities(text) {
  const map = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
  return String(text).replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (all, code) => {
    if (map[code]) return map[code];
    if (code[0] === '#') {
      const num = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      if (Number.isFinite(num) && num > 0) return String.fromCharCode(num);
    }
    return all;
  });
}

function htmlToText(html) {
  return decodeEntities(
    String(html)
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|tr|h[1-6]|section|article)>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
  );
}

/* ---------- 极简 ZIP 读取（docx / pptx 本质是 zip） ---------- */
function findEocd(buf) {
  const min = Math.max(0, buf.length - 66000);
  for (let i = buf.length - 22; i >= min; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) return i;
  }
  return -1;
}

function unzipEntries(buf) {
  const eocd = findEocd(buf);
  if (eocd < 0) throw new Error('不是有效的 ZIP/DOCX 文件');
  const count = buf.readUInt16LE(eocd + 10);
  let offset = buf.readUInt32LE(eocd + 16);
  const entries = new Map();
  for (let i = 0; i < count; i += 1) {
    if (offset + 46 > buf.length || buf.readUInt32LE(offset) !== 0x02014b50) break;
    const method = buf.readUInt16LE(offset + 10);
    const compSize = buf.readUInt32LE(offset + 20);
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const localOffset = buf.readUInt32LE(offset + 42);
    const name = buf.slice(offset + 46, offset + 46 + nameLen).toString('utf8');
    const lhNameLen = buf.readUInt16LE(localOffset + 26);
    const lhExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lhNameLen + lhExtraLen;
    entries.set(name, { method, data: buf.slice(dataStart, dataStart + compSize) });
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function readEntry(entries, name) {
  const entry = entries.get(name);
  if (!entry) return null;
  if (entry.method === 0) return entry.data;
  if (entry.method === 8) return zlib.inflateRawSync(entry.data);
  throw new Error('压缩格式暂不支持');
}

function xmlToText(xml) {
  return decodeEntities(
    String(xml)
      .replace(/<w:tab[^>]*\/>/g, '\t')
      .replace(/<w:br[^>]*\/>/g, '\n')
      .replace(/<\/w:p>/g, '\n')
      .replace(/<\/a:p>/g, '\n')
      .replace(/<[^>]+>/g, '')
  );
}

function extractDocx(buf) {
  const entries = unzipEntries(buf);
  const xml = readEntry(entries, 'word/document.xml');
  if (!xml) throw new Error('docx 内缺少正文内容');
  return xmlToText(xml);
}

function extractPptx(buf) {
  const entries = unzipEntries(buf);
  const slides = [...entries.keys()]
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    .sort((a, b) => {
      const na = Number((a.match(/slide(\d+)\.xml$/) || [])[1] || 0);
      const nb = Number((b.match(/slide(\d+)\.xml$/) || [])[1] || 0);
      return na - nb;
    });
  if (!slides.length) throw new Error('pptx 内没有找到幻灯片');
  return slides
    .map((name, index) => {
      const text = xmlToText(readEntry(entries, name).toString('utf8')).replace(/\n{2,}/g, '\n').trim();
      return `### 幻灯片 ${index + 1}\n${text}`;
    })
    .join('\n\n');
}

/* ---------- 电子表格 ---------- */
function extractSpreadsheet(buf) {
  const XLSX = require('xlsx');
  const workbook = XLSX.read(buf, { type: 'buffer', cellDates: true });
  return workbook.SheetNames.map((sheetName) => {
    const csv = XLSX.utils.sheet_to_csv(workbook.Sheets[sheetName], { blankrows: false });
    return `### 工作表：${sheetName}\n${csv}`;
  }).join('\n\n');
}

/* ---------- PDF（尽力而为，支持 FlateDecode 与常见文本指令） ---------- */
function decodePdfString(literal) {
  return String(literal).replace(/\\([nrtbf()\\]|[0-7]{1,3})/g, (all, code) => {
    if (/^[0-7]/.test(code)) return String.fromCharCode(parseInt(code, 8));
    switch (code) {
      case 'n': return '\n';
      case 'r': return '\r';
      case 't': return '\t';
      case 'b': return '\b';
      case 'f': return '\f';
      default: return code;
    }
  });
}

function pdfTextFromContent(content) {
  const re = /\(((?:\\.|[^\\()])*)\)\s*(?:Tj|'|")|\[((?:[^\[\]\\]|\\.)*)\]\s*TJ|(T\*|Td|TD|ET)/g;
  let out = '';
  let line = '';
  let match;
  while ((match = re.exec(content))) {
    if (match[3]) {
      out += `${line}\n`;
      line = '';
      continue;
    }
    if (match[1] !== undefined) {
      line += decodePdfString(match[1]);
      continue;
    }
    if (match[2] !== undefined) {
      const inner = /\(((?:\\.|[^\\()])*)\)/g;
      let piece;
      while ((piece = inner.exec(match[2]))) line += decodePdfString(piece[1]);
    }
  }
  out += line;
  return out;
}

function extractPdf(buf) {
  const raw = buf.toString('latin1');
  const chunks = [];
  const re = /stream\r?\n/g;
  let match;
  while ((match = re.exec(raw))) {
    const start = match.index + match[0].length;
    const end = raw.indexOf('endstream', start);
    if (end < 0) break;
    const slice = buf.slice(start, end);
    let text = '';
    try {
      text = zlib.inflateSync(slice).toString('latin1');
    } catch {
      text = slice.toString('latin1');
    }
    if (/\bT[jJ]\b/.test(text)) chunks.push(pdfTextFromContent(text));
  }
  const text = chunks.join('\n').replace(/[ \t]{2,}/g, ' ').trim();
  if (!text) throw new Error('未能从 PDF 中提取文字（可能是扫描件或纯图片 PDF）');
  return text;
}

/* ---------- RTF ---------- */
function extractRtf(text) {
  return String(text)
    .replace(/\\'([0-9a-f]{2})/gi, (all, hex) => Buffer.from([parseInt(hex, 16)]).toString('latin1'))
    .replace(/\\u(-?\d+)\??/g, (all, num) => {
      const code = Number(num);
      return String.fromCharCode(code < 0 ? code + 65536 : code);
    })
    .replace(/\\[a-zA-Z]+-?\d*\s?/g, ' ')
    .replace(/[{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 提取单个文件的可读文本。
 * @param {string} filePath 绝对路径
 * @returns {{name:string, ext:string, size:number, chars:number, text:string, warning:string}}
 */
function extractFile(filePath) {
  const stat = fs.statSync(filePath);
  if (!stat.isFile()) throw new Error('不是文件');
  const name = path.basename(filePath);
  const ext = path.extname(filePath).toLowerCase();
  let text = '';

  if (TEXT_EXTS.has(ext) || HTML_EXTS.has(ext)) {
    const decoded = fs.readFileSync(filePath, 'utf8');
    text = HTML_EXTS.has(ext) ? htmlToText(decoded) : decoded;
  } else if (ext === '.xlsx' || ext === '.xlsm' || ext === '.xls') {
    text = extractSpreadsheet(fs.readFileSync(filePath));
  } else if (ext === '.docx') {
    text = extractDocx(fs.readFileSync(filePath));
  } else if (ext === '.pptx') {
    text = extractPptx(fs.readFileSync(filePath));
  } else if (ext === '.pdf') {
    text = extractPdf(fs.readFileSync(filePath));
  } else if (ext === '.rtf') {
    text = extractRtf(fs.readFileSync(filePath, 'latin1'));
  } else if (LEGACY_HINTS[ext]) {
    throw new Error(LEGACY_HINTS[ext]);
  } else {
    throw new Error(`暂不支持 ${ext || '该'} 格式，可先转换为 txt、docx、pdf 或 xlsx`);
  }

  text = String(text).replace(/\r\n/g, '\n').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
  if (!text) throw new Error('文件内容为空或无法提取文字');
  let warning = '';
  if (text.includes('\uFFFD')) {
    warning = '文件可能不是 UTF-8 编码，部分字符可能显示异常，建议另存为 UTF-8 后重试';
  }
  if (text.length > MAX_CHARS) {
    text = text.slice(0, MAX_CHARS);
    warning = `${warning ? warning + '；' : ''}内容过长，仅保留前 ${MAX_CHARS} 字`;
  }
  return { name, ext, size: stat.size, chars: text.length, text, warning };
}

module.exports = {
  extractFile,
  extractDocx,
  extractPptx,
  extractSpreadsheet,
  extractPdf,
  extractRtf,
  htmlToText,
  unzipEntries,
  MAX_CHARS
};
