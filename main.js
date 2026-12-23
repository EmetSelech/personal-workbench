const { app, BrowserWindow, ipcMain, Notification, Menu, Tray, nativeImage, protocol, dialog, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { spawn } = require('node:child_process');
const XLSX = require('xlsx');
const { mergeSync, stampSyncMeta, toSyncPayload, normalizeSyncMeta } = require('./sync-core');
const {
  isNewer,
  compareVersions,
  parseRelease,
  pickAsset,
  defaultUpdateConfig,
  normalizeUpdateConfig,
  buildDownloadUrls
} = require('./update-core');
const { extractFile } = require('./file-extract');

let win = null;
let data = null;
let lastSaved = null;
let reminderTimer = null;

const TODO_COLORS = ['blue', 'orange', 'green', 'purple', 'pink', 'teal'];

const dataFile = () => path.join(app.getPath('userData'), 'workbench-data.json');
const imagesDir = () => path.join(app.getPath('userData'), 'images');

// 文档内图片使用 appimg://<文件名> 引用，映射到用户数据目录
protocol.registerSchemesAsPrivileged([
  { scheme: 'appimg', privileges: { standard: true, secure: true, supportFetchAPI: true } }
]);

// 允许通过环境变量指定独立数据目录，便于多设备或测试时隔离数据
if (process.env.WORKBENCH_USER_DATA) {
  try {
    app.setPath('userData', path.resolve(process.env.WORKBENCH_USER_DATA));
  } catch (err) {
    console.error('设置自定义数据目录失败:', err);
  }
}

function defaultAssistant() {
  return {
    provider: { baseUrl: 'https://api.openai.com/v1', apiKey: '', model: 'gpt-4o-mini', extraPrompt: '' },
    memory: [],
    sessions: [],
    activeSessionId: null,
    pet: null
  };
}

function normalizeAssistant(raw) {
  const a = raw && typeof raw === 'object' ? raw : {};
  const p = a.provider && typeof a.provider === 'object' ? a.provider : {};
  const memory = Array.isArray(a.memory)
    ? a.memory
        .filter((m) => m && typeof m === 'object' && m.text)
        .slice(-80)
        .map((m) => ({
          id: String(m.id || Date.now() + Math.random()),
          text: String(m.text).slice(0, 500),
          createdAt: typeof m.createdAt === 'string' ? m.createdAt : new Date().toISOString(),
          _syncAt: typeof m._syncAt === 'string' ? m._syncAt : ''
        }))
    : [];
  const sessions = Array.isArray(a.sessions)
    ? a.sessions
        .filter((s) => s && typeof s === 'object' && s.id)
        .slice(0, 40)
        .map((s) => ({
          id: String(s.id),
          title: String(s.title || '新对话').slice(0, 40),
          messages: Array.isArray(s.messages)
            ? s.messages
                .filter((m) => m && typeof m === 'object' && (m.role === 'user' || m.role === 'assistant'))
                .slice(-160)
                .map((m) => ({
                  id: String(m.id || Date.now() + Math.random()),
                  role: m.role,
                  content: String(m.content || '').slice(0, 30000),
                  createdAt: typeof m.createdAt === 'string' ? m.createdAt : new Date().toISOString(),
                  tools: Array.isArray(m.tools)
                    ? m.tools.slice(0, 24).map((t) => ({
                        name: String(t?.name || ''),
                        summary: String(t?.summary || '').slice(0, 300),
                        ok: t?.ok !== false
                      }))
                    : []
                }))
            : [],
          createdAt: typeof s.createdAt === 'string' ? s.createdAt : new Date().toISOString(),
          updatedAt: typeof s.updatedAt === 'string' ? s.updatedAt : new Date().toISOString(),
          _syncAt: typeof s._syncAt === 'string' ? s._syncAt : ''
        }))
    : [];
  const activeSessionId = sessions.some((s) => s.id === a.activeSessionId) ? a.activeSessionId : sessions[0]?.id || null;
  const pet =
    a.pet && Number.isFinite(a.pet.x) && Number.isFinite(a.pet.y)
      ? { x: Number(a.pet.x), y: Number(a.pet.y) }
      : null;

  return {
    provider: {
      baseUrl: String(p.baseUrl || 'https://api.openai.com/v1').slice(0, 500),
      apiKey: String(p.apiKey || '').slice(0, 500),
      model: String(p.model || 'gpt-4o-mini').slice(0, 120),
      extraPrompt: String(p.extraPrompt || '').slice(0, 4000),
      apiStyle: p.apiStyle === 'gemini' ? 'gemini' : 'openai'
    },
    memory,
    sessions,
    activeSessionId,
    pet
  };
}

function defaultData() {
  return {
    version: 1,
    theme: 'blue',
    todos: [],
    memos: [],
    docs: [],
    docCategories: [],
    reviews: [],
    notified: {},
    assistant: defaultAssistant(),
    syncMeta: normalizeSyncMeta(null)
  };
}

function normalizeDoc(d) {
  return {
    id: String(d.id || Date.now() + Math.random()),
    title: String(d.title || '未命名文档').slice(0, 200),
    content: typeof d.content === 'string' ? d.content.slice(0, 2000000) : '',
    categoryId: d.categoryId ? String(d.categoryId) : null,
    createdAt: typeof d.createdAt === 'string' ? d.createdAt : new Date().toISOString(),
    updatedAt: typeof d.updatedAt === 'string' ? d.updatedAt : new Date().toISOString(),
    _syncAt: typeof d._syncAt === 'string' ? d._syncAt : ''
  };
}

function normalizeMemo(m) {
  return {
    id: String(m.id || Date.now() + Math.random()),
    date: normDate(m.date, localDateKey()),
    time: normTime(m.time),
    title: String(m.title || '未命名备忘录').slice(0, 200),
    note: typeof m.note === 'string' ? m.note.slice(0, 5000) : '',
    reminder: m.reminder === true,
    createdAt: typeof m.createdAt === 'string' ? m.createdAt : new Date().toISOString(),
    updatedAt: typeof m.updatedAt === 'string' ? m.updatedAt : new Date().toISOString(),
    _syncAt: typeof m._syncAt === 'string' ? m._syncAt : ''
  };
}

const REVIEW_PERIODS = ['day', 'week', 'month', 'year'];
const REVIEW_LABELS = { day: '日报', week: '周报', month: '月报', year: '年报' };

function normalizeReview(r) {
  const start = normDate(r.start, '') || normDate(r.createdAt, '') || localDateKey();
  const end = normDate(r.end, '') || start;
  return {
    id: String(r.id || Date.now() + Math.random()),
    period: REVIEW_PERIODS.includes(r.period) ? r.period : 'week',
    start,
    end: end < start ? start : end,
    title: String(r.title || '周期总结').slice(0, 120),
    content: typeof r.content === 'string' ? r.content.slice(0, 200000) : '',
    source: r.source === 'manual' ? 'manual' : 'ai',
    createdAt: typeof r.createdAt === 'string' ? r.createdAt : new Date().toISOString(),
    updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : new Date().toISOString(),
    _syncAt: typeof r._syncAt === 'string' ? r._syncAt : ''
  };
}

function normalize(raw) {
  if (!raw || typeof raw !== 'object') return defaultData();
  const todos = Array.isArray(raw.todos) ? raw.todos : [];
  const memos = Array.isArray(raw.memos) ? raw.memos : [];
  const docs = Array.isArray(raw.docs) ? raw.docs : [];
  const reviews = Array.isArray(raw.reviews) ? raw.reviews : [];
  const cats = Array.isArray(raw.docCategories) ? raw.docCategories : [];
  const docCategories = cats
    .filter((c) => c && typeof c === 'object' && c.name)
    .map((c) => ({
      id: String(c.id || Date.now() + Math.random()),
      name: String(c.name).slice(0, 30),
      _syncAt: typeof c._syncAt === 'string' ? c._syncAt : ''
    }));
  return {
    version: 1,
    theme: ['blue', 'khaki', 'mint'].includes(raw.theme) ? raw.theme : 'blue',
    todos: todos
      .filter((t) => t && typeof t === 'object' && typeof t.title === 'string')
      .map((t) => ({
        id: String(t.id || Date.now() + Math.random()),
        title: String(t.title).slice(0, 200),
        note: typeof t.note === 'string' ? t.note.slice(0, 1000) : '',
        date: typeof t.date === 'string' ? t.date : new Date().toISOString().slice(0, 10),
        time: typeof t.time === 'string' && /^\d{2}:\d{2}$/.test(t.time) ? t.time : '',
        deadline: normDeadline(t.deadline),
        periodStart: normDate(t.periodStart, ''),
        periodEnd: normDate(t.periodEnd, ''),
        color: TODO_COLORS.includes(t.color) ? t.color : '',
        reminder: t.reminder !== false,
        priority: ['low', 'medium', 'high'].includes(t.priority) ? t.priority : 'medium',
        done: !!t.done,
        doneAt: typeof t.doneAt === 'string' ? t.doneAt : null,
        createdAt: typeof t.createdAt === 'string' ? t.createdAt : new Date().toISOString(),
        _syncAt: typeof t._syncAt === 'string' ? t._syncAt : ''
      })),
    memos: memos.filter((m) => m && typeof m === 'object').map(normalizeMemo),
    docs: docs.filter((d) => d && typeof d === 'object').map(normalizeDoc),
    docCategories,
    reviews: reviews.filter((r) => r && typeof r === 'object').map(normalizeReview),
    notified: raw.notified && typeof raw.notified === 'object' ? raw.notified : {},
    assistant: normalizeAssistant(raw.assistant),
    syncMeta: normalizeSyncMeta(raw.syncMeta)
  };
}

function loadData() {
  try {
    if (fs.existsSync(dataFile())) {
      return normalize(JSON.parse(fs.readFileSync(dataFile(), 'utf8')));
    }
  } catch (err) {
    console.error('读取数据失败，使用空数据:', err);
  }
  return defaultData();
}

function deepClone(value) {
  return JSON.parse(JSON.stringify(value));
}

function saveData(next, options = {}) {
  const normalized = normalize(next);
  let payload = normalized;
  let changed = false;
  if (options.stamp !== false) {
    const result = stampSyncMeta(lastSaved, normalized);
    payload = result.data;
    changed = result.changed;
  }
  data = payload;
  const file = dataFile();
  const tmp = file + '.tmp';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
  lastSaved = deepClone(data);
  if (changed && options.stamp !== false) scheduleAutoSync();
}

const MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp'
};

// 导出时把 appimg:// 图片内联为 base64，保证 html / Word 文件可直接打开
function inlineImages(html) {
  return String(html).replace(/appimg:\/\/([A-Za-z0-9._-]+)/g, (match, name) => {
    try {
      const file = path.join(imagesDir(), name);
      if (!fs.existsSync(file)) return match;
      const mime = MIME[path.extname(name).toLowerCase()] || 'image/png';
      return `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`;
    } catch {
      return match;
    }
  });
}

function escapeNode(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const EXPORT_CSS = `
  body { font-family: "Microsoft YaHei", "PingFang SC", sans-serif; font-size: 14px; color: #1f2430; line-height: 1.75; max-width: 820px; margin: 40px auto; padding: 0 24px; }
  h1, h2, h3, h4, h5, h6 { line-height: 1.35; margin: 1.2em 0 0.6em; }
  h1 { font-size: 26px; } h2 { font-size: 21px; } h3 { font-size: 17px; }
  p { margin: 0.6em 0; }
  code { background: #f2f4fa; border-radius: 4px; padding: 1px 5px; font-family: Consolas, monospace; font-size: 13px; }
  pre { background: #f6f8fd; border-radius: 8px; padding: 12px 14px; overflow-x: auto; }
  pre code { background: none; padding: 0; }
  blockquote { margin: 0.8em 0; padding: 6px 14px; border-left: 3px solid #c9d4f2; color: #5c6579; background: #f8faff; }
  table { border-collapse: collapse; width: 100%; margin: 0.9em 0; }
  th, td { border: 1px solid #d9dfec; padding: 7px 11px; text-align: left; }
  th { background: #f4f7ff; }
  img { max-width: 100%; border-radius: 6px; margin: 6px 0; }
  hr { border: 0; border-top: 1px solid #e2e7f2; margin: 1.4em 0; }
  a { color: #4f6ef7; }
`;

function buildHtml(title, bodyHtml) {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeNode(title)}</title>
<style>${EXPORT_CSS}</style></head>
<body>${inlineImages(bodyHtml)}</body></html>`;
}

function buildWordHtml(title, bodyHtml) {
  return `\ufeff<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40">
<head><meta charset="utf-8"><title>${escapeNode(title)}</title>
<!--[if gte mso 9]><xml><w:WordDocument><w:View>Print</w:View><w:Zoom>100</w:Zoom></w:WordDocument></xml><![endif]-->
<style>@page { size: A4; margin: 2cm; } ${EXPORT_CSS.replace('max-width: 820px; margin: 40px auto; padding: 0 24px;', '')}</style>
</head><body>${inlineImages(bodyHtml)}</body></html>`;
}

function safeFileName(name) {
  const cleaned = String(name || '文档').replace(/[\\/:*?"<>|\r\n]/g, '_').trim().slice(0, 80);
  return cleaned || '文档';
}

async function exportExcelFile({ dialogTitle, baseName, sheetName, rows, header, colWidths, emptyMessage }) {
  if (!rows.length) return { ok: false, error: emptyMessage || '没有可导出的数据' };
  const keys = Array.isArray(header) && header.length ? header : Object.keys(rows[0]);
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: dialogTitle,
    defaultPath: path.join(app.getPath('documents'), `${safeFileName(baseName)}.xlsx`),
    filters: [{ name: 'Excel 工作簿', extensions: ['xlsx'] }]
  });
  if (canceled || !filePath) return { ok: false, canceled: true };

  const ws = XLSX.utils.json_to_sheet(rows, { header: keys });
  ws['!cols'] = keys.map((_, i) => ({ wch: (Array.isArray(colWidths) && colWidths[i]) || 16 }));
  if (ws['!ref']) ws['!autofilter'] = { ref: ws['!ref'] };
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, String(sheetName || '工作表').slice(0, 31));
  XLSX.writeFile(wb, filePath, { bookType: 'xlsx', compression: true });
  return { ok: true, filePath };
}

// 通过隐藏窗口把导出用 HTML 渲染成 PDF
async function exportPdfTo(target, html) {
  const tmp = path.join(app.getPath('temp'), `workbench-export-${Date.now()}.html`);
  fs.writeFileSync(tmp, html, 'utf8');
  const pdfWin = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
  });
  try {
    await pdfWin.loadFile(tmp);
    await new Promise((resolve) => setTimeout(resolve, 350));
    const pdf = await pdfWin.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A4',
      margins: { top: 0.6, bottom: 0.6, left: 0.5, right: 0.5 }
    });
    fs.writeFileSync(target, pdf);
  } finally {
    if (!pdfWin.isDestroyed()) pdfWin.destroy();
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* 临时文件清理失败可忽略 */
    }
  }
}

function dueTimestamp(todo) {  if (!todo.date || !todo.time) return 0;
  const [y, m, d] = todo.date.split('-').map(Number);
  const [hh, mm] = todo.time.split(':').map(Number);
  if (!y || !m || !d) return 0;
  return new Date(y, m - 1, d, hh || 0, mm || 0, 0, 0).getTime();
}

function checkReminders() {
  if (!data) return;
  const now = Date.now();
  const fired = [];
  data.notified = data.notified || {};

  const collect = (item, kind) => {
    if (!item || !item.reminder || !item.time) return;
    if (kind === 'todo' && item.done) return;
    const due = dueTimestamp(item);
    if (!due) return;
    const key = `${item.date}T${item.time}`;
    if (due > now || now - due > 12 * 60 * 60 * 1000) return;
    if (data.notified[item.id] === key) return;

    data.notified[item.id] = key;
    fired.push({ ...item, kind });

    if (!Notification.isSupported()) return;
    const n = new Notification({
      title: kind === 'memo' ? '备忘录提醒' : '待办提醒',
      body: `${item.time} · ${item.title}${item.note ? '\n' + item.note : ''}`,
      silent: false
    });
    n.on('click', () => showMainWindow());
    n.show();
  };

  for (const todo of data.todos) collect(todo, 'todo');
  for (const memo of data.memos || []) collect(memo, 'memo');

  if (fired.length) {
    // 系统通知的声音可能被系统设置或专注模式关闭，这里再补一次系统提示音
    try {
      shell.beep();
    } catch {
      /* 提示音失败不影响提醒 */
    }
    try {
      saveData(data);
    } catch (err) {
      console.error('保存提醒状态失败:', err);
    }
    if (win && !win.isDestroyed()) {
      win.webContents.send('reminders:fired', fired);
    }
  }
}

/* ======================================================================
 * AI 助理：OpenAI 兼容流式对话 + 工具调用（待办 / 文档 / 分类 / 记忆）
 * ==================================================================== */

const pad2 = (n) => String(n).padStart(2, '0');
const uidMain = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const localDateKey = (d = new Date()) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const assistantControllers = new Map();
const ASSISTANT_MAX_ROUNDS = 6;

function categoryNameOf(id) {
  if (!id) return '未分类';
  const c = data.docCategories.find((x) => x.id === id);
  return c ? c.name : '未分类';
}

function normDate(input, fallback) {
  const s = String(input == null ? '' : input).trim();
  if (!s) return fallback === undefined ? localDateKey() : fallback;
  const now = new Date();
  const shift = (n) => localDateKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + n));
  if (/^(今天|today|今日)$/i.test(s)) return shift(0);
  if (/^(明天|tomorrow|明日)$/i.test(s)) return shift(1);
  if (/^(后天)$/.test(s)) return shift(2);
  if (/^(昨天|yesterday)$/i.test(s)) return shift(-1);
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (m) return `${m[1]}-${pad2(m[2])}-${pad2(m[3])}`;
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})$/);
  if (m) return `${now.getFullYear()}-${pad2(m[1])}-${pad2(m[2])}`;
  const d = new Date(s);
  if (!Number.isNaN(d.getTime())) return localDateKey(d);
  return fallback === undefined ? localDateKey() : fallback;
}

function normTime(input) {
  const s = String(input == null ? '' : input).trim();
  if (!s) return '';
  let m = s.match(/^(\d{1,2})[:：](\d{1,2})$/);
  if (!m) m = s.match(/^(\d{1,2})\s*点\s*(\d{1,2})?\s*分?$/);
  if (!m) m = s.match(/^(\d{1,2})$/);
  if (!m) return '';
  const h = Number(m[1]);
  const mm = Number(m[2] || 0);
  if (h < 0 || h > 23 || mm < 0 || mm > 59) return '';
  return `${pad2(h)}:${pad2(mm)}`;
}

function normDeadline(input) {
  const s = String(input == null ? '' : input).trim();
  if (!s) return '';
  const m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s](\d{1,2})[:：](\d{1,2}))?$/);
  if (!m) return '';
  const h = m[4] === undefined ? 23 : Number(m[4]);
  const mm = m[5] === undefined ? 59 : Number(m[5]);
  if (h > 23 || mm > 59) return '';
  return `${m[1]}-${pad2(m[2])}-${pad2(m[3])}T${pad2(h)}:${pad2(mm)}`;
}

const normPriority = (v) => {
  const s = String(v == null ? '' : v).trim().toLowerCase();
  if (['low', 'l', '低', '低优先'].includes(s)) return 'low';
  if (['high', 'h', '高', '高优先'].includes(s)) return 'high';
  return 'medium';
};

function findTodo(query) {
  const q = String(query == null ? '' : query).trim();
  if (!q) return null;
  return (
    data.todos.find((t) => t.id === q) ||
    data.todos.find((t) => t.title === q) ||
    data.todos.find((t) => t.title.includes(q)) ||
    null
  );
}

function findDoc(query) {
  const q = String(query == null ? '' : query).trim();
  if (!q) return null;
  const sorted = data.docs.slice().sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  return sorted.find((d) => d.id === q) || sorted.find((d) => d.title === q) || sorted.find((d) => (d.title || '').includes(q)) || null;
}

function findCategory(query) {
  const q = String(query == null ? '' : query).trim();
  if (!q) return null;
  return (
    data.docCategories.find((c) => c.id === q) ||
    data.docCategories.find((c) => c.name === q) ||
    data.docCategories.find((c) => c.name.includes(q)) ||
    null
  );
}

function compactTodo(t) {
  return {
    id: t.id,
    title: t.title,
    date: t.date,
    time: t.time || '',
    deadline: t.deadline || '',
    periodStart: t.periodStart || '',
    periodEnd: t.periodEnd || '',
    color: t.color || '',
    priority: t.priority,
    done: !!t.done,
    doneAt: t.doneAt || '',
    note: (t.note || '').slice(0, 200)
  };
}

function compactReview(r) {
  return {
    id: r.id,
    period: r.period,
    start: r.start,
    end: r.end,
    title: r.title,
    content: (r.content || '').slice(0, 4000)
  };
}

const TOOL_DEFS = [
  {
    type: 'function',
    function: {
      name: 'list_todos',
      description: '查询待办事项，可按状态、日期、关键词筛选。需要了解用户安排时优先调用。',
      parameters: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['all', 'pending', 'done'], description: '状态，默认 all' },
          date: { type: 'string', description: '日期，支持 YYYY-MM-DD、今天、明天、后天' },
          query: { type: 'string', description: '标题或备注关键词' },
          limit: { type: 'number', description: '最多返回条数，默认 20，最大 50' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'create_todo',
      description: '创建一条待办事项，可设置日期、提醒时间、优先级和备注。',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: '待办标题' },
          date: { type: 'string', description: '日期 YYYY-MM-DD，默认今天' },
          time: { type: 'string', description: '提醒时间 HH:MM（24 小时制），可选' },
          deadline: { type: 'string', description: '截止时间 YYYY-MM-DDTHH:MM；只给日期时默认当天 23:59，可选' },
          periodStart: { type: 'string', description: '预计工作周期开始日期 YYYY-MM-DD，可选' },
          periodEnd: { type: 'string', description: '预计工作周期结束日期 YYYY-MM-DD，可选' },
          color: { type: 'string', enum: TODO_COLORS, description: '日历工作周期长条颜色，可选' },
          note: { type: 'string', description: '备注，可选' },
          priority: { type: 'string', enum: ['low', 'medium', 'high'] },
          reminder: { type: 'boolean', description: '是否到点提醒，提供 time 时默认开启' }
        },
        required: ['title']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'update_todo',
      description: '修改待办的标题、日期、时间、备注、优先级或提醒开关。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '待办 id 或标题' },
          title: { type: 'string' },
          date: { type: 'string' },
          time: { type: 'string' },
          deadline: { type: 'string', description: '截止时间 YYYY-MM-DDTHH:MM，传空字符串可清除' },
          periodStart: { type: 'string', description: '工作周期开始日期 YYYY-MM-DD，传空字符串可清除' },
          periodEnd: { type: 'string', description: '工作周期结束日期 YYYY-MM-DD，传空字符串可清除' },
          color: { type: 'string', enum: TODO_COLORS },
          note: { type: 'string' },
          priority: { type: 'string', enum: ['low', 'medium', 'high'] },
          reminder: { type: 'boolean' }
        },
        required: ['query']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'complete_todo',
      description: '把一条待办标记为已完成。',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string', description: '待办 id 或标题' } },
        required: ['query']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'delete_todo',
      description: '删除一条待办事项，仅在用户明确要求时使用。',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string', description: '待办 id 或标题' } },
        required: ['query']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'list_documents',
      description: '列出文档，可按分类或关键词筛选，返回标题和摘要。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '标题或正文关键词' },
          category: { type: 'string', description: '分类名称或 id' },
          limit: { type: 'number', description: '最多返回条数，默认 20，最大 50' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'read_document',
      description: '读取指定文档的完整内容（过长时截断）。',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string', description: '文档 id 或标题' } },
        required: ['query']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'create_document',
      description: '新建一篇 Markdown 文档，可指定分类；分类不存在时会自动创建。',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: '文档标题' },
          content: { type: 'string', description: 'Markdown 正文' },
          category: { type: 'string', description: '分类名称，可选' }
        },
        required: ['title']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'update_document',
      description: '用新内容整体替换指定文档的正文。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '文档 id 或标题' },
          content: { type: 'string', description: '新的 Markdown 正文' }
        },
        required: ['query', 'content']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'append_to_document',
      description: '把内容追加到指定文档末尾；用户要求“导入/存入文档”时使用。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '文档 id 或标题' },
          content: { type: 'string', description: '要追加的 Markdown 内容' },
          separator: { type: 'string', description: '追加前的分隔符，默认换行+分割线' }
        },
        required: ['query', 'content']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'delete_document',
      description: '删除指定文档，仅在用户明确要求时使用。',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string', description: '文档 id 或标题' } },
        required: ['query']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'list_categories',
      description: '列出文档分类及其文档数量。',
      parameters: { type: 'object', properties: {} }
    }
  },
  {
    type: 'function',
    function: {
      name: 'create_category',
      description: '新建一个文档分类。',
      parameters: {
        type: 'object',
        properties: { name: { type: 'string', description: '分类名称' } },
        required: ['name']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'create_todos_batch',
      description: '批量创建待办，用于把表格、清单、日程等一次性导入日历。一次调用可创建多条。',
      parameters: {
        type: 'object',
        properties: {
          items: {
            type: 'array',
            description: '待办条目列表，尽量一次提交全部',
            items: {
              type: 'object',
              properties: {
                title: { type: 'string', description: '待办标题' },
                date: { type: 'string', description: '日期 YYYY-MM-DD，缺年份时按当前年份推断' },
                time: { type: 'string', description: '时间 HH:MM，可选' },
                priority: { type: 'string', enum: ['high', 'medium', 'low'], description: '优先级' },
                note: { type: 'string', description: '备注，可选' },
                deadline: { type: 'string', description: '截止日期 YYYY-MM-DD，可选' },
                color: { type: 'string', description: '颜色，可选' }
              },
              required: ['title']
            }
          }
        },
        required: ['items']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'create_documents_batch',
      description: '批量新建文档，用于把导入的 Word/PDF/文本等一次性整理成多篇文档。',
      parameters: {
        type: 'object',
        properties: {
          items: {
            type: 'array',
            description: '文档列表',
            items: {
              type: 'object',
              properties: {
                title: { type: 'string', description: '文档标题' },
                content: { type: 'string', description: 'Markdown 正文' },
                category: { type: 'string', description: '分类名称，不存在会自动创建' }
              },
              required: ['title']
            }
          }
        },
        required: ['items']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'list_reviews',
      description: '读取「工作总结」里的周期总结（日报/周报/月报/年报），可按周期类型与日期范围筛选。',
      parameters: {
        type: 'object',
        properties: {
          period: { type: 'string', enum: ['day', 'week', 'month', 'year'], description: '周期类型，可选' },
          start: { type: 'string', description: '范围开始 YYYY-MM-DD，可选' },
          end: { type: 'string', description: '范围结束 YYYY-MM-DD，可选' },
          limit: { type: 'number', description: '最多返回条数，默认 10' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'create_review',
      description: '把周期总结（周报/月报/年报等）写入「工作总结」的报告库，用户可在该页面按周期查看。',
      parameters: {
        type: 'object',
        properties: {
          period: { type: 'string', enum: ['day', 'week', 'month', 'year'], description: '周期类型' },
          start: { type: 'string', description: '周期开始日期 YYYY-MM-DD' },
          end: { type: 'string', description: '周期结束日期 YYYY-MM-DD' },
          title: { type: 'string', description: '总结标题，简洁明确' },
          content: { type: 'string', description: 'Markdown 正文' }
        },
        required: ['period', 'start', 'end', 'title', 'content']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'remember_fact',
      description: '把用户的长期偏好、背景或重要信息写入长期记忆，跨对话保留。',
      parameters: {
        type: 'object',
        properties: { text: { type: 'string', description: '要记住的内容，一句话' } },
        required: ['text']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'forget_fact',
      description: '删除一条长期记忆。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '记忆 id' },
          text: { type: 'string', description: '记忆内容关键词' }
        }
      }
    }
  }
];

function toolOk(name, summary, payload, touched) {
  return { event: { name, summary, ok: true, ...(touched || {}) }, payload: { ok: true, ...payload } };
}

function toolFail(name, message) {
  return { event: { name, summary: `${name} 失败：${message}`, ok: false }, payload: { ok: false, error: message } };
}

function runTool(name, rawArgs) {
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
  const str = (v, max = 200) => String(v == null ? '' : v).slice(0, max).trim();
  try {
    switch (name) {
      case 'list_todos': {
        const status = ['all', 'pending', 'done'].includes(args.status) ? args.status : 'all';
        const q = str(args.query, 120).toLowerCase();
        let list = data.todos.slice();
        if (status === 'pending') list = list.filter((t) => !t.done);
        if (status === 'done') list = list.filter((t) => t.done);
        if (args.date) {
          const date = normDate(args.date, '');
          if (date) list = list.filter((t) => t.date === date);
        }
        if (q) list = list.filter((t) => t.title.toLowerCase().includes(q) || (t.note || '').toLowerCase().includes(q));
        list.sort((a, b) => {
          if (a.done !== b.done) return a.done ? 1 : -1;
          if (a.date !== b.date) return a.date < b.date ? -1 : 1;
          return (a.time || '99:99').localeCompare(b.time || '99:99');
        });
        const limit = Math.min(50, Math.max(1, Number(args.limit) || 20));
        return toolOk(name, `读取到 ${Math.min(list.length, limit)} 条待办`, { total: list.length, todos: list.slice(0, limit).map(compactTodo) });
      }
      case 'create_todo': {
        const title = str(args.title, 200);
        if (!title) return toolFail(name, '缺少待办标题');
        const date = normDate(args.date);
        const time = normTime(args.time);
        const priority = normPriority(args.priority);
        const note = str(args.note, 1000);
        const reminder = args.reminder === undefined ? !!time : !!args.reminder;
        const deadline = normDeadline(args.deadline);
        let periodStart = normDate(args.periodStart, '');
        let periodEnd = normDate(args.periodEnd, '');
        if (periodStart && !periodEnd) periodEnd = periodStart;
        if (!periodStart && periodEnd) periodStart = periodEnd;
        if (periodStart && periodEnd && periodEnd < periodStart) {
          const tmp = periodStart;
          periodStart = periodEnd;
          periodEnd = tmp;
        }
        const color = TODO_COLORS.includes(args.color) ? args.color : '';
        const todo = {
          id: uidMain(),
          title,
          note,
          date,
          time,
          deadline,
          periodStart,
          periodEnd,
          color,
          reminder: reminder && !!time,
          priority,
          done: false,
          doneAt: null,
          createdAt: new Date().toISOString()
        };
        data.todos.push(todo);
        saveData(data);
        return toolOk(
          name,
          `已创建待办「${title}」${date}${time ? ' ' + time : ''}`,
          { todo: compactTodo(todo) },
          { todoId: todo.id }
        );
      }
      case 'create_todos_batch': {
        const items = Array.isArray(args.items) ? args.items.slice(0, 300) : [];
        if (!items.length) return toolFail(name, '没有可创建的条目');
        const created = [];
        for (const raw of items) {
          if (!raw || typeof raw !== 'object') continue;
          const title = str(raw.title, 200);
          if (!title) continue;
          const time = normTime(raw.time);
          const todo = {
            id: uidMain(),
            title,
            note: str(raw.note, 1000),
            date: normDate(raw.date),
            time,
            deadline: normDeadline(raw.deadline),
            periodStart: '',
            periodEnd: '',
            color: TODO_COLORS.includes(raw.color) ? raw.color : '',
            reminder: !!time,
            priority: normPriority(raw.priority),
            done: false,
            doneAt: null,
            createdAt: new Date().toISOString()
          };
          data.todos.push(todo);
          created.push(compactTodo(todo));
        }
        if (!created.length) return toolFail(name, '所有条目都缺少标题');
        saveData(data);
        return toolOk(name, `已批量创建 ${created.length} 条待办`, {
          count: created.length,
          todos: created.slice(0, 50)
        });
      }
      case 'create_documents_batch': {
        const items = Array.isArray(args.items) ? args.items.slice(0, 50) : [];
        if (!items.length) return toolFail(name, '没有可创建的文档');
        const created = [];
        for (const raw of items) {
          if (!raw || typeof raw !== 'object') continue;
          const title = str(raw.title, 200) || '未命名文档';
          const content = typeof raw.content === 'string' ? raw.content.slice(0, 200000) : '';
          let categoryId = null;
          if (raw.category) {
            let cat = findCategory(raw.category);
            if (!cat) {
              cat = { id: uidMain(), name: str(raw.category, 30) };
              data.docCategories.push(cat);
            }
            categoryId = cat.id;
          }
          const now = new Date().toISOString();
          data.docs.push({ id: uidMain(), title, content, categoryId, createdAt: now, updatedAt: now });
          created.push({ title, category: categoryNameOf(categoryId) });
        }
        if (!created.length) return toolFail(name, '没有有效的文档内容');
        saveData(data);
        return toolOk(name, `已批量创建 ${created.length} 篇文档`, { count: created.length, docs: created });
      }
      case 'update_todo': {
        const todo = findTodo(args.query);
        if (!todo) return toolFail(name, '没有找到对应待办');
        if (args.title !== undefined) todo.title = str(args.title, 200) || todo.title;
        if (args.date !== undefined) todo.date = normDate(args.date, todo.date);
        if (args.time !== undefined) todo.time = normTime(args.time);
        if (args.note !== undefined) todo.note = str(args.note, 1000);
        if (args.deadline !== undefined) todo.deadline = normDeadline(args.deadline);
        if (args.periodStart !== undefined) todo.periodStart = normDate(args.periodStart, '');
        if (args.periodEnd !== undefined) todo.periodEnd = normDate(args.periodEnd, '');
        if (todo.periodStart && !todo.periodEnd) todo.periodEnd = todo.periodStart;
        if (!todo.periodStart && todo.periodEnd) todo.periodStart = todo.periodEnd;
        if (todo.periodStart && todo.periodEnd && todo.periodEnd < todo.periodStart) {
          const tmp = todo.periodStart;
          todo.periodStart = todo.periodEnd;
          todo.periodEnd = tmp;
        }
        if (args.color !== undefined) todo.color = TODO_COLORS.includes(args.color) ? args.color : '';
        if (args.priority !== undefined) todo.priority = normPriority(args.priority);
        if (args.reminder !== undefined) todo.reminder = !!args.reminder && !!todo.time;
        if (args.time !== undefined && !todo.time && args.reminder === undefined) todo.reminder = false;
        if (args.time !== undefined || args.date !== undefined) delete data.notified[todo.id];
        saveData(data);
        return toolOk(name, `已更新待办「${todo.title}」`, { todo: compactTodo(todo) }, { todoId: todo.id });
      }
      case 'complete_todo': {
        const todo = findTodo(args.query);
        if (!todo) return toolFail(name, '没有找到对应待办');
        todo.done = true;
        todo.doneAt = new Date().toISOString();
        delete data.notified[todo.id];
        saveData(data);
        return toolOk(name, `已完成待办「${todo.title}」`, { todo: compactTodo(todo) }, { todoId: todo.id });
      }
      case 'delete_todo': {
        const todo = findTodo(args.query);
        if (!todo) return toolFail(name, '没有找到对应待办');
        data.todos = data.todos.filter((t) => t.id !== todo.id);
        delete data.notified[todo.id];
        saveData(data);
        return toolOk(name, `已删除待办「${todo.title}」`, { id: todo.id }, { todoId: todo.id });
      }
      case 'list_documents': {
        const q = str(args.query, 120).toLowerCase();
        let list = data.docs.slice();
        if (args.category) {
          const cat = findCategory(args.category);
          list = cat ? list.filter((d) => d.categoryId === cat.id) : [];
        }
        if (q) list = list.filter((d) => (d.title || '').toLowerCase().includes(q) || (d.content || '').toLowerCase().includes(q));
        list.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
        const limit = Math.min(50, Math.max(1, Number(args.limit) || 20));
        const items = list.slice(0, limit).map((d) => ({
          id: d.id,
          title: d.title,
          category: categoryNameOf(d.categoryId),
          words: (d.content || '').replace(/\s/g, '').length,
          updatedAt: d.updatedAt,
          snippet: (d.content || '').replace(/[#>*`|\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120)
        }));
        return toolOk(name, `找到 ${list.length} 篇文档`, { total: list.length, documents: items });
      }
      case 'read_document': {
        const doc = findDoc(args.query);
        if (!doc) return toolFail(name, '没有找到对应文档');
        const content = doc.content || '';
        return toolOk(name, `已读取文档「${doc.title}」`, {
          id: doc.id,
          title: doc.title,
          category: categoryNameOf(doc.categoryId),
          updatedAt: doc.updatedAt,
          content: content.slice(0, 8000),
          truncated: content.length > 8000
        });
      }
      case 'create_document': {
        const title = str(args.title, 200) || '未命名文档';
        const content = typeof args.content === 'string' ? args.content.slice(0, 200000) : '';
        let categoryId = null;
        if (args.category) {
          let cat = findCategory(args.category);
          if (!cat) {
            cat = { id: uidMain(), name: str(args.category, 30) };
            data.docCategories.push(cat);
          }
          categoryId = cat.id;
        }
        const now = new Date().toISOString();
        const doc = { id: uidMain(), title, content, categoryId, createdAt: now, updatedAt: now };
        data.docs.push(doc);
        saveData(data);
        return toolOk(name, `已创建文档「${title}」`, { id: doc.id, title: doc.title }, { docId: doc.id });
      }
      case 'update_document': {
        const doc = findDoc(args.query);
        if (!doc) return toolFail(name, '没有找到对应文档');
        doc.content = typeof args.content === 'string' ? args.content.slice(0, 200000) : '';
        doc.updatedAt = new Date().toISOString();
        saveData(data);
        return toolOk(name, `已更新文档「${doc.title}」`, { id: doc.id, title: doc.title }, { docId: doc.id });
      }
      case 'append_to_document': {
        const doc = findDoc(args.query);
        if (!doc) return toolFail(name, '没有找到对应文档');
        const content = typeof args.content === 'string' ? args.content : '';
        if (!content.trim()) return toolFail(name, '追加内容为空');
        const sep =
          typeof args.separator === 'string'
            ? args.separator
            : doc.content && doc.content.trim()
              ? '\n\n---\n\n'
              : '';
        doc.content = `${doc.content || ''}${sep}${content}`.slice(0, 2000000);
        doc.updatedAt = new Date().toISOString();
        saveData(data);
        return toolOk(name, `已写入文档「${doc.title}」`, { id: doc.id, title: doc.title }, { docId: doc.id });
      }
      case 'delete_document': {
        const doc = findDoc(args.query);
        if (!doc) return toolFail(name, '没有找到对应文档');
        data.docs = data.docs.filter((d) => d.id !== doc.id);
        saveData(data);
        return toolOk(name, `已删除文档「${doc.title}」`, { id: doc.id }, { docId: doc.id });
      }
      case 'list_categories': {
        const items = data.docCategories.map((c) => ({
          id: c.id,
          name: c.name,
          count: data.docs.filter((d) => d.categoryId === c.id).length
        }));
        return toolOk(name, `共 ${items.length} 个分类`, { categories: items });
      }
      case 'create_category': {
        const name = str(args.name, 30);
        if (!name) return toolFail(name, '缺少分类名称');
        const existing = data.docCategories.find((c) => c.name === name);
        if (existing) return toolOk(name, `分类「${name}」已存在`, { id: existing.id, name: existing.name });
        const cat = { id: uidMain(), name };
        data.docCategories.push(cat);
        saveData(data);
        return toolOk(name, `已创建分类「${name}」`, { id: cat.id, name: cat.name });
      }
      case 'list_reviews': {
        const period = REVIEW_PERIODS.includes(args.period) ? args.period : '';
        const from = normDate(args.start, '');
        const to = normDate(args.end, '');
        let list = data.reviews.slice();
        if (period) list = list.filter((r) => r.period === period);
        if (from) list = list.filter((r) => (r.end || r.start) >= from);
        if (to) list = list.filter((r) => (r.start || r.end) <= to);
        list.sort(
          (a, b) =>
            String(b.end || '').localeCompare(String(a.end || '')) ||
            String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
        );
        const limit = Math.min(20, Math.max(1, Number(args.limit) || 10));
        return toolOk(name, `读取到 ${Math.min(list.length, limit)} 篇周期总结`, {
          total: list.length,
          reviews: list.slice(0, limit).map(compactReview)
        });
      }
      case 'create_review': {
        const period = REVIEW_PERIODS.includes(args.period) ? args.period : '';
        if (!period) return toolFail(name, '缺少周期类型');
        const start = normDate(args.start, '');
        if (!start) return toolFail(name, '缺少周期开始日期');
        const endRaw = normDate(args.end, '') || start;
        const end = endRaw < start ? start : endRaw;
        const title = str(args.title, 120) || '周期总结';
        const content = typeof args.content === 'string' ? args.content.slice(0, 200000) : '';
        if (!content.trim()) return toolFail(name, '总结内容为空');
        const now = new Date().toISOString();
        const review = {
          id: uidMain(),
          period,
          start,
          end,
          title,
          content,
          source: 'ai',
          createdAt: now,
          updatedAt: now
        };
        data.reviews.push(review);
        saveData(data);
        return toolOk(name, `已写入${REVIEW_LABELS[period]}「${title}」`, { review: compactReview(review) });
      }
      case 'remember_fact': {
        const text = str(args.text, 400);
        if (!text) return toolFail(name, '记忆内容为空');
        const existing = data.assistant.memory.find((m) => m.text === text);
        if (existing) return toolOk(name, `已经记住了：${text}`, { id: existing.id, text: existing.text });
        const item = { id: uidMain(), text, createdAt: new Date().toISOString() };
        data.assistant.memory.push(item);
        if (data.assistant.memory.length > 80) data.assistant.memory = data.assistant.memory.slice(-80);
        saveData(data);
        return toolOk(name, `已记住：${text}`, { id: item.id, text: item.text });
      }
      case 'forget_fact': {
        const id = str(args.id, 80);
        const text = str(args.text, 400);
        const target = data.assistant.memory.find((m) => (id && m.id === id) || (text && m.text.includes(text)));
        if (!target) return toolFail(name, '没有找到对应记忆');
        data.assistant.memory = data.assistant.memory.filter((m) => m.id !== target.id);
        saveData(data);
        return toolOk(name, `已忘记：${target.text}`, { id: target.id });
      }
      default:
        return toolFail(name, '未知工具');
    }
  } catch (err) {
    console.error(`工具 ${name} 执行失败:`, err);
    return toolFail(name, String(err?.message || err));
  }
}

function buildSystemPrompt() {
  const now = new Date();
  const weekday = ['日', '一', '二', '三', '四', '五', '六'][now.getDay()];
  const today = localDateKey(now);
  const pending = data.todos.filter((t) => !t.done);
  const todayPending = data.todos
    .filter((t) => !t.done && t.date === today)
    .sort((a, b) => (a.time || '99:99').localeCompare(b.time || '99:99'))
    .slice(0, 15)
    .map((t) => `- ${t.time ? t.time + ' ' : ''}${t.title}`)
    .join('\n');
  const recentDocs = data.docs
    .slice()
    .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))
    .slice(0, 12)
    .map((d) => `- ${d.title}（${categoryNameOf(d.categoryId)}，id: ${d.id}）`)
    .join('\n');
  const memory = data.assistant.memory.map((m) => `- ${m.text}`).join('\n');
  const recentDone = data.todos
    .filter((t) => t.done && t.doneAt && !Number.isNaN(new Date(t.doneAt).getTime()))
    .sort((a, b) => String(b.doneAt).localeCompare(String(a.doneAt)))
    .slice(0, 20)
    .map((t) => `- ${localDateKey(new Date(t.doneAt))} ${t.title}`)
    .join('\n');
  const extra = String(data.assistant.provider.extraPrompt || '').trim();

  return [
    '你是「个人工作台」内置的 AI 助理，名字叫“小桌”。你帮助用户管理待办、整理文档、讨论写作思路，并生成或改写内容。',
    '你可以调用工具直接读取和修改用户的待办、文档、分类与长期记忆，拥有完整处理权限。',
    '',
    '工作规则：',
    '1. 用简体中文回答，简洁有条理，可以使用 Markdown（标题、列表、表格、代码块）。',
    '2. 用户要求创建/完成/修改/删除待办，或新建/修改/追加/删除文档时，必须调用对应工具真正执行，不要只说“已完成”。',
    '3. 创建待办时，日期用 YYYY-MM-DD，时间用 24 小时制 HH:MM；用户说“明天下午三点”要换算成具体日期和时间。',
    '4. 文档内容不明确时，先 list_documents 搜索，再 read_document 读取；写入文档时保留 Markdown 结构。',
    '5. 用户说“记住……”或透露长期偏好、背景信息时，调用 remember_fact。',
    '6. 工具执行后，用一两句话说明结果；需要展开分析时再展开。不要编造不存在的数据。',
    '7. 用户要求把对话内容存入/导入某篇文档时，调用 append_to_document；要求新建文档时调用 create_document。',
    '8. 用户消息里出现「【附件：文件名】」区块时，那是用户导入的文件正文，请直接阅读并按要求处理，不要复述文件原文。',
    '9. 附件要导入日历或待办时，用 create_todos_batch 一次性批量创建：识别标题、日期、时间、备注；缺少年份按当前年份补齐，缺少时间则不填时间；条目很多时只提炼结构化结果。',
    '10. 附件要导入文档时，用 create_documents_batch 或 create_document，按用户要求的分类归档（分类不存在可自动创建），保留原文要点与 Markdown 结构。',
    '11. 只有用户要求总结、分析、答疑时，才不要写入数据；用户说“导入/填入/归档/同步到日历”时一定要调用工具真正写入。',
    '12. 用户要生成周报、月报、年报或周期总结时，基于已完成事项撰写，并调用 create_review 写入「工作总结」的报告库：period 取 day/week/month/year，start 与 end 用该周期的首尾日期，正文用 Markdown 分段落。用户明确要求“存进文档”时，再额外调用 create_document。',
    '',
    `当前时间：${today}（周${weekday}）${pad2(now.getHours())}:${pad2(now.getMinutes())}`,
    `待办概况：共 ${data.todos.length} 条，未完成 ${pending.length} 条。今天待办：\n${todayPending || '-（今天暂无待办）'}`,
    `最近完成（最多 20 条）：\n${recentDone || '-（暂无）'}`,
    `工作总结（含周期报告）：共 ${data.reviews.length} 篇。`,
    `最近文档（最多 12 篇）：\n${recentDocs || '-（暂无文档）'}`,
    `长期记忆：\n${memory || '-（暂无）'}`,
    extra ? `\n用户的额外要求：\n${extra}` : ''
  ]
    .filter(Boolean)
    .join('\n');
}

function sanitizeChatMessages(list) {
  const arr = Array.isArray(list) ? list : [];
  const out = [];
  let total = 0;
  for (let i = arr.length - 1; i >= 0; i--) {
    const m = arr[i];
    if (!m || (m.role !== 'user' && m.role !== 'assistant') || typeof m.content !== 'string') continue;
    // 最新一条可能带附件正文，放宽上限；历史消息保持精简以控制上下文
    const isNewest = out.length === 0;
    const limit = isNewest ? 100000 : 16000;
    let content = m.content.slice(0, limit);
    if (m.content.length > limit) content += '\n\n（内容过长，后续部分已省略）';
    if (!content.trim()) continue;
    if (out.length && total + content.length > 120000) break;
    out.unshift({ role: m.role, content });
    total += content.length;
    if (out.length >= 30) break;
  }
  return out;
}

function chatEndpoint(base) {
  let b = String(base || '').trim();
  if (!b) throw new Error('未配置 API 地址');
  if (!/^https?:\/\//i.test(b)) b = 'https://' + b;
  b = b.replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(b)) return b;
  return b + '/chat/completions';
}

function friendlyAssistantError(err) {
  const cause = err?.cause?.code || err?.cause?.message || '';
  const msg = String(err?.message || err || '未知错误');
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|certificate/i.test(`${msg} ${cause}`)) {
    return `无法连接到 API，请检查接口地址、网络或代理设置（${msg}${cause ? '：' + cause : ''}）`;
  }
  return msg;
}

function readCompletion(json, emit) {
  if (json && json.error) {
    throw new Error(json.error.message || JSON.stringify(json.error).slice(0, 240));
  }
  if (!Array.isArray(json?.choices) || !json.choices.length) {
    const detail = json?.message || '接口返回格式异常：缺少 choices';
    throw new Error(`${json?.code ? json.code + '：' : ''}${String(detail).slice(0, 240)}`);
  }
  const msg = json.choices[0]?.message || {};
  const content = typeof msg.content === 'string' ? msg.content : '';
  if (content) emit({ type: 'delta', text: content });
  const toolCalls = Array.isArray(msg.tool_calls)
    ? msg.tool_calls.map((c, i) => ({
        id: c.id || `call_${Date.now()}_${i}`,
        type: 'function',
        function: { name: c.function?.name || '', arguments: c.function?.arguments || '' }
      }))
    : [];
  return { content, toolCalls };
}

async function streamRound({ convo, provider, signal, emit }) {
  const url = chatEndpoint(provider.baseUrl);
  const apiKey = String(provider.apiKey || '').trim();
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const body = {
    model: provider.model,
    messages: convo,
    stream: true,
    temperature: 0.7,
    tools: TOOL_DEFS,
    tool_choice: 'auto'
  };

  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`API 请求失败（HTTP ${res.status}）${text ? '：' + text.slice(0, 400) : ''}`);
  }

  const ctype = (res.headers.get('content-type') || '').toLowerCase();
  if (!ctype.includes('text/event-stream') || !res.body) {
    const text = await res.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error('API 返回了无法解析的内容：' + text.slice(0, 240));
    }
    return readCompletion(json, emit);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let content = '';
  let finished = false;
  const calls = [];

  const handleLine = (line) => {
    const l = String(line).replace(/\r$/, '');
    if (!l || l.startsWith(':') || !l.startsWith('data:')) return;
    const raw = l.slice(5).trim();
    if (!raw) return;
    if (raw === '[DONE]') {
      finished = true;
      return;
    }
    let json;
    try {
      json = JSON.parse(raw);
    } catch {
      return;
    }
    if (json.error) throw new Error(json.error.message || JSON.stringify(json.error).slice(0, 240));
    const choice = json.choices && json.choices[0];
    if (!choice) {
      if (json.code || json.message) {
        throw new Error(`${json.code ? json.code + '：' : ''}${String(json.message || 'API 返回错误').slice(0, 240)}`);
      }
      return;
    }
    const delta = choice.delta || choice.message || {};
    if (typeof delta.content === 'string' && delta.content) {
      content += delta.content;
      emit({ type: 'delta', text: delta.content });
    }
    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const idx = Number.isInteger(tc.index) ? tc.index : 0;
        if (!calls[idx]) calls[idx] = { id: '', type: 'function', function: { name: '', arguments: '' } };
        if (tc.id) calls[idx].id = tc.id;
        if (tc.type) calls[idx].type = tc.type;
        if (tc.function) {
          if (tc.function.name) calls[idx].function.name += tc.function.name;
          if (tc.function.arguments) calls[idx].function.arguments += tc.function.arguments;
        }
      }
    }
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      handleLine(line);
      if (finished) break;
    }
    if (finished) {
      try {
        await reader.cancel();
      } catch {
        /* 已结束的流无需继续读取 */
      }
      break;
    }
  }
  if (!finished && buffer.trim()) handleLine(buffer);

  const toolCalls = calls.filter(Boolean).map((c, i) => {
    if (!c.id) c.id = `call_${Date.now()}_${i}`;
    return c;
  });
  return { content, toolCalls };
}

/* ---- Google Gemini 原生接口 ---- */
function geminiEndpoint(base, model, stream) {
  let b = String(base || '').trim();
  if (!b) throw new Error('未配置 API 地址');
  if (!/^https?:\/\//i.test(b)) b = 'https://' + b;
  b = b.replace(/\/+$/, '');
  if (!/\/v1beta$/i.test(b)) {
    b = b.replace(/\/v1$/i, '');
    b += '/v1beta';
  }
  const id = String(model || '')
    .trim()
    .replace(/^models\//i, '');
  if (!id) throw new Error('未配置模型名称');
  return `${b}/models/${encodeURIComponent(id)}:${stream ? 'streamGenerateContent?alt=sse' : 'generateContent'}`;
}

function upperSchemaTypes(value) {
  if (Array.isArray(value)) return value.map(upperSchemaTypes);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [key, val] of Object.entries(value)) {
    if (key === 'type' && typeof val === 'string') out[key] = val.toUpperCase();
    else out[key] = upperSchemaTypes(val);
  }
  return out;
}

function geminiToolDeclarations() {
  return TOOL_DEFS.map((t) => {
    const fn = t.function;
    const params = fn.parameters ? upperSchemaTypes(fn.parameters) : null;
    const decl = { name: fn.name, description: fn.description || '' };
    if (params && params.properties && Object.keys(params.properties).length) decl.parameters = params;
    return decl;
  });
}

function geminiErrorText(json) {
  if (json?.error) {
    return `${json.error.status || json.error.code || 'API_ERROR'}：${json.error.message || JSON.stringify(json.error).slice(0, 200)}`;
  }
  if (json?.code && !json.candidates) return `${json.code}：${json.message || ''}`;
  return '';
}

async function streamGeminiRound({ contents, systemInstruction, tools, provider, signal, emit }) {
  const url = geminiEndpoint(provider.baseUrl, provider.model, true);
  const apiKey = String(provider.apiKey || '').trim();
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers['x-goog-api-key'] = apiKey;
  const body = {
    contents,
    systemInstruction,
    tools,
    generationConfig: { temperature: 0.7 }
  };

  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`API 请求失败（HTTP ${res.status}）${text ? '：' + text.slice(0, 400) : ''}`);
  }

  let content = '';
  const toolsCalls = [];
  const consume = (json) => {
    const errText = geminiErrorText(json);
    if (errText) throw new Error(errText);
    const cand = json.candidates && json.candidates[0];
    const parts = (cand && cand.content && cand.content.parts) || [];
    for (const part of parts) {
      if (typeof part.text === 'string' && part.text && !part.thought) {
        content += part.text;
        emit({ type: 'delta', text: part.text });
      }
      if (part.functionCall && part.functionCall.name) {
        toolsCalls.push({
          name: String(part.functionCall.name),
          args: part.functionCall.args && typeof part.functionCall.args === 'object' ? part.functionCall.args : {}
        });
      }
    }
  };

  const ctype = (res.headers.get('content-type') || '').toLowerCase();
  if (!ctype.includes('text/event-stream') || !res.body) {
    const text = await res.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error('API 返回了无法解析的内容：' + text.slice(0, 240));
    }
    if (Array.isArray(json)) json.forEach(consume);
    else consume(json);
    return { content, toolCalls: toolsCalls };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finished = false;
  const handleLine = (line) => {
    const l = String(line).replace(/\r$/, '');
    if (!l || l.startsWith(':') || !l.startsWith('data:')) return;
    const raw = l.slice(5).trim();
    if (!raw) return;
    if (raw === '[DONE]') {
      finished = true;
      return;
    }
    let json;
    try {
      json = JSON.parse(raw);
    } catch {
      return;
    }
    consume(json);
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      handleLine(line);
      if (finished) break;
    }
    if (finished) {
      try {
        await reader.cancel();
      } catch {
        /* 流已结束 */
      }
      break;
    }
  }
  if (!finished && buffer.trim()) handleLine(buffer);
  return { content, toolCalls: toolsCalls };
}

function safeParseJson(text) {
  try {
    return JSON.parse(text || '{}');
  } catch {
    return {};
  }
}

function publicSnapshot() {
  return {
    todos: data.todos,
    memos: data.memos,
    docs: data.docs,
    docCategories: data.docCategories,
    reviews: data.reviews,
    notified: data.notified,
    assistant: { memory: data.assistant.memory }
  };
}

async function runAssistant({ requestId, messages, sender }) {
  const send = (payload) => {
    if (sender && !sender.isDestroyed()) sender.send('assistant:event', { requestId, ...payload });
  };
  const provider = data.assistant.provider;
  if (!provider.baseUrl || !provider.model) {
    return { ok: false, error: '请先在设置中填写 API 地址和模型名称', snapshot: publicSnapshot() };
  }

  const controller = new AbortController();
  assistantControllers.set(requestId, controller);
  const systemPrompt = buildSystemPrompt();
  const sanitized = sanitizeChatMessages(messages);
  const isGemini = provider.apiStyle === 'gemini';
  const toolEvents = [];
  let streamed = '';

  const emit = (payload) => {
    if (payload.type === 'delta' && payload.text) streamed += payload.text;
    send(payload);
  };

  try {
    if (isGemini) {
      const contents = sanitized.map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }]
      }));
      const tools = [{ functionDeclarations: geminiToolDeclarations() }];
      const systemInstruction = { parts: [{ text: systemPrompt }] };

      for (let round = 0; round < ASSISTANT_MAX_ROUNDS; round++) {
        if (controller.signal.aborted) break;
        const { content, toolCalls } = await streamGeminiRound({
          contents,
          systemInstruction,
          tools,
          provider,
          signal: controller.signal,
          emit
        });

        if (toolCalls.length) {
          const modelParts = [];
          if (content.trim()) modelParts.push({ text: content });
          for (const call of toolCalls) modelParts.push({ functionCall: { name: call.name, args: call.args } });
          contents.push({ role: 'model', parts: modelParts });

          const responseParts = [];
          for (const call of toolCalls) {
            if (controller.signal.aborted) break;
            const outcome = runTool(call.name, call.args);
            toolEvents.push(outcome.event);
            send({ type: 'tool', event: outcome.event });
            responseParts.push({ functionResponse: { name: call.name, response: outcome.payload } });
          }
          if (responseParts.length) contents.push({ role: 'user', parts: responseParts });
          continue;
        }
        break;
      }
    } else {
      const convo = [{ role: 'system', content: systemPrompt }, ...sanitized];
      for (let round = 0; round < ASSISTANT_MAX_ROUNDS; round++) {
        if (controller.signal.aborted) break;
        const { toolCalls } = await streamRound({ convo, provider, signal: controller.signal, emit });

        if (toolCalls.length) {
          convo.push({ role: 'assistant', content: '', tool_calls: toolCalls });
          for (const call of toolCalls) {
            if (controller.signal.aborted) break;
            const outcome = runTool(call.function.name, safeParseJson(call.function.arguments));
            toolEvents.push(outcome.event);
            send({ type: 'tool', event: outcome.event });
            convo.push({
              role: 'tool',
              tool_call_id: call.id,
              content: JSON.stringify(outcome.payload).slice(0, 12000)
            });
          }
          continue;
        }
        break;
      }
    }

    if (controller.signal.aborted) {
      return { ok: false, aborted: true, error: '已停止生成', toolEvents, snapshot: publicSnapshot() };
    }

    let reply = streamed.trim();
    if (!reply && toolEvents.length) {
      reply = '已完成以下操作：\n' + toolEvents.map((e) => `- ${e.summary}`).join('\n');
    }
    if (!reply) reply = '（模型没有返回内容，请稍后重试）';
    return { ok: true, reply, toolEvents, snapshot: publicSnapshot() };
  } catch (err) {
    if (err && (err.name === 'AbortError' || controller.signal.aborted)) {
      return { ok: false, aborted: true, error: '已停止生成', toolEvents, snapshot: publicSnapshot() };
    }
    console.error('AI 助理请求失败:', err);
    return { ok: false, error: friendlyAssistantError(err), toolEvents, snapshot: publicSnapshot() };
  } finally {
    assistantControllers.delete(requestId);
  }
}

/* ---------------- 云端同步 ---------------- */
const syncConfigFile = () => path.join(app.getPath('userData'), 'sync-config.json');

function defaultSyncConfig() {
  return {
    enabled: false,
    serverUrl: '',
    token: '',
    deviceName: os.hostname().slice(0, 40),
    autoSync: true,
    lastSyncAt: '',
    lastRevision: 0
  };
}

let syncConfig = defaultSyncConfig();
let syncRunning = null;
let syncDebounce = null;
let applyingRemote = false;

function normalizeSyncConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const base = defaultSyncConfig();
  const url = String(src.serverUrl || '').trim().replace(/\/+$/, '');
  return {
    enabled: !!src.enabled,
    serverUrl: /^https?:\/\//i.test(url) ? url : '',
    token: String(src.token || '').slice(0, 500),
    deviceName: String(src.deviceName || base.deviceName).slice(0, 40),
    autoSync: src.autoSync !== false,
    lastSyncAt: typeof src.lastSyncAt === 'string' ? src.lastSyncAt : '',
    lastRevision: Number(src.lastRevision) || 0
  };
}

function loadSyncConfig() {
  try {
    syncConfig = normalizeSyncConfig(JSON.parse(fs.readFileSync(syncConfigFile(), 'utf8')));
  } catch {
    syncConfig = defaultSyncConfig();
  }
  return syncConfig;
}

function persistSyncConfig() {
  try {
    fs.mkdirSync(path.dirname(syncConfigFile()), { recursive: true });
    fs.writeFileSync(syncConfigFile(), JSON.stringify(syncConfig, null, 2), 'utf8');
  } catch (err) {
    console.error('保存同步配置失败:', err);
  }
}

function sendToRenderer(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function sendSyncStatus(state, message, extra = {}) {
  sendToRenderer('sync:status', {
    state,
    message,
    lastSyncAt: syncConfig.lastSyncAt,
    revision: syncConfig.lastRevision,
    ...extra
  });
}

function friendlySyncError(err, status) {
  if (status === 401) return '访问令牌不正确';
  if (status === 404) return '同步接口不存在，请检查服务器地址';
  if (status === 413) return '同步数据过大，服务器拒绝了请求';
  const text = String((err && err.message) || err || '');
  if (err && err.name === 'AbortError') return '连接超时，请检查服务器状态';
  if (/aborted/i.test(text)) return '连接超时，请检查服务器状态';
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN/i.test(text)) {
    return '无法连接服务器，请检查地址、端口和防火墙';
  }
  return text || '同步失败';
}

async function syncRequest(pathname, options = {}) {
  const cfg = options.config || syncConfig;
  const base = String(cfg.serverUrl || '').replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(base)) throw new Error('请填写以 http:// 或 https:// 开头的服务器地址');
  if (!cfg.token) throw new Error('请填写访问令牌');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeout || 20000);
  try {
    return await fetch(`${base}${pathname}`, {
      method: options.method || 'GET',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        'X-Device-Name': encodeURIComponent(cfg.deviceName || ''),
        ...(options.headers || {})
      },
      body: options.body,
      signal: controller.signal
    });
  } finally {
    clearTimeout(timer);
  }
}

async function readJsonSafe(res) {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

async function fetchRemoteState() {
  const res = await syncRequest('/api/state');
  const body = await readJsonSafe(res);
  if (!res.ok) throw new Error(friendlySyncError(body && body.error, res.status));
  return body || { revision: 0, data: null, images: [] };
}

async function putRemoteState(baseRevision, payload) {
  const res = await syncRequest('/api/state', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ baseRevision, data: payload }),
    timeout: 60000
  });
  const body = await readJsonSafe(res);
  return { status: res.status, body: body || {} };
}

function applyRemotePayload(payload) {
  const a = payload.assistant && typeof payload.assistant === 'object' ? payload.assistant : {};
  const current = data.assistant && typeof data.assistant === 'object' ? data.assistant : defaultAssistant();
  const sessions = Array.isArray(a.sessions) ? a.sessions : [];
  const activeSessionId = sessions.some((s) => s.id === current.activeSessionId)
    ? current.activeSessionId
    : sessions[0]?.id || null;
  return {
    version: 1,
    theme: payload.theme,
    todos: payload.todos,
    memos: payload.memos,
    docs: payload.docs,
    docCategories: payload.docCategories,
    notified: data.notified,
    assistant: {
      provider: a.provider,
      memory: a.memory,
      sessions,
      activeSessionId,
      pet: current.pet
    },
    syncMeta: payload.syncMeta
  };
}

function listLocalImages() {
  try {
    return fs
      .readdirSync(imagesDir())
      .filter((name) => /^[A-Za-z0-9._-]+$/.test(name))
      .map((name) => {
        const st = fs.statSync(path.join(imagesDir(), name));
        return { name, size: st.size };
      });
  } catch {
    return [];
  }
}

async function syncImages(remoteImages) {
  const maxSize = 32 * 1024 * 1024;
  const local = listLocalImages();
  const localMap = new Map(local.map((item) => [item.name, item.size]));
  const remoteMap = new Map(
    (Array.isArray(remoteImages) ? remoteImages : [])
      .filter((item) => item && typeof item.name === 'string' && /^[A-Za-z0-9._-]+$/.test(item.name))
      .map((item) => [item.name, Number(item.size) || 0])
  );
  fs.mkdirSync(imagesDir(), { recursive: true });

  for (const [name, size] of remoteMap) {
    if (size > maxSize || localMap.get(name) === size) continue;
    const res = await syncRequest(`/api/images/${encodeURIComponent(name)}`, { timeout: 60000 });
    if (!res.ok) continue;
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length || buf.length > maxSize) continue;
    fs.writeFileSync(path.join(imagesDir(), name), buf);
  }

  for (const item of local) {
    if (item.size > maxSize || remoteMap.get(item.name) === item.size) continue;
    const buf = fs.readFileSync(path.join(imagesDir(), item.name));
    await syncRequest(`/api/images/${encodeURIComponent(item.name)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: buf,
      timeout: 60000
    });
  }
}

function scheduleAutoSync() {
  if (applyingRemote) return;
  if (!syncConfig.enabled || !syncConfig.autoSync) return;
  clearTimeout(syncDebounce);
  syncDebounce = setTimeout(() => runSync('auto'), 2500);
}

async function testSyncConnection({ serverUrl, token }) {
  try {
    const res = await syncRequest('/api/health', {
      config: { serverUrl, token, deviceName: syncConfig.deviceName }
    });
    const body = await readJsonSafe(res);
    if (!res.ok) return { ok: false, error: friendlySyncError(body && body.error, res.status) };
    return {
      ok: true,
      revision: Number(body && body.revision) || 0,
      images: Number(body && body.images) || 0
    };
  } catch (err) {
    return { ok: false, error: friendlySyncError(err) };
  }
}

async function runSync(reason = 'auto') {
  if (syncRunning) return syncRunning;
  if (!syncConfig.enabled) return { ok: false, error: '云端同步未启用' };
  if (!syncConfig.serverUrl || !syncConfig.token) {
    return { ok: false, error: '请先填写服务器地址和访问令牌' };
  }

  syncRunning = (async () => {
    sendSyncStatus('syncing', reason === 'manual' ? '正在同步…' : '正在自动同步…');
    try {
      let remote = await fetchRemoteState();
      let merged = remote.data ? mergeSync(toSyncPayload(data), remote.data) : toSyncPayload(data);
      let revision = Number(remote.revision) || 0;
      let result = await putRemoteState(revision, merged);

      let retries = 0;
      while (result.status === 409 && retries < 2) {
        retries += 1;
        remote = result.body && result.body.data ? result.body : await fetchRemoteState();
        merged = remote.data ? mergeSync(toSyncPayload(data), remote.data) : toSyncPayload(data);
        revision = Number(remote.revision) || 0;
        result = await putRemoteState(revision, merged);
      }
      if (result.status !== 200) {
        throw new Error(friendlySyncError(result.body && result.body.error, result.status));
      }

      const changed = JSON.stringify(toSyncPayload(data)) !== JSON.stringify(merged);
      if (changed) {
        applyingRemote = true;
        try {
          saveData(applyRemotePayload(merged), { stamp: false });
        } finally {
          applyingRemote = false;
        }
      }

      let imageFailed = false;
      try {
        await syncImages(remote.images || []);
      } catch (err) {
        console.error('同步图片失败:', err);
        imageFailed = true;
      }

      syncConfig.lastSyncAt = new Date().toISOString();
      syncConfig.lastRevision = Number(result.body.revision) || revision + 1;
      persistSyncConfig();

      if (changed) sendToRenderer('sync:data', { data: deepClone(data), changed: true, reason });
      const message = imageFailed ? '同步完成，但图片同步失败' : '同步完成';
      sendSyncStatus('idle', message, { changed });
      return { ok: true, changed, message };
    } catch (err) {
      const message = friendlySyncError(err);
      sendSyncStatus('error', message);
      return { ok: false, error: message };
    } finally {
      syncRunning = null;
    }
  })();

  return syncRunning;
}

/* ---------------- 版本更新 ---------------- */
// GitHub 直连失败时自动尝试的公共下载加速节点（仅公开仓库有效）
const BUILTIN_DOWNLOAD_PROXIES = ['https://ghproxy.net/', 'https://gh-proxy.com/'];
const updateConfigFile = () => path.join(app.getPath('userData'), 'update-config.json');
let updateConfig = defaultUpdateConfig();
let latestRelease = null;
let updateChecking = null;

function loadUpdateConfig() {
  try {
    updateConfig = normalizeUpdateConfig(JSON.parse(fs.readFileSync(updateConfigFile(), 'utf8')));
  } catch {
    updateConfig = defaultUpdateConfig();
  }
  return updateConfig;
}

function persistUpdateConfig() {
  try {
    fs.mkdirSync(path.dirname(updateConfigFile()), { recursive: true });
    fs.writeFileSync(updateConfigFile(), JSON.stringify(updateConfig, null, 2), 'utf8');
  } catch (err) {
    console.error('保存更新配置失败:', err);
  }
}

function updateHeaders() {
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': `PersonalWorkbench/${app.getVersion()}`
  };
  if (updateConfig.token) headers.Authorization = `Bearer ${updateConfig.token}`;
  return headers;
}

async function fetchReleaseInfo() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(updateConfig.sourceUrl, { headers: updateHeaders(), signal: controller.signal });
    if (res.status === 401 || res.status === 404) {
      throw new Error('未获取到发布信息：私有仓库需要在设置里填写 GitHub Token');
    }
    if (!res.ok) throw new Error(`请求失败（HTTP ${res.status}）`);
    const release = parseRelease(await res.json());
    if (!release) throw new Error('发布信息格式不正确');
    return release;
  } catch (err) {
    if (err.name === 'AbortError') throw new Error('检查更新超时，请检查网络');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function updateSummary(release, ignoreSkip = false) {
  const current = app.getVersion();
  const skipped = !ignoreSkip && release.version === updateConfig.skippedVersion;
  const asset = pickAsset(release, process.platform, process.arch);
  return {
    ok: true,
    currentVersion: current,
    latestVersion: release.version,
    hasUpdate: isNewer(release.version, current) && !skipped,
    skipped,
    notes: String(release.notes || '').slice(0, 4000),
    pageUrl: release.pageUrl || '',
    assetName: asset ? asset.name : '',
    canInstall: !!asset
  };
}

// 自建镜像地址：优先使用单独配置，未填则复用云端同步服务器
function mirrorTarget() {
  const base = String(updateConfig.mirrorUrl || (syncConfig.enabled ? syncConfig.serverUrl : '') || '')
    .trim()
    .replace(/\/+$/, '');
  const token = String(updateConfig.mirrorToken || (syncConfig.enabled ? syncConfig.token : '') || '').trim();
  return { base, token };
}

async function fetchMirrorRelease() {
  const { base, token } = mirrorTarget();
  if (!base || !token) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(`${base}/api/updates`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: controller.signal
    });
    if (!res.ok) return null;
    const json = await res.json();
    const assets = Array.isArray(json.assets) ? json.assets.filter((a) => a && a.name && a.version) : [];
    if (!assets.length) return null;
    const latestVersion = assets
      .map((a) => a.version)
      .sort((a, b) => compareVersions(a, b))
      .pop();
    const picked = assets.filter((a) => a.version === latestVersion);
    return {
      version: latestVersion,
      tag: `v${latestVersion}`,
      notes: '来自自建镜像服务器',
      publishedAt: '',
      pageUrl: '',
      prerelease: false,
      assets: picked.map((a) => ({
        name: String(a.name),
        url: `${base}/api/updates/${encodeURIComponent(a.name)}`,
        apiUrl: '',
        size: Number(a.size) || 0
      }))
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function mirrorLatestUpdate() {
  const { base, token } = mirrorTarget();
  if (!base || !token) {
    return { ok: false, error: '请先在设置中填写镜像服务器地址与令牌（或启用云端同步）' };
  }
  if (!latestRelease) {
    const checked = await checkForUpdates({ manual: true });
    if (!checked.ok) return checked;
  }
  const asset = pickAsset(latestRelease, process.platform, process.arch);
  if (!asset) return { ok: false, error: '当前版本没有适配本机的安装包' };

  try {
    const downloaded = await downloadAssetBuffer(asset);
    sendToRenderer('update:progress', {
      stage: 'upload', percent: 0, received: 0, total: downloaded.buffer.length, via: '自建镜像'
    });
    const res = await fetch(`${base}/api/updates/${encodeURIComponent(asset.name)}`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/octet-stream'
      },
      body: downloaded.buffer
    });
    if (!res.ok) throw new Error(`上传失败（HTTP ${res.status}）`);
    const json = await res.json().catch(() => ({}));
    sendToRenderer('update:progress', {
      stage: 'upload', percent: 100, received: downloaded.buffer.length, total: downloaded.buffer.length, via: '自建镜像'
    });
    return {
      ok: true,
      version: latestRelease.version,
      name: asset.name,
      size: downloaded.buffer.length,
      sha256: (json.asset && json.asset.sha256) || ''
    };
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  }
}

async function checkForUpdates({ manual = false } = {}) {
  if (updateChecking) return updateChecking;
  if (!updateConfig.enabled && !manual) {
    return { ok: true, disabled: true, hasUpdate: false, currentVersion: app.getVersion() };
  }
  updateChecking = (async () => {
    try {
      const release = await fetchReleaseInfo();
      latestRelease = release;
      updateConfig.lastCheckAt = new Date().toISOString();
      updateConfig.latestVersion = release.version;
      persistUpdateConfig();
      return updateSummary(release, manual);
    } catch (err) {
      // GitHub 不可达时退回自建镜像获取版本信息
      const mirrored = await fetchMirrorRelease();
      if (mirrored) {
        latestRelease = mirrored;
        updateConfig.lastCheckAt = new Date().toISOString();
        updateConfig.latestVersion = mirrored.version;
        persistUpdateConfig();
        return updateSummary(mirrored, manual);
      }
      return { ok: false, error: String(err.message || err), currentVersion: app.getVersion() };
    } finally {
      updateChecking = null;
    }
  })();
  return updateChecking;
}

async function downloadAndInstallUpdate() {
  if (!latestRelease) {
    const checked = await checkForUpdates({ manual: true });
    if (!checked.ok || !checked.hasUpdate) return checked.ok ? { ok: false, error: '当前已是最新版本' } : checked;
  }
  const asset = pickAsset(latestRelease, process.platform, process.arch);
  if (!asset) return { ok: false, error: '该版本没有适配当前系统的安装包' };

  const dir = path.join(os.tmpdir(), 'personal-workbench-update');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, asset.name);

  try {
    const downloaded = await downloadAssetBuffer(asset);
    fs.writeFileSync(file, downloaded.buffer);
    sendToRenderer('update:progress', { percent: 100, received: downloaded.buffer.length, total: downloaded.buffer.length, via: downloaded.via });
    return launchInstaller(file);
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  }
}

// 依次尝试：自建镜像 → 接口/直连 → 内置加速节点
async function downloadAssetBuffer(asset) {
  const mirror = mirrorTarget();
  const useApi = !!updateConfig.token && !!asset.apiUrl;
  const candidates = buildDownloadUrls(asset, updateConfig.downloadProxy, useApi);
  if (updateConfig.mirrorEnabled && mirror.base && mirror.token && asset.name && !useApi) {
    candidates.unshift({
      url: `${mirror.base}/api/updates/${encodeURIComponent(asset.name)}`,
      mode: 'mirror',
      authToken: mirror.token
    });
  }
  if (!useApi && asset.url) {
    for (const proxy of BUILTIN_DOWNLOAD_PROXIES) {
      const url = `${proxy}${asset.url}`;
      if (!candidates.some((item) => item.url === url)) candidates.push({ url, mode: 'proxy', proxy, builtin: true });
    }
  }
  for (const candidate of candidates) {
    candidate.label =
      candidate.mode === 'mirror'
        ? '自建镜像'
        : candidate.mode === 'api'
          ? '接口直连'
          : candidate.mode === 'direct'
            ? 'GitHub 直连'
            : candidate.builtin
              ? '内置加速节点'
              : '加速节点';
  }
  let lastError = '';
  for (let i = 0; i < candidates.length; i += 1) {
    const candidate = candidates[i];
    sendToRenderer('update:progress', {
      percent: 0, received: 0, total: asset.size,
      via: candidate.label, attempt: i + 1, totalAttempts: candidates.length, stage: 'start'
    });
    try {
      return await fetchAssetBuffer(candidate, asset);
    } catch (err) {
      lastError = err.name === 'AbortError' ? '连接超时' : String(err.message || err);
      sendToRenderer('update:progress', {
        percent: 0, received: 0, total: asset.size,
        via: candidate.label, attempt: i + 1, totalAttempts: candidates.length,
        stage: 'retry', error: lastError
      });
    }
  }
  throw new Error(
    `${lastError || '下载失败'}。可在「设置 → 版本更新」填写下载加速前缀（如 https://ghproxy.net/），或配置自建镜像，或用浏览器打开 Release 页面手动下载`
  );
}

// 带超时与进度地下载安装包；直连卡住时抛出，由调用方切换到加速前缀
async function fetchAssetBuffer(candidate, asset) {
  const headers = updateHeaders();
  if (candidate.mode === 'api') headers.Accept = 'application/octet-stream';
  if (candidate.authToken) headers.Authorization = `Bearer ${candidate.authToken}`;
  const controller = new AbortController();
  let timer = setTimeout(() => controller.abort(), 20000);
  const touch = (ms) => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), ms);
  };
  const via = candidate.label || '下载通道';
  try {
    const res = await fetch(candidate.url, { headers, redirect: 'follow', signal: controller.signal });
    if (!res.ok) throw new Error(`下载失败（HTTP ${res.status}）`);
    touch(60000);
    const total = Number(res.headers.get('content-length')) || asset.size || 0;
    const reader = res.body.getReader();
    const chunks = [];
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(Buffer.from(value));
      received += value.length;
      touch(60000);
      sendToRenderer('update:progress', {
        percent: total ? Math.min(100, Math.round((received / total) * 100)) : 0,
        received,
        total,
        via
      });
    }
    if (!received) throw new Error('下载内容为空');
    return { buffer: Buffer.concat(chunks), via };
  } finally {
    clearTimeout(timer);
  }
}

function launchInstaller(file) {
  if (process.platform === 'win32') {
    // 启动安装程序后退出，安装包会覆盖原程序
    const child = spawn(file, [], { detached: true, stdio: 'ignore' });
    child.unref();
    setTimeout(() => app.quit(), 800);
    return { ok: true, launched: true, file, version: latestRelease.version };
  }
  if (process.platform === 'darwin') {
    shell.openPath(file);
    return {
      ok: true,
      launched: true,
      file,
      version: latestRelease.version,
      hint: '已打开 dmg，请把「个人工作台」拖到「应用程序」完成覆盖安装'
    };
  }
  shell.showItemInFolder(file);
  return { ok: true, file, version: latestRelease.version, hint: '请在文件管理器中运行该安装包' };
}

function startUpdateTimer() {
  setTimeout(async () => {
    if (!updateConfig.enabled || !updateConfig.autoCheck || !app.isPackaged) return;
    const res = await checkForUpdates();
    if (res.ok && res.hasUpdate) sendToRenderer('update:available', res);
  }, 10000);
  setInterval(async () => {
    if (!updateConfig.enabled || !updateConfig.autoCheck || !app.isPackaged) return;
    const res = await checkForUpdates();
    if (res.ok && res.hasUpdate) sendToRenderer('update:available', res);
  }, 6 * 60 * 60 * 1000);
}

/* ---------------- 本机设置（窗口行为） ---------------- */
const appSettingsFile = () => path.join(app.getPath('userData'), 'app-settings.json');

function defaultAppSettings() {
  return { closeToTray: true };
}

let appSettings = defaultAppSettings();

function normalizeAppSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return { closeToTray: src.closeToTray !== false };
}

function loadAppSettings() {
  try {
    appSettings = normalizeAppSettings(JSON.parse(fs.readFileSync(appSettingsFile(), 'utf8')));
  } catch {
    appSettings = defaultAppSettings();
  }
  return appSettings;
}

function persistAppSettings() {
  try {
    fs.mkdirSync(path.dirname(appSettingsFile()), { recursive: true });
    fs.writeFileSync(appSettingsFile(), JSON.stringify(appSettings, null, 2), 'utf8');
  } catch (err) {
    console.error('保存本机设置失败:', err);
  }
}

/* ---------------- 托盘 ---------------- */
// 32×32 圆角蓝色底 + 白色对勾，避免额外依赖图片资源
const TRAY_ICON_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAABN0lEQVR42mNgQAM+dZ//0xIz4AO0thyvI+hlOVZH0NtyFEcMlOVwR4w6YNg6IK77y/81h3+CMYhNVweEtX75f/f53/8wcPvpX/o64MytP//RAa5QoLoDdp39hWE53UJgxcGfGJa///zvf8akr7R3wPQtP/5jA5Xzv5GfC3rXfv+//fQvMI1PXevy71gt7179nfxsCLIUGSza8xOrupLZ3/7/xkxz/+fu+EFZOQDyOTpAd0RS35f/L9//w1C37ugvygsi9BBAd0RA4+f/1x9jev3Apd/UKwlBluFyxLFrvzHEL937Q/2iGJcj0MHj13//x3R9oU1dQMgRX3/8+5837SttKyN8jqhf/I0+tSE2R0zc8IO+1TGyI3CVDTRvD4S2fgHj0RbR8HDAgHdMBkXXbFB0Tgeqew4A+hYMtgM+Cf8AAAAASUVORK5CYII=';

let tray = null;
let quitting = false;
let trayHintShown = false;

function trayIcon() {
  try {
    const img = nativeImage.createFromDataURL(TRAY_ICON_DATA_URL);
    return process.platform === 'darwin' ? img.resize({ width: 18, height: 18 }) : img.resize({ width: 16, height: 16 });
  } catch {
    return nativeImage.createEmpty();
  }
}

function showMainWindow() {
  if (!win || win.isDestroyed()) {
    createWindow();
    return;
  }
  if (win.isMinimized()) win.restore();
  if (!win.isVisible()) win.show();
  win.focus();
}

function ensureTray() {
  if (tray) return tray;
  try {
    tray = new Tray(trayIcon());
  } catch (err) {
    console.error('创建托盘图标失败:', err);
    tray = null;
    return null;
  }
  tray.setToolTip('个人工作台 · 待办与备忘录提醒保持运行');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '显示主界面', click: () => showMainWindow() },
      { type: 'separator' },
      {
        label: '退出个人工作台',
        click: () => {
          quitting = true;
          app.quit();
        }
      }
    ])
  );
  tray.on('click', () => showMainWindow());
  tray.on('double-click', () => showMainWindow());
  return tray;
}

function destroyTray() {
  if (!tray) return;
  tray.destroy();
  tray = null;
  trayHintShown = false;
}

function createWindow() {
  win = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 1080,
    minHeight: 700,
    show: false,
    backgroundColor: '#f4f6fb',
    autoHideMenuBar: true,
    title: '个人工作台',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => win.show());

  // 预览中的外部链接交给系统浏览器打开，避免应用自身跳转
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) {
      event.preventDefault();
      if (/^https?:/i.test(url)) shell.openExternal(url);
    }
  });

  win.on('close', (event) => {
    if (quitting || !appSettings.closeToTray) return;
    event.preventDefault();
    ensureTray();
    win.minimize();
    if (!trayHintShown) {
      trayHintShown = true;
      try {
        if (process.platform === 'win32' && tray && typeof tray.displayBalloon === 'function') {
          tray.displayBalloon({
            title: '个人工作台仍在运行',
            content: '已最小化到任务栏，待办与备忘录提醒会继续生效。'
          });
        }
      } catch {
        /* 气泡提示失败可忽略 */
      }
    }
  });

  win.on('closed', () => {
    win = null;
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
  });

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    app.setAppUserModelId('com.molin.personalworkbench');
    data = loadData();
    lastSaved = deepClone(data);
    loadSyncConfig();
    loadUpdateConfig();
    loadAppSettings();

    ipcMain.handle('data:load', () => data);
    ipcMain.handle('data:save', (_event, next) => {
      try {
        const prev = data;
        // 时间或提醒设置变化时，重置已提醒标记，保证新时间能再次提醒
        const notified = { ...(prev && prev.notified ? prev.notified : {}) };
        for (const todo of next.todos || []) {
          if (todo.done) delete notified[todo.id];
          else if (notified[todo.id] && notified[todo.id] !== `${todo.date}T${todo.time}`) delete notified[todo.id];
        }
        for (const memo of next.memos || []) {
          if (notified[memo.id] && notified[memo.id] !== `${memo.date}T${memo.time}`) delete notified[memo.id];
        }
        saveData({ ...next, notified });
        return { ok: true };
      } catch (err) {
        console.error('保存失败:', err);
        return { ok: false, error: String(err) };
      }
    });
    ipcMain.handle('app:info', () => ({
      version: app.getVersion(),
      dataFile: dataFile()
    }));
    ipcMain.handle('app:getSettings', () => ({ ok: true, settings: { ...appSettings } }));
    ipcMain.handle('app:saveSettings', (_event, patch) => {
      appSettings = normalizeAppSettings({ ...appSettings, ...(patch && typeof patch === 'object' ? patch : {}) });
      persistAppSettings();
      if (!appSettings.closeToTray) destroyTray();
      return { ok: true, settings: { ...appSettings } };
    });

    // macOS 的开机自启动由系统登录项管理，不接受 path 参数
    const startupOptions = () =>
      process.platform === 'win32' ? { path: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath } : {};
    const isDevelopmentMode = () => {
      const exe = path.basename(process.execPath).toLowerCase();
      return !!process.defaultApp || !app.isPackaged || exe === 'electron.exe' || exe === 'electron';
    };
    ipcMain.handle('app:getStartup', () => {
      if (isDevelopmentMode()) return { ok: false, packaged: false, supported: false, openAtLogin: false };
      const options = startupOptions();
      const settings = app.getLoginItemSettings(options);
      return { ok: true, packaged: true, supported: true, openAtLogin: !!settings.openAtLogin, path: options.path };
    });
    ipcMain.handle('app:setStartup', (_event, enabled) => {
      if (isDevelopmentMode()) {
        return { ok: false, packaged: false, supported: false, openAtLogin: false, error: '开发模式不支持开机自启动，打包后可用' };
      }
      const options = startupOptions();
      try {
        app.setLoginItemSettings({ openAtLogin: !!enabled, ...options });
        const settings = app.getLoginItemSettings(options);
        return { ok: true, packaged: true, supported: true, openAtLogin: !!settings.openAtLogin, path: options.path };
      } catch (err) {
        return { ok: false, packaged: true, supported: true, openAtLogin: false, error: String(err.message || err) };
      }
    });

    ipcMain.handle('update:getConfig', () => ({
      ok: true,
      packaged: app.isPackaged,
      version: app.getVersion(),
      config: { ...updateConfig }
    }));
    ipcMain.handle('update:saveConfig', (_event, patch) => {
      updateConfig = normalizeUpdateConfig({ ...updateConfig, ...(patch && typeof patch === 'object' ? patch : {}) });
      persistUpdateConfig();
      return { ok: true, config: { ...updateConfig } };
    });
    ipcMain.handle('update:check', (_event, manual) => checkForUpdates({ manual: !!manual }));
    ipcMain.handle('update:install', () => downloadAndInstallUpdate());
    ipcMain.handle('update:mirror', () => mirrorLatestUpdate());
    ipcMain.handle('update:skip', () => {
      updateConfig.skippedVersion = updateConfig.latestVersion || '';
      persistUpdateConfig();
      return { ok: true };
    });
    ipcMain.handle('update:openPage', async () => {
      const url = (latestRelease && latestRelease.pageUrl) || '';
      if (/^https?:\/\//i.test(url)) {
        await shell.openExternal(url);
        return { ok: true };
      }
      return { ok: false, error: '暂无可打开的发布页面' };
    });

    ipcMain.handle('sync:getConfig', () => ({
      ok: true,
      config: {
        enabled: syncConfig.enabled,
        serverUrl: syncConfig.serverUrl,
        token: syncConfig.token,
        deviceName: syncConfig.deviceName,
        autoSync: syncConfig.autoSync,
        lastSyncAt: syncConfig.lastSyncAt,
        lastRevision: syncConfig.lastRevision
      }
    }));
    ipcMain.handle('sync:saveConfig', (_event, patch) => {
      const next = normalizeSyncConfig({ ...syncConfig, ...(patch && typeof patch === 'object' ? patch : {}) });
      syncConfig = next;
      persistSyncConfig();
      clearTimeout(syncDebounce);
      if (syncConfig.enabled && syncConfig.autoSync) {
        syncDebounce = setTimeout(() => runSync('config'), 300);
      }
      return { ok: true, config: { ...syncConfig } };
    });
    ipcMain.handle('sync:test', (_event, config) => testSyncConnection(config || {}));
    ipcMain.handle('sync:now', () => runSync('manual'));

    protocol.registerFileProtocol('appimg', (request, callback) => {
      try {
        const name = decodeURIComponent(new URL(request.url).hostname);
        if (!/^[A-Za-z0-9._-]+$/.test(name)) return callback({ error: -6 });
        const file = path.join(imagesDir(), name);
        if (!fs.existsSync(file)) return callback({ error: -6 });
        callback({ path: file });
      } catch {
        callback({ error: -6 });
      }
    });

    ipcMain.handle('image:import', async () => {
      const result = await dialog.showOpenDialog(win, {
        title: '插入图片',
        properties: ['openFile'],
        filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'] }]
      });
      if (result.canceled || !result.filePaths.length) return null;
      const src = result.filePaths[0];
      const ext = (path.extname(src) || '.png').toLowerCase();
      const name = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`;
      try {
        fs.mkdirSync(imagesDir(), { recursive: true });
        fs.copyFileSync(src, path.join(imagesDir(), name));
        return { url: `appimg://${name}`, name: path.basename(src, path.extname(src)) };
      } catch (err) {
        console.error('复制图片失败:', err);
        return null;
      }
    });

    ipcMain.handle('image:save', (_event, payload) => {
      try {
        const { bytes, ext } = payload || {};
        if (!bytes) return null;
        const buf = Buffer.from(bytes);
        if (!buf.length || buf.length > 30 * 1024 * 1024) return null;
        const allowed = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp'];
        let suffix = String(ext || '.png').toLowerCase();
        if (!suffix.startsWith('.')) suffix = '.' + suffix;
        if (!allowed.includes(suffix)) suffix = '.png';
        const name = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}${suffix}`;
        fs.mkdirSync(imagesDir(), { recursive: true });
        fs.writeFileSync(path.join(imagesDir(), name), buf);
        return { url: `appimg://${name}`, name: '图片' };
      } catch (err) {
        console.error('保存图片失败:', err);
        return null;
      }
    });

    ipcMain.handle('doc:export', async (_event, payload) => {
      try {
        const { format, title, markdown, bodyHtml } = payload || {};
        const name = safeFileName(title);
        const formats = {
          md: { ext: 'md', filter: 'Markdown' },
          html: { ext: 'html', filter: '网页' },
          doc: { ext: 'doc', filter: 'Word 文档' },
          pdf: { ext: 'pdf', filter: 'PDF' }
        };
        const meta = formats[format];
        if (!meta) return { ok: false, error: '不支持的导出格式' };

        const { canceled, filePath } = await dialog.showSaveDialog(win, {
          title: '导出文档',
          defaultPath: path.join(app.getPath('documents'), `${name}.${meta.ext}`),
          filters: [{ name: meta.filter, extensions: [meta.ext] }]
        });
        if (canceled || !filePath) return { ok: false, canceled: true };

        if (format === 'pdf') {
          await exportPdfTo(filePath, buildHtml(name, bodyHtml || ''));
        } else if (format === 'md') {
          fs.writeFileSync(filePath, markdown || '', 'utf8');
        } else if (format === 'doc') {
          fs.writeFileSync(filePath, buildWordHtml(name, bodyHtml || ''), 'utf8');
        } else {
          fs.writeFileSync(filePath, buildHtml(name, bodyHtml || ''), 'utf8');
        }
        return { ok: true, filePath };
      } catch (err) {
        console.error('导出失败:', err);
        return { ok: false, error: String(err) };
      }
    });

    ipcMain.handle('todos:exportExcel', async (_event, payload) => {
      try {
        return await exportExcelFile({
          dialogTitle: '导出待办清单',
          baseName: payload?.fileName || '待办清单',
          sheetName: '待办清单',
          rows: Array.isArray(payload?.rows) ? payload.rows : [],
          header: payload?.header,
          colWidths: payload?.colWidths,
          emptyMessage: '没有可导出的待办'
        });
      } catch (err) {
        console.error('导出待办失败:', err);
        return { ok: false, error: String(err.message || err) };
      }
    });

    ipcMain.handle('memos:exportExcel', async (_event, payload) => {
      try {
        return await exportExcelFile({
          dialogTitle: '导出日历备忘录',
          baseName: payload?.fileName || '日历备忘录',
          sheetName: '日历备忘录',
          rows: Array.isArray(payload?.rows) ? payload.rows : [],
          header: payload?.header,
          colWidths: payload?.colWidths,
          emptyMessage: '没有可导出的备忘录'
        });
      } catch (err) {
        console.error('导出备忘录失败:', err);
        return { ok: false, error: String(err.message || err) };
      }
    });

    ipcMain.handle('assistant:chat', async (event, payload) => {
      const requestId = String(payload?.requestId || uidMain());
      return runAssistant({ requestId, messages: payload?.messages, sender: event.sender });
    });

    ipcMain.handle('assistant:abort', (_event, requestId) => {
      const controller = assistantControllers.get(String(requestId || ''));
      if (controller) {
        controller.abort();
        return { ok: true };
      }
      return { ok: false };
    });

    ipcMain.handle('file:pickForAi', async () => {
      const result = await dialog.showOpenDialog(win, {
        title: '导入文件给 AI 整理',
        buttonLabel: '导入',
        properties: ['openFile', 'multiSelections'],
        filters: [
          {
            name: '常用文档',
            extensions: [
              'txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'log',
              'xlsx', 'xls', 'xlsm', 'docx', 'pptx', 'pdf', 'rtf', 'html', 'htm'
            ]
          },
          { name: '所有文件', extensions: ['*'] }
        ]
      });
      if (result.canceled || !result.filePaths.length) return { ok: true, files: [], errors: [] };
      const files = [];
      const errors = [];
      for (const filePath of result.filePaths.slice(0, 20)) {
        try {
          files.push(extractFile(filePath));
        } catch (err) {
          errors.push({ name: path.basename(filePath), error: String(err.message || err) });
        }
      }
      return { ok: true, files, errors };
    });

    ipcMain.handle('assistant:test', async (_event, config) => {
      try {
        const baseUrl = String(config?.baseUrl || '').trim();
        const model = String(config?.model || '').trim();
        const apiKey = String(config?.apiKey || '').trim();
        const apiStyle = String(config?.apiStyle || 'openai');
        if (!baseUrl || !model) return { ok: false, error: '请先填写 API 地址和模型名称' };

        if (apiStyle === 'gemini') {
          const gHeaders = { 'Content-Type': 'application/json' };
          if (apiKey) gHeaders['x-goog-api-key'] = apiKey;
          const gRes = await fetch(geminiEndpoint(baseUrl, model, false), {
            method: 'POST',
            headers: gHeaders,
            body: JSON.stringify({
              contents: [{ role: 'user', parts: [{ text: '回复“连接成功”四个字' }] }],
              generationConfig: { maxOutputTokens: 16 }
            })
          });
          const gText = await gRes.text();
          if (!gRes.ok) return { ok: false, error: `HTTP ${gRes.status}：${gText.slice(0, 200)}` };
          let gJson = null;
          try {
            gJson = JSON.parse(gText);
          } catch {
            return { ok: false, error: '接口返回的不是 JSON：' + gText.slice(0, 160) };
          }
          const gErr = geminiErrorText(gJson);
          if (gErr) return { ok: false, error: gErr };
          const parts = gJson?.candidates?.[0]?.content?.parts || [];
          const gContent = parts.map((p) => (typeof p.text === 'string' ? p.text : '')).join('').trim();
          return { ok: true, message: gContent || '连接成功' };
        }

        const headers = { 'Content-Type': 'application/json' };
        if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
        const res = await fetch(chatEndpoint(baseUrl), {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model,
            messages: [{ role: 'user', content: '回复“连接成功”四个字' }],
            max_tokens: 16,
            stream: false
          })
        });
        const text = await res.text();
        if (!res.ok) return { ok: false, error: `HTTP ${res.status}：${text.slice(0, 200)}` };
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          return { ok: false, error: '接口返回的不是 JSON：' + text.slice(0, 160) };
        }
        if (!Array.isArray(json?.choices) || !json.choices.length) {
          const detail = json?.message || json?.error?.message || '接口返回格式异常：缺少 choices';
          return { ok: false, error: `${json?.code ? json.code + '：' : ''}${detail}` };
        }
        const content = json.choices[0]?.message?.content;
        return { ok: true, message: String(content || '连接成功').slice(0, 100) };
      } catch (err) {
        return { ok: false, error: friendlyAssistantError(err) };
      }
    });

    createWindow();
    reminderTimer = setInterval(checkReminders, 15 * 1000);
    setTimeout(checkReminders, 2000);
    startUpdateTimer();

    // 启动后自动拉取云端最新内容，并定期检查其他设备的修改
    setTimeout(() => {
      if (syncConfig.enabled && syncConfig.autoSync) runSync('startup');
    }, 3000);
    setInterval(() => {
      if (syncConfig.enabled && syncConfig.autoSync && !syncRunning) runSync('interval');
    }, 5 * 60 * 1000);

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
}

app.on('before-quit', () => {
  quitting = true;
});

app.on('window-all-closed', () => {
  if (reminderTimer) clearInterval(reminderTimer);
  if (process.platform !== 'darwin') app.quit();
});
