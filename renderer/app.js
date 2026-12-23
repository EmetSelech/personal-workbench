/* 个人工作台 - 渲染层逻辑（Electron 与浏览器均可运行） */
(() => {
  'use strict';

  const isElectron = !!window.workbench;

  /* ---------------- 基础工具 ---------------- */
  const pad = (n) => String(n).padStart(2, '0');
  const dateKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parseKey = (s) => {
    const [y, m, d] = s.split('-').map(Number);
    return new Date(y, m - 1, d);
  };
  const todayKey = () => dateKey(new Date());
  const WEEK_CN = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const ONE_DAY = 86400000;
  const uid = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  const emptySyncMeta = () => ({ deleted: {}, themeUpdatedAt: '', providerUpdatedAt: '' });
  const normalizeSyncMetaLocal = (raw) => {
    const m = raw && typeof raw === 'object' ? raw : {};
    return {
      deleted: m.deleted && typeof m.deleted === 'object' ? m.deleted : {},
      themeUpdatedAt: typeof m.themeUpdatedAt === 'string' ? m.themeUpdatedAt : '',
      providerUpdatedAt: typeof m.providerUpdatedAt === 'string' ? m.providerUpdatedAt : ''
    };
  };
  const escapeHtml = (s) =>
    String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const startOfWeek = (d) => {
    const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    const offset = (x.getDay() + 6) % 7;
    x.setDate(x.getDate() - offset);
    return x;
  };

  const $ = (sel) => document.querySelector(sel);

  /* ---------------- 数据层 ---------------- */
  const LS_KEY = 'personal-workbench-data-v1';

  const localApi = {
    async load() {
      try {
        return JSON.parse(localStorage.getItem(LS_KEY)) || { version: 1, theme: 'blue', todos: [], memos: [], docs: [], docCategories: [], notified: {}, syncMeta: emptySyncMeta() };
      } catch {
        return { version: 1, theme: 'blue', todos: [], memos: [], docs: [], docCategories: [], notified: {}, syncMeta: emptySyncMeta() };
      }
    },
    async save(next) {
      localStorage.setItem(LS_KEY, JSON.stringify(next));
      return { ok: true };
    },
    async info() {
      return { version: '1.10.0', dataFile: 'localStorage' };
    },
    async importImage() {
      return new Promise((resolve) => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = 'image/*';
        input.onchange = () => {
          const file = input.files && input.files[0];
          if (!file) return resolve(null);
          const reader = new FileReader();
          reader.onload = () => resolve({ url: reader.result, name: file.name.replace(/\.[^.]+$/, '') });
          reader.onerror = () => resolve(null);
          reader.readAsDataURL(file);
        };
        input.click();
      });
    },
    async exportTodosExcel() {
      return { ok: false, error: 'Excel 导出仅在桌面应用中可用' };
    },
    async exportMemosExcel() {
      return { ok: false, error: 'Excel 导出仅在桌面应用中可用' };
    },
    async getStartup() {
      return { ok: false, packaged: false, supported: false, openAtLogin: false };
    },
    async setStartup() {
      return { ok: false, packaged: false, supported: false, openAtLogin: false, error: '仅桌面应用可用' };
    },
    async getAppSettings() {
      return { ok: true, supported: false, settings: { closeToTray: true } };
    },
    async saveAppSettings(patch) {
      return { ok: true, supported: false, settings: { ...(patch || {}) } };
    },
    async getSyncConfig() {
      return {
        ok: false,
        config: { enabled: false, serverUrl: '', token: '', deviceName: '', autoSync: false, lastSyncAt: '' },
        error: '云端同步仅在桌面应用中可用'
      };
    },
    async saveSyncConfig() {
      return { ok: false, error: '云端同步仅在桌面应用中可用' };
    },
    async testSync() {
      return { ok: false, error: '云端同步仅在桌面应用中可用' };
    },
    async syncNow() {
      return { ok: false, error: '云端同步仅在桌面应用中可用' };
    },
    onSyncStatus() {},
    onSyncData() {},
    async exportDoc(payload) {
      if (payload.format === 'pdf') return { ok: false, error: 'PDF 导出仅在桌面应用中可用' };
      const ext = payload.format === 'md' ? 'md' : payload.format === 'doc' ? 'doc' : 'html';
      const content =
        payload.format === 'md'
          ? payload.markdown
          : `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(payload.title)}</title></head><body>${payload.bodyHtml || ''}</body></html>`;
      const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${payload.title || '文档'}.${ext}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      return { ok: true };
    },
    async assistantChat() {
      return { ok: false, error: 'AI 助理仅在桌面应用中可用' };
    },
    async assistantAbort() {
      return { ok: false };
    },
    async assistantTest() {
      return { ok: false, error: 'AI 助理仅在桌面应用中可用' };
    },
    onAssistantEvent() {},
    onReminder() {}
  };

  const api = window.workbench || localApi;

  function defaultAssistant() {
    return {
      provider: { baseUrl: 'https://api.openai.com/v1', apiKey: '', model: 'gpt-4o-mini', extraPrompt: '', apiStyle: 'openai' },
      memory: [],
      sessions: [],
      activeSessionId: null,
      pet: null
    };
  }

  function normalizeAssistant(raw) {
    const a = raw && typeof raw === 'object' ? raw : {};
    const p = a.provider && typeof a.provider === 'object' ? a.provider : {};
    const sessions = Array.isArray(a.sessions)
      ? a.sessions
          .filter((s) => s && typeof s === 'object' && s.id)
          .map((s) => ({
            id: String(s.id),
            title: String(s.title || '新对话').slice(0, 40),
            messages: Array.isArray(s.messages)
              ? s.messages
                  .filter((m) => m && (m.role === 'user' || m.role === 'assistant'))
                  .map((m) => ({
                    id: String(m.id || uid()),
                    role: m.role,
                    content: String(m.content || ''),
                    createdAt: m.createdAt || new Date().toISOString(),
                    tools: Array.isArray(m.tools) ? m.tools : []
                  }))
              : [],
            createdAt: s.createdAt || new Date().toISOString(),
            updatedAt: s.updatedAt || new Date().toISOString()
          }))
      : [];
    return {
      provider: {
        baseUrl: String(p.baseUrl || 'https://api.openai.com/v1'),
        apiKey: String(p.apiKey || ''),
        model: String(p.model || 'gpt-4o-mini'),
        extraPrompt: String(p.extraPrompt || ''),
        apiStyle: p.apiStyle === 'gemini' ? 'gemini' : 'openai'
      },
      memory: Array.isArray(a.memory)
        ? a.memory
            .filter((m) => m && m.text)
            .map((m) => ({ id: String(m.id || uid()), text: String(m.text), createdAt: m.createdAt || new Date().toISOString() }))
        : [],
      sessions,
      activeSessionId: sessions.some((s) => s.id === a.activeSessionId) ? a.activeSessionId : sessions[0]?.id || null,
      pet: a.pet && Number.isFinite(a.pet.x) && Number.isFinite(a.pet.y) ? { x: a.pet.x, y: a.pet.y } : null
    };
  }

  let data = {
    version: 1,
    theme: 'blue',
    todos: [],
    memos: [],
    docs: [],
    docCategories: [],
    reviews: [],
    notified: {},
    assistant: defaultAssistant(),
    syncMeta: emptySyncMeta()
  };
  let saveTimer = null;
  let aiBusy = false;
  let deferredPersist = false;

  const state = {
    page: 'calendar',
    view: { y: new Date().getFullYear(), m: new Date().getMonth() },
    selected: todayKey(),
    filter: 'all',
    query: '',
    pageIndex: 1,
    pageSize: 8,
    batchMode: false,
    batchSel: new Set(),
    docId: null,
    docMode: 'preview',
    docCategory: 'all',
    docQuery: '',
    docPage: 1,
    docPageSize: 6,
    docCollapsed: new Set(),
    docRenameId: null,
    ctxCatId: null,
    doneView: { y: new Date().getFullYear(), m: new Date().getMonth() },
    doneScope: 'week',
    doneAnchor: todayKey(),
    reportId: null
  };

  const PAGE_META = {
    calendar: ['日历', '点击日期即可添加待办，并查看当天完成情况'],
    todos: ['待办事项', '集中管理全部待办，支持筛选、搜索与分页'],
    completed: ['工作总结', '按日期记录每日完成情况，并按周期查看 AI 总结'],
    progress: ['完成度', '用数据了解你的完成情况与节奏'],
    docs: ['文档', '按分类整理文档，支持 Markdown、表格、图片与多格式导出']
  };

  function currentSnapshot() {
    return {
      version: 1,
      theme: data.theme || 'blue',
      todos: data.todos,
      memos: data.memos || [],
      docs: data.docs || [],
      docCategories: data.docCategories || [],
      reviews: data.reviews || [],
      notified: data.notified || {},
      assistant: data.assistant,
      syncMeta: data.syncMeta || emptySyncMeta()
    };
  }

  async function saveSnapshot() {
    try {
      if (isElectron) {
        const res = await api.save(currentSnapshot());
        if (res && res.ok === false) showToast('保存失败', res.error || '请检查磁盘权限');
      } else {
        await api.save(currentSnapshot());
      }
    } catch (err) {
      showToast('保存失败', String(err.message || err));
    }
  }

  function persist() {
    // AI 对话进行中先暂缓保存，避免用旧快照覆盖主进程里工具写入的数据
    if (aiBusy) {
      deferredPersist = true;
      return;
    }
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveSnapshot, 200);
  }

  async function flushPersist() {
    clearTimeout(saveTimer);
    await saveSnapshot();
  }

  /* ---------------- 业务判断 ---------------- */
  const BAR_COLORS = {
    blue: '#5b8ff9',
    orange: '#f59e4b',
    green: '#34b37e',
    purple: '#9b6cf2',
    pink: '#ef6a9b',
    teal: '#2bb8c4'
  };
  const BAR_COLOR_KEYS = Object.keys(BAR_COLORS);

  const hashText = (s) => {
    let h = 0;
    const text = String(s || '');
    for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) >>> 0;
    return h;
  };

  const todoColor = (t) =>
    t.color && BAR_COLORS[t.color] ? t.color : BAR_COLOR_KEYS[hashText(t.id || t.title || '') % BAR_COLOR_KEYS.length];
  const hasPeriod = (t) => !!(t.periodStart && t.periodEnd && t.periodStart <= t.periodEnd);
  const shortDate = (key) => {
    const parts = String(key || '').split('-').map(Number);
    return parts.length === 3 ? `${parts[1]}/${parts[2]}` : '';
  };
  const deadlineText = (dl) => {
    if (!dl) return '';
    const [d, tm] = String(dl).split('T');
    return `${shortDate(d)}${tm ? ' ' + tm : ''}`.trim();
  };

  const isOverdue = (t) => {
    if (t.done) return false;
    if (t.deadline) {
      const due = new Date(t.deadline.length === 16 ? `${t.deadline}:00` : t.deadline);
      if (!Number.isNaN(due.getTime())) return Date.now() > due.getTime();
    }
    const today = todayKey();
    if (t.date < today) return true;
    if (t.date === today && t.time) {
      const [h, m] = t.time.split(':').map(Number);
      const now = new Date();
      return now.getHours() * 60 + now.getMinutes() > h * 60 + m;
    }
    return false;
  };

  const todosOn = (key) => data.todos.filter((t) => t.date === key);

  function sortMemos(a, b) {
    return (
      String(a.time || '99:99').localeCompare(String(b.time || '99:99')) ||
      String(a.createdAt || '').localeCompare(String(b.createdAt || ''))
    );
  }

  const memosOn = (key) => (data.memos || []).filter((m) => m.date === key).sort(sortMemos);

  function memosInRange(scope, anchor) {
    const { start, end } = rangeFor(scope, anchor);
    return (data.memos || [])
      .filter((m) => m.date >= start && m.date <= end)
      .sort((a, b) => String(a.date).localeCompare(String(b.date)) || sortMemos(a, b));
  }

  function buildMemoExportRows(list) {
    return list.map((m, i) => ({
      序号: i + 1,
      日期: m.date,
      星期: WEEK_CN[parseKey(m.date).getDay()],
      时间: m.time || '',
      标题: m.title,
      内容: m.note || '',
      创建时间: m.createdAt ? String(m.createdAt).replace('T', ' ').slice(0, 16) : ''
    }));
  }

  const memoItemHtml = (m) => `
    <li class="memo-item" data-id="${escapeHtml(m.id)}">
      <div class="memo-main" data-act="edit">
        <div class="memo-title">${escapeHtml(m.title)}</div>
        ${m.note ? `<div class="memo-note">${escapeHtml(m.note)}</div>` : ''}
      </div>
      ${m.reminder && m.time ? '<span class="memo-remind" title="到点会提醒">提醒</span>' : ''}
      ${m.time ? `<span class="memo-time">${escapeHtml(m.time)}</span>` : ''}
      <button class="memo-del" data-act="delete" title="删除">×</button>
    </li>`;

  const fmtCnDate = (key) => {
    const d = parseKey(key);
    return `${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日`;
  };

  function rangeFor(scope, anchor) {
    const key = anchor || todayKey();
    const a = parseKey(key);
    if (scope === 'week') {
      const s = startOfWeek(a);
      const e = new Date(s.getFullYear(), s.getMonth(), s.getDate() + 6);
      return {
        start: dateKey(s),
        end: dateKey(e),
        label: `${fmtCnDate(dateKey(s))} – ${fmtCnDate(dateKey(e))}`
      };
    }
    if (scope === 'month') {
      const s = new Date(a.getFullYear(), a.getMonth(), 1);
      const e = new Date(a.getFullYear(), a.getMonth() + 1, 0);
      return {
        start: dateKey(s),
        end: dateKey(e),
        label: `${a.getFullYear()} 年 ${a.getMonth() + 1} 月`
      };
    }
    if (scope === 'year') {
      return { start: `${a.getFullYear()}-01-01`, end: `${a.getFullYear()}-12-31`, label: `${a.getFullYear()} 年` };
    }
    return { start: key, end: key, label: fmtCnDate(key) };
  }

  function todoSpan(t) {
    const start = t.periodStart || t.date || '';
    const candidates = [t.date, t.periodEnd, t.deadline ? t.deadline.slice(0, 10) : ''].filter(Boolean);
    const latest = candidates.sort().pop() || start;
    return { start, end: latest < start ? start : latest };
  }

  function todosInRange(scope, anchor) {
    const { start, end } = rangeFor(scope, anchor);
    return data.todos
      .filter((t) => {
        if (!t.date) return false;
        const span = todoSpan(t);
        return span.start <= end && span.end >= start;
      })
      .sort((a, b) => {
        const sa = todoSpan(a).start;
        const sb = todoSpan(b).start;
        if (sa !== sb) return sa.localeCompare(sb);
        return (a.time || '').localeCompare(b.time || '') || String(a.title).localeCompare(String(b.title), 'zh');
      });
  }

  function buildExportRows(list) {
    return list.map((t, index) => {
      const deadline = t.deadline ? String(t.deadline).replace('T', ' ') : '';
      const plan = `${t.date}${t.time ? ' ' + t.time : ''}`;
      const start = t.periodStart || plan;
      const end = t.periodEnd || deadline || plan;
      return {
        序号: index + 1,
        待办内容: t.title,
        状态: t.done ? '已完成' : isOverdue(t) ? '已逾期' : '未完成',
        优先级: priorityLabel[t.priority] || '中',
        开始时间: start,
        结束时间: end,
        截止时间: deadline,
        计划日期: t.date,
        提醒时间: t.time || '',
        备注: t.note || '',
        完成时间: t.doneAt ? String(t.doneAt).replace('T', ' ').slice(0, 16) : ''
      };
    });
  }

  const sortPending = (a, b) => {
    const ta = a.time || '99:99';
    const tb = b.time || '99:99';
    if (ta !== tb) return ta < tb ? -1 : 1;
    return (a.createdAt || '').localeCompare(b.createdAt || '');
  };

  const sortDone = (a, b) => (b.doneAt || '').localeCompare(a.doneAt || '');

  const doneToday = () => data.todos.filter((t) => t.done && t.doneAt && dateKey(new Date(t.doneAt)) === todayKey());

  const priorityLabel = { low: '低', medium: '中', high: '高' };
  const priorityColor = { low: '#b3bdd2', medium: '#4f6ef7', high: '#ef5350' };

  /* ---------------- 渲染：侧边栏 ---------------- */
  const CLOCK_KEYS = ['hour', 'minute', 'second'];
  let clockUnits = null;

  function clockUnitMap() {
    if (!clockUnits) {
      clockUnits = {};
      document.querySelectorAll('#miniClock .flip-unit').forEach((unit) => {
        clockUnits[unit.dataset.unit] = unit;
      });
    }
    return clockUnits;
  }

  function renderClock() {
    const now = new Date();
    const dateText = `${now.getFullYear()} 年 ${now.getMonth() + 1} 月 ${now.getDate()} 日`;
    const dateEl = $('#miniDateFull');
    if (dateEl && dateEl.textContent !== dateText) dateEl.textContent = dateText;

    const weekEl = $('#miniWeek');
    const weekText = WEEK_CN[now.getDay()];
    if (weekEl && weekEl.textContent !== weekText) weekEl.textContent = weekText;

    const values = {
      hour: pad(now.getHours()),
      minute: pad(now.getMinutes()),
      second: pad(now.getSeconds())
    };
    const units = clockUnitMap();

    for (const key of CLOCK_KEYS) {
      const unit = units[key];
      if (!unit) continue;
      const card = unit.querySelector('.flip-card');
      if (!card) continue;

      const next = values[key];
      const prev = unit.dataset.value;
      unit.dataset.value = next;

      if (!prev || prev === next) {
        card.textContent = next;
        continue;
      }

      card.textContent = next;
      const ghost = document.createElement('span');
      ghost.className = 'flip-ghost';
      ghost.textContent = prev;
      unit.appendChild(ghost);
      const remove = () => ghost.remove();
      ghost.addEventListener('animationend', remove, { once: true });
      setTimeout(remove, 700);
    }
  }

  const THEMES = ['blue', 'khaki', 'mint'];

  function applyTheme(theme) {
    const next = THEMES.includes(theme) ? theme : 'blue';
    document.documentElement.dataset.theme = next;
    document.querySelectorAll('#themeSwitch .theme-dot').forEach((dot) => {
      dot.classList.toggle('is-active', dot.dataset.theme === next);
    });
  }

  function renderSidebar() {
    renderClock();

    const pendingToday = todosOn(todayKey()).filter((t) => !t.done).length;
    const pendingAll = data.todos.filter((t) => !t.done).length;
    $('#navBadge').textContent = pendingToday;
    $('#navBadge').style.display = pendingAll ? '' : 'none';
    $('#statPending').textContent = pendingAll;
    $('#statDone').textContent = doneToday().length;
  }

  /* ---------------- 渲染：日历 ---------------- */
  function renderCalendar() {
    const { y, m } = state.view;
    $('#calMonth').textContent = `${y} 年 ${m + 1} 月`;

    const first = new Date(y, m, 1);
    const offset = (first.getDay() + 6) % 7;
    const start = new Date(y, m, 1 - offset);
    const today = todayKey();
    const html = [];
    const dayDates = [];
    const dayKeys = [];

    for (let i = 0; i < 42; i++) {
      const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
      dayDates.push(d);
      dayKeys.push(dateKey(d));
    }

    // 工作周期按周拆段并分配车道，避免同一周内长条重叠
    const segments = [];
    const laneEnds = Array.from({ length: 6 }, () => []);
    const cellLanes = {};

    for (const t of data.todos) {
      if (!hasPeriod(t)) continue;
      for (let row = 0; row < 6; row++) {
        const rowStart = dayDates[row * 7];
        const rowStartKey = dayKeys[row * 7];
        const rowEndKey = dayKeys[row * 7 + 6];
        const segStart = t.periodStart < rowStartKey ? rowStartKey : t.periodStart;
        const segEnd = t.periodEnd > rowEndKey ? rowEndKey : t.periodEnd;
        if (segStart > segEnd) continue;

        const col = Math.round((parseKey(segStart) - rowStart) / ONE_DAY);
        const span = Math.round((parseKey(segEnd) - parseKey(segStart)) / ONE_DAY) + 1;
        let lane = 0;
        while (laneEnds[row][lane] !== undefined && laneEnds[row][lane] >= col) lane++;
        if (lane > 2) continue;
        laneEnds[row][lane] = col + span - 1;

        segments.push({
          t,
          row,
          col,
          span,
          lane,
          roundStart: t.periodStart === segStart,
          roundEnd: t.periodEnd === segEnd
        });

        for (let c = col; c < col + span; c++) {
          const key = dayKeys[row * 7 + c];
          cellLanes[key] = Math.max(cellLanes[key] || 0, lane + 1);
        }
      }
    }

    const deadlineMap = {};
    for (const t of data.todos) {
      if (!t.deadline) continue;
      const key = t.deadline.slice(0, 10);
      if (!deadlineMap[key]) deadlineMap[key] = [];
      deadlineMap[key].push(t);
    }

    const memoCounts = {};
    for (const m of data.memos || []) {
      if (m && m.date) memoCounts[m.date] = (memoCounts[m.date] || 0) + 1;
    }

    for (let i = 0; i < 42; i++) {
      const d = dayDates[i];
      const key = dayKeys[i];
      const list = todosOn(key);
      const pending = list.filter((t) => !t.done);
      const overdue = pending.filter(isOverdue);

      const cls = ['cal-cell'];
      if (d.getMonth() !== m) cls.push('other');
      if (key === today) cls.push('today');
      if (key === state.selected) cls.push('selected');
      if (overdue.length) cls.push('has-overdue');

      // 有工作周期的待办用长条展示，避免和单元格文字重复
      const ordered = [...pending].sort(sortPending).concat([...list.filter((t) => t.done)].sort(sortDone)).filter((t) => !hasPeriod(t));
      const shown = ordered.slice(0, 2);
      const itemsHtml = shown
        .map(
          (t) =>
            `<span class="cell-item ${t.done ? 'done' : ''} ${t.priority === 'high' && !t.done ? 'high' : ''}" title="${escapeHtml(t.title)}">${escapeHtml(t.title)}</span>`
        )
        .join('');
      const more = ordered.length > 2 ? `<span class="cell-more">+${ordered.length - 2}</span>` : '';

      const lanes = cellLanes[key] || 0;
      const laneStyle = lanes ? ` style="--bar-lanes:${lanes}"` : '';
      const dls = deadlineMap[key] || [];
      const dl = dls.find((t) => !t.done) || dls[0];
      const dlFlag = dl
        ? `<span class="deadline-flag ${isOverdue(dl) ? 'is-overdue' : ''} ${dl.done ? 'is-done' : ''}" title="截止 ${escapeHtml(deadlineText(dl.deadline))}">截止</span>`
        : '';
      const memoCount = memoCounts[key] || 0;
      if (memoCount) cls.push('has-memo');
      const memoMark = memoCount
        ? `<span class="memo-mark" title="这天有 ${memoCount} 条备忘录"><i>✎</i>备忘录<b>${memoCount}</b></span>`
        : '';

      html.push(
        `<div class="${cls.join(' ')}" data-date="${key}"${laneStyle}>
           <div class="cal-num">${d.getDate()}</div>
           ${memoMark}
           ${dlFlag}
           <div class="cell-items">${itemsHtml}</div>
           ${more}
         </div>`
      );
    }

    const barsHtml = segments
      .map(({ t, row, col, span, lane, roundStart, roundEnd }) => {
        const color = BAR_COLORS[todoColor(t)];
        const title = escapeHtml(t.title);
        return `<div class="period-bar ${roundStart ? 'round-start' : ''} ${roundEnd ? 'round-end' : ''} ${t.done ? 'is-done' : ''}" style="--col:${col};--span:${span};--row:${row};--lane:${lane};--bar-color:${color}" data-id="${escapeHtml(t.id)}" title="${title} · ${t.periodStart} 至 ${t.periodEnd}"><i></i><span>${title}</span></div>`;
      })
      .join('');

    $('#calGrid').innerHTML = html.join('') + `<div class="period-layer">${barsHtml}</div>`;
    renderDayPanel();
  }

  /* ---------------- 渲染：日期详情 ---------------- */
  function renderDayPanel() {
    const key = state.selected;
    const date = parseKey(key);
    const isToday = key === todayKey();
    const list = todosOn(key);
    const pending = list.filter((t) => !t.done).sort(sortPending);
    const done = list.filter((t) => t.done).sort(sortDone);
    const rate = list.length ? Math.round((done.length / list.length) * 100) : 0;

    $('#dayTitle').textContent = `${date.getMonth() + 1} 月 ${date.getDate()} 日`;
    $('#daySub').textContent = `${WEEK_CN[date.getDay()]}${isToday ? ' · 今天' : ''} · 共 ${list.length} 项`;
    $('#dayRing').style.setProperty('--p', rate);
    $('#dayRingLabel').textContent = `${rate}%`;
    $('#dayProgressTitle').textContent = list.length
      ? done.length === list.length
        ? '这一天全部完成'
        : `还剩 ${pending.length} 项待完成`
      : '今天还没有安排';
    $('#dayProgressSub').textContent = list.length
      ? `已完成 ${done.length} / ${list.length}`
      : '完成的待办会显示在这里';

    const itemHtml = (t) => `
      <li class="todo-item ${t.done ? 'done' : ''}" data-id="${t.id}">
        <button class="check" data-act="toggle" title="${t.done ? '标记未完成' : '标记已完成'}">
          <svg viewBox="0 0 24 24"><path d="M4 12.5l5 5L20 6.5"/></svg>
        </button>
        <div class="todo-main">
          <div class="todo-title" data-act="edit">${escapeHtml(t.title)}</div>
          <div class="todo-meta">
            ${t.time ? `<span class="pill time">${t.time}</span>` : ''}
            ${t.deadline ? `<span class="pill deadline ${isOverdue(t) ? 'overdue' : ''}">截止 ${deadlineText(t.deadline)}</span>` : ''}
            ${hasPeriod(t) ? `<span class="pill period" style="--bar-color:${BAR_COLORS[todoColor(t)]}">周期 ${shortDate(t.periodStart)}–${shortDate(t.periodEnd)}</span>` : ''}
            ${t.priority !== 'medium' ? `<span class="pill ${t.priority}">${priorityLabel[t.priority]}优先</span>` : ''}
            ${isOverdue(t) ? '<span class="pill overdue">已逾期</span>' : ''}
            ${t.done && t.doneAt ? `<span class="pill ok">完成于 ${pad(new Date(t.doneAt).getHours())}:${pad(new Date(t.doneAt).getMinutes())}</span>` : ''}
          </div>
        </div>
        <button class="todo-del" data-act="delete" title="删除">×</button>
      </li>`;

    $('#dayPendingList').innerHTML = pending.map(itemHtml).join('');
    $('#dayDoneList').innerHTML = done.map(itemHtml).join('');
    $('#dayPendingCount').textContent = pending.length;
    $('#dayDoneCount').textContent = done.length;
    $('#dayPendingEmpty').style.display = pending.length ? 'none' : '';
    $('#dayDoneEmpty').style.display = done.length ? 'none' : '';

    const memos = memosOn(key);
    $('#dayMemoCount').textContent = memos.length;
    $('#dayMemoList').innerHTML = memos.map(memoItemHtml).join('');
    $('#dayMemoEmpty').style.display = memos.length ? 'none' : '';
  }

  /* ---------------- 渲染：待办页 ---------------- */
  let batchRows = [];

  function filteredTodos() {
    const today = todayKey();
    const weekStart = startOfWeek(new Date());
    const weekEnd = new Date(weekStart.getTime() + 6 * ONE_DAY);
    const q = state.query.trim().toLowerCase();

    let list = data.todos.slice();
    switch (state.filter) {
      case 'today':
        list = list.filter((t) => t.date === today);
        break;
      case 'week':
        list = list.filter((t) => {
          const d = parseKey(t.date);
          return d >= weekStart && d <= weekEnd;
        });
        break;
      case 'overdue':
        list = list.filter(isOverdue);
        break;
      case 'done':
        list = list.filter((t) => t.done);
        break;
      default:
        break;
    }
    if (q) list = list.filter((t) => t.title.toLowerCase().includes(q) || (t.note || '').toLowerCase().includes(q));

    if (state.filter === 'done') {
      list.sort(sortDone);
    } else {
      list.sort((a, b) => {
        if (a.done !== b.done) return a.done ? 1 : -1;
        if (a.date !== b.date) return a.date < b.date ? -1 : 1;
        return sortPending(a, b);
      });
    }
    return list;
  }

  function renderTodos() {
    const list = filteredTodos();
    const total = list.length;
    const pages = Math.max(1, Math.ceil(total / state.pageSize));
    if (state.pageIndex > pages) state.pageIndex = pages;
    if (state.pageIndex < 1) state.pageIndex = 1;
    const start = (state.pageIndex - 1) * state.pageSize;
    const rows = list.slice(start, start + state.pageSize);
    const today = todayKey();

    $('#todosList').innerHTML = rows
      .map((t) => {
        const d = parseKey(t.date);
        const dayLabel =
          t.date === today ? '今天' : t.date === dateKey(new Date(Date.now() + ONE_DAY)) ? '明天' : `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
        const st = t.done ? ['done', '已完成'] : isOverdue(t) ? ['overdue', '已逾期'] : ['pending', '待完成'];
        const picked = state.batchMode && state.batchSel.has(t.id);
        const checkHtml = state.batchMode
          ? t.done
            ? `<button class="check pick" disabled title="已完成"><svg viewBox="0 0 24 24"><path d="M4 12.5l5 5L20 6.5"/></svg></button>`
            : `<button class="check pick" data-act="select" title="${picked ? '取消选择' : '选择'}">
              <svg viewBox="0 0 24 24"><path d="M4 12.5l5 5L20 6.5"/></svg>
            </button>`
          : `<button class="check" data-act="toggle" title="${t.done ? '标记未完成' : '标记已完成'}">
              <svg viewBox="0 0 24 24"><path d="M4 12.5l5 5L20 6.5"/></svg>
            </button>`;
        return `<li class="todo-row ${t.done ? 'done' : ''} ${picked ? 'is-selected' : ''}" data-id="${t.id}">
          <div class="row-main">
            ${checkHtml}
            <i class="dot" style="background:${priorityColor[t.priority]}" title="${priorityLabel[t.priority]}优先级"></i>
            <div class="row-title-wrap">
              <span class="todo-title" data-act="edit">${escapeHtml(t.title)}</span>
              ${t.deadline || hasPeriod(t) ? `<span class="row-tags">
                ${t.deadline ? `<span class="pill deadline ${isOverdue(t) ? 'overdue' : ''}">截止 ${deadlineText(t.deadline)}</span>` : ''}
                ${hasPeriod(t) ? `<span class="pill period" style="--bar-color:${BAR_COLORS[todoColor(t)]}">周期 ${shortDate(t.periodStart)}–${shortDate(t.periodEnd)}</span>` : ''}
              </span>` : ''}
            </div>
          </div>
          <div class="row-date">${dayLabel}<small>${WEEK_CN[d.getDay()]}${t.time ? ' · ' + t.time : ''}</small></div>
          <div class="row-state"><span class="state ${st[0]}">${st[1]}</span></div>
          <button class="todo-del" data-act="delete" title="删除">×</button>
        </li>`;
      })
      .join('');
    batchRows = rows;
    $('#todosList').classList.toggle('is-batch', state.batchMode);
    renderBatchBar(list, rows);

    $('#todosEmpty').style.display = total ? 'none' : '';
    $('#pagerInfo').textContent = `共 ${total} 项 · 第 ${state.pageIndex} / ${pages} 页`;

    let pageButtons = '';
    const windowSize = 5;
    let from = Math.max(1, state.pageIndex - Math.floor(windowSize / 2));
    let to = Math.min(pages, from + windowSize - 1);
    from = Math.max(1, to - windowSize + 1);
    for (let i = from; i <= to; i++) {
      pageButtons += `<button class="page-num ${i === state.pageIndex ? 'is-active' : ''}" data-page-num="${i}">${i}</button>`;
    }
    $('#pagerPages').innerHTML = pages > 1 ? pageButtons : '';
    $('#pagerPrev').disabled = state.pageIndex <= 1;
    $('#pagerNext').disabled = state.pageIndex >= pages;
  }

  /* ---------------- 待办批量完成 ---------------- */
  function renderBatchBar(list, rows) {
    $('#batchBar').classList.toggle('hidden', !state.batchMode);
    $('#todosBatchBtn').classList.toggle('is-active', state.batchMode);
    if (!state.batchMode) return;
    const pageIds = rows.filter((t) => !t.done).map((t) => t.id);
    const pickable = list.filter((t) => !t.done);
    const allPage = pageIds.length > 0 && pageIds.every((id) => state.batchSel.has(id));
    const allFiltered = pickable.length > 0 && pickable.every((t) => state.batchSel.has(t.id));
    const picked = state.batchSel.size;
    $('#batchSelectPage').textContent = allPage ? '取消本页' : '全选本页';
    $('#batchSelectPage').disabled = pageIds.length === 0;
    $('#batchSelectAll').textContent = allFiltered ? '取消全部' : `全选全部 ${pickable.length} 项`;
    $('#batchSelectAll').disabled = pickable.length === 0;
    $('#batchCount').textContent = picked ? `已选 ${picked} 项` : '勾选要完成的待办';
    $('#batchComplete').textContent = picked ? `完成所选 ${picked} 项` : '完成所选';
    $('#batchComplete').disabled = picked === 0;
  }

  function setBatchMode(on) {
    state.batchMode = on;
    state.batchSel.clear();
    renderTodos();
  }

  function toggleBatchSelect(id) {
    const todo = data.todos.find((t) => t.id === id);
    if (!todo || todo.done) return;
    if (state.batchSel.has(id)) state.batchSel.delete(id);
    else state.batchSel.add(id);
    const row = document.querySelector(`#todosList .todo-row[data-id="${id}"]`);
    if (row) row.classList.toggle('is-selected', state.batchSel.has(id));
    renderBatchBar(filteredTodos(), batchRows);
  }

  function batchSelectPage() {
    const ids = batchRows.filter((t) => !t.done).map((t) => t.id);
    const all = ids.length > 0 && ids.every((id) => state.batchSel.has(id));
    ids.forEach((id) => (all ? state.batchSel.delete(id) : state.batchSel.add(id)));
    renderTodos();
  }

  function batchSelectAll() {
    const pickable = filteredTodos().filter((t) => !t.done);
    const all = pickable.length > 0 && pickable.every((t) => state.batchSel.has(t.id));
    if (all) state.batchSel.clear();
    else pickable.forEach((t) => state.batchSel.add(t.id));
    renderTodos();
  }

  function completeBatchSelected() {
    if (!state.batchSel.size) return;
    const now = new Date().toISOString();
    let count = 0;
    data.todos.forEach((t) => {
      if (!state.batchSel.has(t.id) || t.done) return;
      t.done = true;
      t.doneAt = now;
      delete data.notified?.[t.id];
      count += 1;
    });
    state.batchMode = false;
    state.batchSel.clear();
    if (!count) {
      renderTodos();
      showToast('所选待办均已完成');
      return;
    }
    persist();
    renderAll();
    showToast(`已完成 ${count} 项待办`);
  }

  /* ---------------- 导出 Excel ---------------- */
  const exportState = { scope: 'day', anchor: todayKey() };

  function openExportModal() {
    exportState.scope = 'day';
    exportState.anchor = todayKey();
    $('#exportDate').value = exportState.anchor;
    document.querySelectorAll('#exportScope button').forEach((b) => {
      b.classList.toggle('is-active', b.dataset.scope === 'day');
    });
    updateExportSummary();
    $('#exportModal').classList.remove('hidden');
  }

  function closeExportModal() {
    $('#exportModal').classList.add('hidden');
  }

  function updateExportSummary() {
    const { label } = rangeFor(exportState.scope, exportState.anchor);
    const list = todosInRange(exportState.scope, exportState.anchor);
    $('#exportSummary').innerHTML = `导出范围：<strong>${label}</strong><br>共 <strong>${list.length}</strong> 条待办`;
    $('#exportConfirm').disabled = list.length === 0;
  }

  async function submitExport() {
    const list = todosInRange(exportState.scope, exportState.anchor);
    if (!list.length) {
      showToast('没有可导出的待办');
      return;
    }
    const { start, end } = rangeFor(exportState.scope, exportState.anchor);
    const suffix =
      exportState.scope === 'day'
        ? exportState.anchor
        : exportState.scope === 'week'
          ? `${start}_至_${end}`
          : exportState.scope === 'month'
            ? start.slice(0, 7)
            : start.slice(0, 4);
    const fileName = `待办清单_${suffix}`;
    const rows = buildExportRows(list);
    const res = await api.exportTodosExcel({
      fileName,
      rows,
      header: Object.keys(rows[0]),
      colWidths: [6, 36, 10, 8, 20, 20, 18, 12, 10, 40, 18]
    });
    if (res?.ok) {
      closeExportModal();
      showToast('已导出 Excel', res.filePath || fileName);
    } else if (!res?.canceled) {
      showToast('导出失败', res?.error || '未知错误');
    }
  }

  /* ---------------- 导出日历备忘录 ---------------- */
  const memoExportState = { scope: 'day', anchor: todayKey() };

  function openMemoExportModal() {
    memoExportState.scope = 'day';
    memoExportState.anchor = state.selected || todayKey();
    $('#memoExportDate').value = memoExportState.anchor;
    document.querySelectorAll('#memoExportScope button').forEach((b) => {
      b.classList.toggle('is-active', b.dataset.scope === 'day');
    });
    updateMemoExportSummary();
    $('#memoExportModal').classList.remove('hidden');
  }

  function closeMemoExportModal() {
    $('#memoExportModal').classList.add('hidden');
  }

  function updateMemoExportSummary() {
    const { label } = rangeFor(memoExportState.scope, memoExportState.anchor);
    const list = memosInRange(memoExportState.scope, memoExportState.anchor);
    $('#memoExportSummary').innerHTML = `导出范围：<strong>${label}</strong><br>共 <strong>${list.length}</strong> 条备忘录`;
    $('#memoExportConfirm').disabled = list.length === 0;
  }

  async function submitMemoExport() {
    const list = memosInRange(memoExportState.scope, memoExportState.anchor);
    if (!list.length) {
      showToast('没有可导出的备忘录');
      return;
    }
    const { start, end } = rangeFor(memoExportState.scope, memoExportState.anchor);
    const suffix =
      memoExportState.scope === 'day'
        ? memoExportState.anchor
        : memoExportState.scope === 'week'
          ? `${start}_至_${end}`
          : memoExportState.scope === 'month'
            ? start.slice(0, 7)
            : start.slice(0, 4);
    const fileName = `日历备忘录_${suffix}`;
    const rows = buildMemoExportRows(list);
    const res = await api.exportMemosExcel({
      fileName,
      rows,
      header: Object.keys(rows[0]),
      colWidths: [6, 12, 8, 8, 32, 50, 18]
    });
    if (res?.ok) {
      closeMemoExportModal();
      showToast('已导出备忘录 Excel', res.filePath || fileName);
    } else if (!res?.canceled) {
      showToast('导出失败', res?.error || '未知错误');
    }
  }

  /* ---------------- 渲染：完成度 ---------------- */
  function renderProgress() {
    const today = todayKey();
    const month = today.slice(0, 7);
    const weekStart = startOfWeek(new Date());
    const weekEnd = new Date(weekStart.getTime() + 6 * ONE_DAY);

    const todayTodos = todosOn(today);
    const todayDone = todayTodos.filter((t) => t.done);
    const rate = todayTodos.length ? Math.round((todayDone.length / todayTodos.length) * 100) : 0;
    const pending = data.todos.filter((t) => !t.done);
    const overdue = pending.filter(isOverdue);

    $('#todayRing').style.setProperty('--p', rate);
    $('#todayRate').textContent = `${rate}%`;
    $('#heroTitle').textContent = `今天已完成 ${todayDone.length} 项`;
    $('#heroSub').textContent = todayTodos.length
      ? `今日共 ${todayTodos.length} 项待办，还有 ${todayTodos.length - todayDone.length} 项待完成`
      : '今天还没有待办，点击右上角“新建待办”开始安排';
    $('#tagPending').textContent = `未完成 ${pending.length}`;
    $('#tagOverdue').textContent = `逾期 ${overdue.length}`;
    $('#tagDone').textContent = `完成 ${data.todos.length - pending.length}`;

    const rateOf = (arr) => {
      const total = arr.length;
      const done = arr.filter((t) => t.done).length;
      return { total, done, rate: total ? Math.round((done / total) * 100) : 0 };
    };

    const week = rateOf(data.todos.filter((t) => {
      const d = parseKey(t.date);
      return d >= weekStart && d <= weekEnd;
    }));
    const monthStats = rateOf(data.todos.filter((t) => t.date.startsWith(month)));
    const all = rateOf(data.todos);

    const applyStat = (prefix, stats) => {
      $(`#${prefix}Rate`).textContent = `${stats.rate}%`;
      $(`#${prefix}Count`).textContent = `${stats.done} / ${stats.total}`;
      $(`#${prefix}Bar`).style.width = `${stats.rate}%`;
    };
    applyStat('week', week);
    applyStat('month', monthStats);
    applyStat('all', all);

    // 近 7 天完成情况
    const days = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const key = dateKey(d);
      const count = data.todos.filter((t) => t.done && t.doneAt && dateKey(new Date(t.doneAt)) === key).length;
      days.push({ d, key, count });
    }
    const max = Math.max(1, ...days.map((x) => x.count));
    $('#weekChart').innerHTML = days
      .map(
        (x) => `<div class="chart-col ${x.count ? '' : 'is-empty'}">
          <span class="chart-value">${x.count || ''}</span>
          <div class="chart-bar-wrap"><div class="chart-bar" style="height:${Math.max(x.count ? 8 : 3, (x.count / max) * 100)}%"></div></div>
          <span class="chart-label">${WEEK_CN[x.d.getDay()].slice(1)}</span>
        </div>`
      )
      .join('');

    const doneList = doneToday();
    $('#todayDoneCount').textContent = `${doneList.length} 项`;
    $('#todayDoneList').innerHTML = doneList
      .map((t) => `<li class="mini-item"><span>${escapeHtml(t.title)}</span></li>`)
      .join('');
    $('#todayDoneEmpty').style.display = doneList.length ? 'none' : '';
  }

  /* ---------------- 渲染：工作总结 ---------------- */
  const REVIEW_LABEL = { day: '日报', week: '周报', month: '月报', year: '年报' };

  function reviewRange(r) {
    const start = r.start || String(r.createdAt || '').slice(0, 10);
    const end = r.end || start;
    return { start, end: end < start ? start : end };
  }

  function doneKeyOf(t) {
    if (!t.done || !t.doneAt) return '';
    const d = new Date(t.doneAt);
    return Number.isNaN(d.getTime()) ? '' : dateKey(d);
  }

  function completedList(scope, anchor) {
    const { start, end } = rangeFor(scope, anchor);
    return data.todos
      .filter((t) => {
        const key = doneKeyOf(t);
        return key && key >= start && key <= end;
      })
      .sort((a, b) => String(b.doneAt || '').localeCompare(String(a.doneAt || '')));
  }

  function reviewsInRange(scope, anchor) {
    const { start, end } = rangeFor(scope, anchor);
    return (data.reviews || [])
      .filter((r) => {
        const span = reviewRange(r);
        return span.start <= end && span.end >= start;
      })
      .sort(
        (a, b) =>
          String(b.end || '').localeCompare(String(a.end || '')) ||
          String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
      );
  }

  function renderDoneCalendar() {
    const { y, m } = state.doneView;
    $('#doneCalMonth').textContent = `${y} 年 ${m + 1} 月`;

    const first = new Date(y, m, 1);
    const offset = (first.getDay() + 6) % 7;
    const start = new Date(y, m, 1 - offset);
    const today = todayKey();

    const counts = {};
    for (const t of data.todos) {
      const key = doneKeyOf(t);
      if (key) counts[key] = (counts[key] || 0) + 1;
    }

    const html = [];
    for (let i = 0; i < 42; i++) {
      const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
      const key = dateKey(d);
      const count = counts[key] || 0;
      const cls = ['cal-cell', 'done-cell'];
      if (d.getMonth() !== m) cls.push('other');
      if (key === today) cls.push('today');
      if (key === state.doneAnchor) cls.push('selected');
      if (count) cls.push('has-done');
      html.push(`<div class="${cls.join(' ')}" data-date="${key}">
        <div class="cal-num">${d.getDate()}</div>
        ${count ? `<span class="done-count">✓ ${count}</span>` : ''}
      </div>`);
    }
    $('#doneCalGrid').innerHTML = html.join('');
  }

  function reportItemHtml(r) {
    const span = reviewRange(r);
    const preview = String(r.content || '')
      .replace(/[#>*`|_-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80);
    return `<li class="report-item ${r.id === state.reportId ? 'is-active' : ''}" data-report-id="${escapeHtml(r.id)}">
      <div class="report-head">
        <span class="report-title">${escapeHtml(r.title || '周期总结')}</span>
        <span class="report-tag">${REVIEW_LABEL[r.period] || '总结'}</span>
      </div>
      <div class="report-period">${escapeHtml(span.start)} – ${escapeHtml(span.end)}</div>
      ${preview ? `<div class="report-preview">${escapeHtml(preview)}</div>` : ''}
    </li>`;
  }

  function renderCompleted() {
    renderDoneCalendar();

    const scope = state.doneScope;
    const { label } = rangeFor(scope, state.doneAnchor);
    $('#donePeriodLabel').textContent = label;
    $('#doneScope')
      .querySelectorAll('button[data-scope]')
      .forEach((b) => b.classList.toggle('is-active', b.dataset.scope === scope));

    const list = completedList(scope, state.doneAnchor);
    const days = new Set(list.map(doneKeyOf)).size;
    const reports = reviewsInRange(scope, state.doneAnchor);

    $('#doneTotal').textContent = list.length;
    $('#doneDays').textContent = days;
    $('#doneReportTotal').textContent = reports.length;
    $('#doneListCount').textContent = `${list.length} 项`;
    $('#reportCount').textContent = `${reports.length} 篇`;

    $('#doneList').innerHTML = list
      .map((t) => {
        const d = new Date(t.doneAt);
        return `<li class="done-item" data-id="${escapeHtml(t.id)}">
          <span class="done-check">✓</span>
          <div class="done-item-main">
            <div class="done-item-title">${escapeHtml(t.title)}</div>
            <div class="done-item-meta">
              <span class="pill ok">${shortDate(doneKeyOf(t))} 周${WEEK_CN[d.getDay()]} ${pad(d.getHours())}:${pad(d.getMinutes())}</span>
              ${t.note ? `<span>${escapeHtml(t.note.slice(0, 40))}</span>` : ''}
            </div>
          </div>
        </li>`;
      })
      .join('');
    $('#doneEmpty').style.display = list.length ? 'none' : '';

    $('#reportList').innerHTML = reports.map(reportItemHtml).join('');
    $('#reportEmpty').style.display = reports.length ? 'none' : '';
  }

  function openReport(id) {
    const r = (data.reviews || []).find((x) => x.id === id);
    if (!r) return;
    const span = reviewRange(r);
    state.reportId = id;
    $('#reportTitle').textContent = r.title || '周期总结';
    $('#reportMeta').textContent = `${REVIEW_LABEL[r.period] || '总结'} · ${span.start} – ${span.end}${
      r.createdAt ? ` · 生成于 ${String(r.createdAt).replace('T', ' ').slice(0, 16)}` : ''
    }`;
    $('#reportBody').innerHTML = mdToHtml(r.content || '');
    $('#reportModal').classList.remove('hidden');
    renderCompleted();
  }

  function closeReport() {
    $('#reportModal').classList.add('hidden');
    state.reportId = null;
    renderCompleted();
  }

  function deleteReport() {
    const r = (data.reviews || []).find((x) => x.id === state.reportId);
    if (!r) return;
    if (!window.confirm(`删除总结「${r.title || '周期总结'}」？`)) return;
    data.reviews = (data.reviews || []).filter((x) => x.id !== r.id);
    closeReport();
    persist();
    showToast('已删除总结', r.title || '');
  }

  function reportToDoc() {
    const r = (data.reviews || []).find((x) => x.id === state.reportId);
    if (!r) return;
    const span = reviewRange(r);
    const now = new Date().toISOString();
    const title = `${r.title || REVIEW_LABEL[r.period] || '周期总结'}（${span.start} 至 ${span.end}）`.slice(0, 120);
    const doc = {
      id: uid(),
      title,
      content: `# ${r.title || '周期总结'}\n\n> ${span.start} 至 ${span.end}\n\n${r.content || ''}`,
      categoryId: null,
      createdAt: now,
      updatedAt: now
    };
    data.docs.push(doc);
    $('#reportModal').classList.add('hidden');
    state.reportId = null;
    state.docId = doc.id;
    state.docPage = 1;
    state.docMode = 'preview';
    const searchEl = $('#docSearch');
    if (searchEl) searchEl.value = '';
    persist();
    switchPage('docs');
    renderDocs();
    showToast('已转为文档', `${doc.title} · 预览`);
  }

  function shiftDonePeriod(delta) {
    const d = parseKey(state.doneAnchor);
    const scope = state.doneScope;
    if (scope === 'day') d.setDate(d.getDate() + delta);
    else if (scope === 'week') d.setDate(d.getDate() + delta * 7);
    else if (scope === 'month') {
      d.setDate(1);
      d.setMonth(d.getMonth() + delta);
    } else {
      d.setDate(1);
      d.setMonth(0);
      d.setFullYear(d.getFullYear() + delta);
    }
    state.doneAnchor = dateKey(d);
    state.doneView = { y: d.getFullYear(), m: d.getMonth() };
    renderCompleted();
  }

  function shiftDoneMonth(delta) {
    const d = new Date(state.doneView.y, state.doneView.m + delta, 1);
    state.doneView = { y: d.getFullYear(), m: d.getMonth() };
    renderDoneCalendar();
  }

  function doneReportPrompt() {
    const scope = state.doneScope;
    const { start, end, label } = rangeFor(scope, state.doneAnchor);
    const list = completedList(scope, state.doneAnchor);
    const body = list.length
      ? list.map((t) => `- ${doneKeyOf(t)} ${t.title}${t.note ? `（${t.note.slice(0, 30)}）` : ''}`).join('\n')
      : '-（这个周期没有完成事项）';
    return [
      `请根据我的已完成事项，生成一份${REVIEW_LABEL[scope]}。`,
      `周期：${label}（${start} 至 ${end}）`,
      `本期已完成 ${list.length} 项：`,
      body,
      '',
      `请先用 create_review 工具把总结写入「工作总结」的报告库，参数 period=${scope}、start=${start}、end=${end}、title 简洁明确；`,
      '正文用 Markdown，包含：本期概览、主要成果、节奏观察、下一步建议。不要编造没有记录的事情。'
    ].join('\n');
  }

  /* ---------------- 总渲染 ---------------- */
  function renderAll() {
    renderSidebar();
    renderCalendar();
    renderTodos();
    renderCompleted();
    renderProgress();
  }

  /* ---------------- Markdown ---------------- */
  const safeUrl = (url) => {
    const u = String(url).trim();
    if (/^(https?:|appimg:|data:image\/|mailto:)/i.test(u)) return u;
    if (/^[./#]/.test(u)) return u;
    return '#';
  };

  function inlineMd(text) {
    let s = escapeHtml(text);
    s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
    s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_m, alt, url) => `<img src="${safeUrl(url)}" alt="${alt}">`);
    s = s.replace(
      /\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g,
      (_m, label, url) => `<a href="${safeUrl(url)}" target="_blank" rel="noreferrer">${label}</a>`
    );
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/__([^_]+)__/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    s = s.replace(/(^|[^_\w])_([^_\n]+)_/g, '$1<em>$2</em>');
    s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
    return s;
  }

  function mdToHtml(src) {
    const lines = String(src || '').replace(/\r\n?/g, '\n').split('\n');
    const out = [];
    let para = [];
    const flush = () => {
      if (para.length) {
        out.push(`<p>${para.join('<br>')}</p>`);
        para = [];
      }
    };
    const tableSep = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
    const listItem = /^\s{0,3}([-*+]|\d+\.)\s+/;
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];
      if (/^\s*```/.test(line)) {
        flush();
        const lang = line.replace(/^\s*```/, '').trim();
        const buf = [];
        i++;
        while (i < lines.length && !/^\s*```/.test(lines[i])) buf.push(lines[i++]);
        i++;
        out.push(`<pre><code${lang ? ` class="lang-${escapeHtml(lang)}"` : ''}>${escapeHtml(buf.join('\n'))}</code></pre>`);
        continue;
      }
      if (!line.trim()) {
        flush();
        i++;
        continue;
      }
      const h = line.match(/^(#{1,6})\s+(.*)$/);
      if (h) {
        flush();
        const lv = h[1].length;
        out.push(`<h${lv}>${inlineMd(h[2])}</h${lv}>`);
        i++;
        continue;
      }
      if (/^\s{0,3}((\-\s*){3,}|(\*\s*){3,}|(_\s*){3,})$/.test(line)) {
        flush();
        out.push('<hr>');
        i++;
        continue;
      }
      if (/^\s*>/.test(line)) {
        flush();
        const buf = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) {
          buf.push(lines[i].replace(/^\s*>\s?/, ''));
          i++;
        }
        out.push(`<blockquote>${mdToHtml(buf.join('\n'))}</blockquote>`);
        continue;
      }
      if (line.includes('|') && i + 1 < lines.length && tableSep.test(lines[i + 1])) {
        flush();
        const cells = (l) => l.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map((c) => c.trim());
        const header = cells(line);
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
          rows.push(cells(lines[i]));
          i++;
        }
        out.push(
          `<div class="md-table-wrap"><table><thead><tr>${header
            .map((c) => `<th>${inlineMd(c)}</th>`)
            .join('')}</tr></thead><tbody>${rows
            .map((r) => `<tr>${header.map((_h, idx) => `<td>${inlineMd(r[idx] || '')}</td>`).join('')}</tr>`)
            .join('')}</tbody></table></div>`
        );
        continue;
      }
      if (listItem.test(line)) {
        flush();
        const ordered = /^\s{0,3}\d+\.\s+/.test(line);
        const items = [];
        while (i < lines.length && listItem.test(lines[i])) {
          const m = lines[i].match(/^\s{0,3}(?:[-*+]|\d+\.)\s+(.*)$/);
          let text = m[1];
          i++;
          while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !listItem.test(lines[i])) {
            text += ' ' + lines[i].trim();
            i++;
          }
          items.push(`<li>${inlineMd(text)}</li>`);
        }
        out.push(ordered ? `<ol>${items.join('')}</ol>` : `<ul>${items.join('')}</ul>`);
        continue;
      }
      para.push(inlineMd(line));
      i++;
    }
    flush();
    return out.join('\n');
  }

  /* ---------------- 文档 ---------------- */
  const docs = () => data.docs || [];
  const docCategories = () => (data.docCategories || []).map((c) => ({ ...c, parentId: c.parentId || null }));
  const currentDoc = () => docs().find((d) => d.id === state.docId) || null;

  const categoryName = (id) => {
    if (!id) return '未分类';
    const c = docCategories().find((x) => x.id === id);
    return c ? c.name : '未分类';
  };

  /* —— 树形辅助 —— */
  function buildCategoryTree() {
    const cats = docCategories();
    const byId = new Map(cats.map((c) => [c.id, c]));
    const children = new Map(); // parentId → [cat, ...]
    for (const c of cats) {
      const key = c.parentId || '__root__';
      if (!children.has(key)) children.set(key, []);
      children.get(key).push(c);
    }
    // 排序：按 name
    for (const arr of children.values()) arr.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    const roots = children.get('__root__') || [];
    return { byId, children, roots };
  }

  function subCategoryIds(tree, catId) {
    // 返回 catId 及其所有后代的 id 集合
    const ids = new Set([catId]);
    const walk = (id) => {
      const subs = tree.children.get(id) || [];
      for (const s of subs) { ids.add(s.id); walk(s.id); }
    };
    walk(catId);
    return ids;
  }

  function docCountFor(tree, catId) {
    const ids = subCategoryIds(tree, catId);
    return docs().filter((d) => ids.has(d.categoryId)).length;
  }

  function docCountDirect(catId) {
    return docs().filter((d) => d.categoryId === catId).length;
  }

  /* 完整路径名（用于编辑器下拉） */
  function categoryFullName(id, tree) {
    const c = tree.byId.get(id);
    if (!c) return '未分类';
    const parts = [c.name];
    let cur = c;
    while (cur.parentId) {
      cur = tree.byId.get(cur.parentId);
      if (!cur) break;
      parts.unshift(cur.name);
    }
    return parts.join(' / ');
  }

  let previewTimer = null;
  let docSaveTimer = null;

  function markDocDirty() {
    $('#docSaveState').textContent = '保存中…';
    clearTimeout(docSaveTimer);
    docSaveTimer = setTimeout(() => {
      $('#docSaveState').textContent = '已保存';
    }, 700);
  }

  function renderDocs() {
    renderDocList();
    renderDocEditor();
  }

  /* 搜索高亮 */
  function highlightHtml(text, q) {
    const raw = String(text || '');
    if (!q) return escapeHtml(raw);
    const lower = raw.toLowerCase();
    const ql = q.toLowerCase();
    let out = '';
    let i = 0;
    while (i < raw.length) {
      const at = lower.indexOf(ql, i);
      if (at < 0) {
        out += escapeHtml(raw.slice(i));
        break;
      }
      out += escapeHtml(raw.slice(i, at)) + '<mark>' + escapeHtml(raw.slice(at, at + q.length)) + '</mark>';
      i = at + q.length;
    }
    return out;
  }

  function countMatches(text, q) {
    if (!q) return 0;
    const lower = String(text || '').toLowerCase();
    const ql = q.toLowerCase();
    let count = 0;
    let i = 0;
    while (i <= lower.length) {
      const at = lower.indexOf(ql, i);
      if (at < 0) break;
      count++;
      i = at + ql.length;
    }
    return count;
  }

  function snippetOf(text, q, len = 64) {
    const raw = String(text || '').replace(/[#>*`|\n\r]+/g, ' ').replace(/\s+/g, ' ').trim();
    const at = raw.toLowerCase().indexOf(q.toLowerCase());
    if (at < 0) return '';
    const start = Math.max(0, at - 16);
    const seg = raw.slice(start, start + len);
    return (start > 0 ? '…' : '') + seg + (start + len < raw.length ? '…' : '');
  }

  function renderDocList() {
    const all = docs();
    const q = state.docQuery.trim().toLowerCase();

    // 搜索模式：扁平列表 + 分页
    if (q) {
      const tree = buildCategoryTree();
      let list = all.filter((d) => (d.title || '').toLowerCase().includes(q) || (d.content || '').toLowerCase().includes(q));
      list.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));

      const pages = Math.max(1, Math.ceil(list.length / state.docPageSize));
      if (state.docPage > pages) state.docPage = pages;
      if (state.docPage < 1) state.docPage = 1;
      const start = (state.docPage - 1) * state.docPageSize;
      const rows = list.slice(start, start + state.docPageSize);

      $('#docTree').classList.add('hidden');
      $('#docFlat').classList.remove('hidden');
      $('#docPager').classList.remove('hidden');
      $('#docEmpty').style.display = list.length ? 'none' : '';

      $('#docList').innerHTML = rows
        .map((d) => {
          const t = d.updatedAt ? new Date(d.updatedAt) : new Date();
          const time = `${pad(t.getMonth() + 1)}-${pad(t.getDate())} ${pad(t.getHours())}:${pad(t.getMinutes())}`;
          const hits = countMatches(d.title, q) + countMatches(d.content, q);
          const snip = snippetOf(d.content, q);
          const meta = `${hits ? `${hits} 处匹配 · ` : ''}${time}`;
          return `<li class="doc-item ${d.id === state.docId ? 'is-active' : ''}" data-doc="${d.id}">
            <div class="doc-item-title">${highlightHtml(d.title || '未命名文档', q)}</div>
            <div class="doc-item-meta"><span>${escapeHtml(categoryFullName(d.categoryId, tree))}</span><span>${meta}</span></div>
            ${snip ? `<div class="doc-snippet">${highlightHtml(snip, q)}</div>` : ''}
          </li>`;
        })
        .join('');
      $('#docPageInfo').textContent = `${state.docPage} / ${pages}`;
      $('#docPrev').disabled = state.docPage <= 1;
      $('#docNext').disabled = state.docPage >= pages;
      return;
    }

    // 树形模式
    $('#docTree').classList.remove('hidden');
    $('#docFlat').classList.add('hidden');
    $('#docPager').classList.add('hidden');

    const tree = buildCategoryTree();
    const html = renderTreeNodes(tree);
    $('#docTree').innerHTML = html;
    $('#docEmpty').style.display = ''; // tree 内部会处理空态
  }

  /* —— 树形渲染 —— */
  function renderTreeNodes(tree) {
    const all = docs();
    const hasUncategorized = all.some((d) => !d.categoryId);
    const totalCats = docCategories().length;

    if (totalCats === 0 && !hasUncategorized && all.length === 0) {
      return '';
    }

    const parts = [];

    // 虚拟根：全部
    const allCount = all.length;
    parts.push(renderVirtualGroup('__all__', '全部文档', allCount, tree.roots));

    // 顶级分类递归
    for (const cat of tree.roots) {
      parts.push(renderCatNode(cat, tree, 0));
    }

    // 未分类（如有）
    if (hasUncategorized) {
      const noneCount = all.filter((d) => !d.categoryId).length;
      parts.push(renderVirtualGroup('__none__', '未分类', noneCount, []));
      // 未分类文档
      for (const d of all.filter((d) => !d.categoryId).sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))) {
        parts.push(renderDocNode(d, 0));
      }
    }

    return `<div class="tree-group">${parts.join('')}</div>`;
  }

  function renderVirtualGroup(virtualId, label, count, children) {
    const isActive = state.docCategory === virtualId;
    const hasChildren = count > 0 || children.length > 0;
    const isCollapsed = state.docCollapsed.has(virtualId);
    const expandClass = !hasChildren ? 'empty' : isCollapsed ? 'collapsed' : '';
    const showChildren = hasChildren && !isCollapsed;

    let rows = '';
    if (virtualId === '__all__') {
      // 全部 — 不展开子节点（它们各自独立显示）
    } else if (virtualId === '__none__') {
      // 未分类 — 单独处理
    } else if (showChildren && children.length) {
      rows = children.map((d) => renderDocNode(d, 1)).join('');
    }

    return `
      <div class="tree-node" data-node="${virtualId}" data-kind="virtual">
        <div class="tree-cat-row tree-virtual ${isActive ? 'is-active' : ''}" data-cat="${virtualId}">
          <span class="tree-expand ${expandClass}" data-expand="${virtualId}" title="展开/折叠">▶</span>
          <span class="tree-folder is-open" data-folder="${virtualId}">📁</span>
          <span class="tree-cat-name">${escapeHtml(label)}</span>
          <span class="tree-cat-count">${count}</span>
        </div>
        ${showChildren && rows ? `<div class="tree-children">${rows}</div>` : ''}
      </div>`;
  }

  function renderCatNode(cat, tree, depth) {
    const subs = tree.children.get(cat.id) || [];
    const directDocs = docs().filter((d) => d.categoryId === cat.id).sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
    const total = docCountFor(tree, cat.id);
    const hasChildren = subs.length > 0 || directDocs.length > 0;
    const isCollapsed = state.docCollapsed.has(cat.id);
    const expandClass = !hasChildren ? 'empty' : isCollapsed ? 'collapsed' : '';
    const isActive = state.docCategory === cat.id;
    const isOpen = hasChildren && !isCollapsed;

    const childHtml = [];
    if (isOpen) {
      for (const d of directDocs) childHtml.push(renderDocNode(d, depth + 1));
      for (const sub of subs) childHtml.push(renderCatNode(sub, tree, depth + 1));
    }

    return `
      <div class="tree-node" data-node="${cat.id}" data-kind="category">
        <div class="tree-cat-row ${isActive ? 'is-active' : ''}" data-cat="${cat.id}">
          <span class="tree-expand ${expandClass}" data-expand="${cat.id}" title="展开/折叠">▶</span>
          <span class="tree-folder ${isOpen ? 'is-open' : ''}">${isOpen ? '📂' : '📁'}</span>
          <span class="tree-cat-name">${escapeHtml(cat.name)}</span>
          <span class="tree-cat-count">${total}</span>
          <span class="tree-cat-actions">
            <button data-subcat="${cat.id}" title="子分类">＋</button>
            <button data-cat-rename="${cat.id}" title="重命名">✎</button>
          </span>
        </div>
        ${isOpen && childHtml.length ? `<div class="tree-children">${childHtml.join('')}</div>` : ''}
      </div>`;
  }

  function renderDocNode(d, depth) {
    const isActive = d.id === state.docId;
    return `<div class="tree-doc-row ${isActive ? 'is-active' : ''}" data-doc="${d.id}" style="padding-left:${14 + depth * 14}px">
      <span class="tree-doc-icon">📄</span>
      <span class="tree-doc-title">${escapeHtml(d.title || '未命名文档')}</span>
    </div>`;
  }

  function applyDocMode() {
    const body = $('#docBody');
    body.className = `doc-body mode-${state.docMode}`;
    document.querySelectorAll('#docMode button').forEach((b) => b.classList.toggle('is-active', b.dataset.mode === state.docMode));
    $('#mdToolbar').style.display = state.docMode === 'preview' ? 'none' : '';
  }

  function updatePreview() {
    const doc = currentDoc();
    $('#mdPreview').innerHTML = doc ? mdToHtml(doc.content) : '';
  }

  function updateDocMeta() {
    const doc = currentDoc();
    if (!doc) return;
    const text = (doc.content || '').trim();
    $('#docWordCount').textContent = `${text ? text.replace(/\s/g, '').length : 0} 字`;
  }

  function renderDocEditor() {
    const doc = currentDoc();
    if (!doc) {
      $('#docEditorEmpty').classList.remove('hidden');
      $('#docEditorInner').classList.add('hidden');
      return;
    }
    $('#docEditorEmpty').classList.add('hidden');
    $('#docEditorInner').classList.remove('hidden');

    if (document.activeElement !== $('#docTitle')) $('#docTitle').value = doc.title || '';
    const tree = buildCategoryTree();
    const catSel = $('#docCategory');
    const optGroups = renderCatSelectOptions(tree, doc.categoryId);
    catSel.innerHTML = optGroups;
    if (document.activeElement !== $('#mdSource')) $('#mdSource').value = doc.content || '';
    applyDocMode();
    updatePreview();
    updateDocMeta();
    $('#docSaveState').textContent = '已保存';
  }

  /* 编辑器分类下拉：按层级缩进显示 */
  function renderCatSelectOptions(tree, currentId) {
    const opts = [`<option value="">未分类</option>`];
    const walk = (cats, depth) => {
      for (const c of cats) {
        const indent = '\u00A0\u00A0'.repeat(depth);
        const selected = c.id === currentId ? ' selected' : '';
        opts.push(`<option value="${c.id}"${selected}>${indent}${escapeHtml(c.name)}</option>`);
        const subs = tree.children.get(c.id) || [];
        walk(subs, depth + 1);
      }
    };
    walk(tree.roots, 0);
    return opts.join('');
  }

  function selectDoc(id) {
    state.docId = id;
    renderDocList();
    renderDocEditor();
  }

  function newDoc() {
    const cat = state.docCategory !== 'all' && state.docCategory !== 'none' && !state.docCategory.startsWith('__')
      ? state.docCategory
      : null;
    const now = new Date().toISOString();
    const doc = { id: uid(), title: '未命名文档', content: '', categoryId: cat, createdAt: now, updatedAt: now };
    data.docs.push(doc);
    state.docId = doc.id;
    state.docPage = 1;
    state.docQuery = '';
    $('#docSearch').value = '';
    persist();
    renderDocs();
    setTimeout(() => {
      $('#docTitle').focus();
      $('#docTitle').select();
    }, 30);
  }

  function deleteDoc() {
    const doc = currentDoc();
    if (!doc) return;
    if (!window.confirm(`删除文档「${doc.title || '未命名文档'}」？`)) return;
    data.docs = docs().filter((d) => d.id !== doc.id);
    state.docId = null;
    persist();
    renderDocs();
  }

  function addCategory(name, parentId) {
    const n = String(name || '').trim();
    if (!n) return null;
    const cat = { id: uid(), name: n.slice(0, 20), parentId: parentId || null };
    data.docCategories.push(cat);
    state.docCategory = cat.id;
    // 展开父级
    if (parentId) state.docCollapsed.delete(parentId);
    persist();
    renderDocs();
    return cat;
  }

  function renameCategory(id, newName) {
    const cat = data.docCategories.find((c) => c.id === id);
    if (!cat) return;
    const n = String(newName || '').trim();
    if (!n) return;
    cat.name = n.slice(0, 20);
    persist();
    renderDocs();
  }

  function deleteCategory(id) {
    const cat = docCategories().find((c) => c.id === id);
    if (!cat) return;
    const tree = buildCategoryTree();
    const total = docCountFor(tree, id);
    const subs = tree.children.get(id) || [];
    const hasSubs = subs.length > 0;
    const msg = hasSubs
      ? `删除分类「${cat.name}」及其 ${subs.length} 个子分类？该分类下的 ${total} 篇文档和子分类都会变为未分类。`
      : `删除分类「${cat.name}」？该分类下的文档会变为未分类。`;
    if (!window.confirm(msg)) return;

    // 收集所有后代分类 id
    const toRemove = subCategoryIds(tree, id);
    data.docCategories = docCategories().filter((c) => !toRemove.has(c.id));
    for (const d of docs()) if (toRemove.has(d.categoryId)) d.categoryId = null;
    if (state.docCategory === id || toRemove.has(state.docCategory)) state.docCategory = 'all';
    persist();
    renderDocs();
  }

  function onDocInput() {
    const doc = currentDoc();
    if (!doc) return;
    doc.content = $('#mdSource').value;
    doc.updatedAt = new Date().toISOString();
    persist();
    clearTimeout(previewTimer);
    previewTimer = setTimeout(updatePreview, 120);
    updateDocMeta();
    markDocDirty();
  }

  /* 编辑器插入工具 */
  function insertText(text) {
    const ta = $('#mdSource');
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    ta.value = ta.value.slice(0, start) + text + ta.value.slice(end);
    ta.focus();
    ta.selectionStart = ta.selectionEnd = start + text.length;
    onDocInput();
  }

  function wrapSelection(before, after, placeholder) {
    const ta = $('#mdSource');
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    const sel = ta.value.slice(start, end) || placeholder;
    ta.value = ta.value.slice(0, start) + before + sel + after + ta.value.slice(end);
    ta.focus();
    ta.selectionStart = start + before.length;
    ta.selectionEnd = start + before.length + sel.length;
    onDocInput();
  }

  function prefixLine(prefix, placeholder) {
    const ta = $('#mdSource');
    const start = ta.selectionStart;
    const lineStart = ta.value.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
    const lineEnd = ta.value.indexOf('\n', start);
    const end = lineEnd === -1 ? ta.value.length : lineEnd;
    const original = ta.value.slice(lineStart, end);
    const line = original.trim() ? original : placeholder;
    ta.value = ta.value.slice(0, lineStart) + prefix + line + ta.value.slice(end);
    ta.focus();
    ta.selectionStart = lineStart + prefix.length;
    ta.selectionEnd = lineStart + prefix.length + line.length;
    onDocInput();
  }

  function insertTable(rows, cols) {
    const header = Array.from({ length: cols }, (_v, idx) => `列 ${idx + 1}`).join(' | ');
    const sep = Array.from({ length: cols }, () => '---').join(' | ');
    const body = Array.from({ length: rows }, () => `| ${Array.from({ length: cols }, () => '   ').join(' | ')} |`).join('\n');
    insertText(`\n| ${header} |\n| ${sep} |\n${body}\n`);
  }

  async function insertImageMarkdown() {
    try {
      const res = await api.importImage();
      if (!res) return;
      insertText(`\n![${res.name || '图片'}](${res.url})\n`);
    } catch (err) {
      showToast('插入图片失败', String(err.message || err));
    }
  }

  // 拖拽 / 粘贴图片：桌面端写入本地图片目录，浏览器端降级为 data URL
  async function insertImageFromFile(file) {
    if (!file || !/^image\//.test(file.type)) return;
    if (file.size > 30 * 1024 * 1024) {
      showToast('图片过大', '请选择 30MB 以内的图片');
      return;
    }
    try {
      let url;
      if (isElectron && typeof api.saveImage === 'function') {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const m = /\.([a-z0-9]+)$/i.exec(file.name || '');
        const res = await api.saveImage(bytes, m ? `.${m[1].toLowerCase()}` : '.png', file.name);
        if (!res) return showToast('插入图片失败', '无法保存图片文件');
        url = res.url;
      } else {
        url = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = reject;
          reader.readAsDataURL(file);
        });
      }
      const alt = (file.name || '图片').replace(/\.[^.]+$/, '');
      insertText(`\n![${alt}](${url})\n`);
    } catch (err) {
      showToast('插入图片失败', String(err.message || err));
    }
  }

  function handleMdAction(action) {
    switch (action) {
      case 'h1':
        return prefixLine('# ', '标题');
      case 'h2':
        return prefixLine('## ', '标题');
      case 'h3':
        return prefixLine('### ', '标题');
      case 'bold':
        return wrapSelection('**', '**', '加粗文字');
      case 'italic':
        return wrapSelection('*', '*', '斜体文字');
      case 'strike':
        return wrapSelection('~~', '~~', '删除线');
      case 'code':
        return wrapSelection('`', '`', '代码');
      case 'ul':
        return prefixLine('- ', '列表项');
      case 'ol':
        return prefixLine('1. ', '列表项');
      case 'quote':
        return prefixLine('> ', '引用内容');
      case 'hr':
        return insertText('\n---\n');
      case 'table':
        return $('#tableModal').classList.remove('hidden');
      case 'image':
        return insertImageMarkdown();
      default:
        return undefined;
    }
  }

  async function exportDoc(format) {
    const doc = currentDoc();
    if (!doc || !format) return;
    try {
      const res = await api.exportDoc({
        format,
        title: doc.title || '未命名文档',
        markdown: doc.content || '',
        bodyHtml: mdToHtml(doc.content || '')
      });
      if (res && res.ok && res.filePath) showToast('导出成功', res.filePath);
      else if (res && res.canceled) showToast('已取消导出', '');
      else if (res && res.error) showToast('导出失败', res.error);
    } catch (err) {
      showToast('导出失败', String(err.message || err));
    }
  }

  /* ---------------- AI 助理 ---------------- */
  const aiState = {
    open: false,
    busy: false,
    requestId: null,
    streamEl: null,
    streamText: '',
    attachments: [],
    touchedTodoIds: new Set(),
    touchedDocIds: new Set()
  };
  let aiSaveMsgId = null;
  let streamRaf = null;

  const cloneJson = (v) => JSON.parse(JSON.stringify(v));

  function activeSession() {
    const list = data.assistant.sessions;
    let sess = list.find((s) => s.id === data.assistant.activeSessionId);
    if (!sess) {
      sess = list[0] || null;
      if (sess) data.assistant.activeSessionId = sess.id;
    }
    return sess;
  }

  function newAiSession() {
    const now = new Date().toISOString();
    const sess = { id: uid(), title: '新对话', messages: [], createdAt: now, updatedAt: now };
    data.assistant.sessions.unshift(sess);
    data.assistant.sessions = data.assistant.sessions.slice(0, 40);
    data.assistant.activeSessionId = sess.id;
    persist();
    renderAiSessions();
    renderAiMessages();
    setTimeout(() => $('#aiInput')?.focus(), 60);
  }

  function renderAiSessions() {
    const sel = $('#aiSession');
    if (!sel) return;
    const list = data.assistant.sessions;
    if (!list.length) {
      sel.innerHTML = '<option value="">新对话</option>';
      return;
    }
    sel.innerHTML = list
      .map(
        (s) =>
          `<option value="${s.id}" ${s.id === data.assistant.activeSessionId ? 'selected' : ''}>${escapeHtml(
            s.title || '新对话'
          )}</option>`
      )
      .join('');
  }

  function aiFileChips(files) {
    if (!Array.isArray(files) || !files.length) return '';
    return `<div class="ai-msg-files">${files
      .map(
        (f) =>
          `<span class="ai-msg-file" title="${escapeHtml(f.name)}">📎 ${escapeHtml(f.name)}<em>${Math.round(
            (f.chars || 0) / 1000
          )}k 字</em></span>`
      )
      .join('')}</div>`;
  }

  function aiMessageHtml(m) {
    if (m.role === 'user') {
      return `<div class="ai-msg user" data-mid="${m.id}">
        <div class="ai-bubble">${escapeHtml(m.content).replace(/\n/g, '<br>')}</div>
        ${aiFileChips(m.attachments)}
      </div>`;
    }
    const tools = (m.tools || [])
      .map(
        (t) =>
          `<div class="ai-tool ${t.ok === false ? 'fail' : ''}">${t.ok === false ? '⚠' : '✓'} ${escapeHtml(
            t.summary || t.name || '工具调用'
          )}</div>`
      )
      .join('');
    return `<div class="ai-msg bot" data-mid="${m.id}">
      <div class="ai-avatar-sm">✳</div>
      <div class="ai-msg-main">
        <div class="ai-bubble md">${mdToHtml(m.content || '')}</div>
        ${tools ? `<div class="ai-tools">${tools}</div>` : ''}
        <div class="ai-msg-actions">
          <button type="button" data-ai-save="${m.id}">存入文档</button>
          <button type="button" data-ai-copy="${m.id}">复制</button>
        </div>
      </div>
    </div>`;
  }

  function renderAiMessages() {
    const wrap = $('#aiMsgs');
    if (!wrap) return;
    const sess = activeSession();
    const msgs = sess ? sess.messages : [];
    if (!msgs.length) {
      wrap.innerHTML = `<div class="ai-welcome">
        <div class="ai-welcome-avatar">✳</div>
        <h3>我是小桌，你的工作助理</h3>
        <p>我可以读写你的待办和文档，也能陪你讨论写作、记住你的偏好。</p>
        <ul>
          <li>安排待办，到点提醒你</li>
          <li>检索、创建、改写文档内容</li>
          <li>记住长期偏好，跨对话保留</li>
          <li>把对话内容导入指定文档</li>
          <li>生成周报 / 月报 / 年报，写入「工作总结」</li>
          <li>导入 Excel / Word / PDF，自动填入日历或归档到分类</li>
        </ul>
      </div>`;
    } else {
      wrap.innerHTML = msgs.map(aiMessageHtml).join('');
    }
    scrollAiBottom();
  }

  function scrollAiBottom() {
    const wrap = $('#aiMsgs');
    if (wrap) wrap.scrollTop = wrap.scrollHeight;
  }

  function setAiPanel(open) {
    aiState.open = !!open;
    document.body.classList.toggle('ai-panel-open', aiState.open);
    $('#aiPanel').classList.toggle('is-open', aiState.open);
    $('#aiPanel').setAttribute('aria-hidden', aiState.open ? 'false' : 'true');
    $('#pet').classList.toggle('is-shifted', aiState.open);
    $('#petBubble').classList.remove('show');
    try {
      localStorage.setItem('ai-pet-hint', '1');
    } catch {
      /* 忽略存储异常 */
    }
    if (aiState.open) {
      renderAiSessions();
      renderAiMessages();
      setTimeout(() => $('#aiInput')?.focus(), 220);
    }
  }

  function autoGrowInput() {
    const el = $('#aiInput');
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(132, el.scrollHeight)}px`;
  }

  function setAiBusy(busy) {
    aiBusy = busy;
    const btn = $('#aiSend');
    if (btn) {
      btn.textContent = busy ? '停止' : '发送';
      btn.classList.toggle('is-stop', busy);
    }
    $('#pet')?.classList.toggle('is-busy', busy);
    $('#aiSession').disabled = busy;
    $('#aiNew').disabled = busy;
  }

  function beginStreaming() {
    const wrap = $('#aiMsgs');
    const el = document.createElement('div');
    el.className = 'ai-msg bot ai-streaming';
    el.innerHTML = `<div class="ai-avatar-sm">✳</div>
      <div class="ai-msg-main">
        <div class="ai-bubble md"><span class="ai-typing"><i></i><i></i><i></i></span></div>
        <div class="ai-tools"></div>
      </div>`;
    wrap.appendChild(el);
    aiState.streamEl = el;
    aiState.streamText = '';
    scrollAiBottom();
  }

  function scheduleStreamRender() {
    if (streamRaf) return;
    streamRaf = requestAnimationFrame(() => {
      streamRaf = null;
      if (!aiState.streamEl) return;
      const bubble = aiState.streamEl.querySelector('.ai-bubble');
      bubble.innerHTML = aiState.streamText
        ? mdToHtml(aiState.streamText)
        : '<span class="ai-typing"><i></i><i></i><i></i></span>';
      scrollAiBottom();
    });
  }

  function appendStreamTool(event) {
    if (!aiState.streamEl) return;
    const box = aiState.streamEl.querySelector('.ai-tools');
    const div = document.createElement('div');
    div.className = `ai-tool ${event.ok === false ? 'fail' : ''}`;
    div.textContent = `${event.ok === false ? '⚠' : '✓'} ${event.summary || event.name || '工具调用'}`;
    box.appendChild(div);
    scrollAiBottom();
  }

  function collectTouched(events) {
    for (const e of events || []) {
      if (e.todoId) aiState.touchedTodoIds.add(e.todoId);
      if (e.docId) aiState.touchedDocIds.add(e.docId);
    }
  }

  // 主进程工具直接改了数据，这里采纳其快照，同时保留对话期间用户在本机的未保存编辑
  function adoptAssistantSnapshot(snap, base) {
    if (!snap) return;
    if (Array.isArray(snap.todos)) {
      const nextMap = new Map(snap.todos.map((t) => [t.id, t]));
      const baseMap = new Map((base?.todos || []).map((t) => [t.id, t]));
      const localMap = new Map(data.todos.map((t) => [t.id, t]));
      for (const id of baseMap.keys()) {
        if (!localMap.has(id) && nextMap.has(id) && !aiState.touchedTodoIds.has(id)) nextMap.delete(id);
      }
      for (const t of data.todos) {
        if (aiState.touchedTodoIds.has(t.id)) continue;
        const b = baseMap.get(t.id);
        if (!b || JSON.stringify(b) !== JSON.stringify(t)) nextMap.set(t.id, t);
      }
      data.todos = Array.from(nextMap.values());
    }
    if (Array.isArray(snap.docs)) {
      const nextMap = new Map(snap.docs.map((d) => [d.id, d]));
      const baseMap = new Map((base?.docs || []).map((d) => [d.id, d]));
      const localMap = new Map(data.docs.map((d) => [d.id, d]));
      for (const id of baseMap.keys()) {
        if (!localMap.has(id) && nextMap.has(id) && !aiState.touchedDocIds.has(id)) nextMap.delete(id);
      }
      for (const d of data.docs) {
        if (aiState.touchedDocIds.has(d.id)) continue;
        const b = baseMap.get(d.id);
        if (!b || b.updatedAt !== d.updatedAt || b.title !== d.title || b.content !== d.content || b.categoryId !== d.categoryId) {
          nextMap.set(d.id, d);
        }
      }
      data.docs = Array.from(nextMap.values());
    }
    if (Array.isArray(snap.docCategories)) {
      const ids = new Set(snap.docCategories.map((c) => c.id));
      data.docCategories = snap.docCategories.concat(data.docCategories.filter((c) => !ids.has(c.id)));
    }
    if (Array.isArray(snap.reviews)) {
      const ids = new Set(snap.reviews.map((r) => r.id));
      data.reviews = snap.reviews.concat((data.reviews || []).filter((r) => !ids.has(r.id)));
    }
    if (snap.notified && typeof snap.notified === 'object') data.notified = snap.notified;
    if (snap.assistant && Array.isArray(snap.assistant.memory)) data.assistant.memory = snap.assistant.memory;
  }

  function finishAiReply(res, sess, base) {
    const events = Array.isArray(res?.toolEvents) ? res.toolEvents : [];
    collectTouched(events);
    if (res?.snapshot) adoptAssistantSnapshot(res.snapshot, base);
    let content = String(res?.reply || '').trim();
    if (!content && aiState.streamText.trim()) content = aiState.streamText.trim();
    if (res?.aborted) content = content ? `${content}\n\n_（已停止生成）_` : '_（已停止生成）_';
    if (!content) content = res?.error ? `⚠️ ${res.error}` : '（没有返回内容）';
    sess.messages.push({ id: uid(), role: 'assistant', content, createdAt: new Date().toISOString(), tools: events });
    if (sess.messages.length > 160) sess.messages = sess.messages.slice(-160);
    sess.updatedAt = new Date().toISOString();
    if (aiState.streamEl) aiState.streamEl.remove();
    aiState.streamEl = null;
    aiState.streamText = '';
    renderAiSessions();
    renderAiMessages();
    renderAll();
    if (events.some((e) => e.docId || /document|category/.test(e.name || ''))) renderDocs();
    persist();
  }

  function renderAiAttachments() {
    const strip = $('#aiAttachStrip');
    if (!strip) return;
    const list = aiState.attachments;
    if (!list.length) {
      strip.classList.add('hidden');
      strip.innerHTML = '';
      return;
    }
    strip.classList.remove('hidden');
    strip.innerHTML = list
      .map(
        (f, i) => `<span class="ai-file-chip" title="${escapeHtml(f.name)}">
          <span class="ai-file-name">${escapeHtml(f.name)}</span>
          <em>${Math.max(1, Math.round((f.chars || 0) / 1000))}k 字</em>
          <button type="button" data-attach-del="${i}" aria-label="移除">×</button>
        </span>`
      )
      .join('');
  }

  async function pickAiFiles() {
    if (typeof api.pickAiFiles !== 'function') {
      showToast('当前版本不支持导入文件');
      return;
    }
    const btn = $('#aiAttach');
    if (btn) btn.disabled = true;
    try {
      const res = await api.pickAiFiles();
      if (!res?.ok) {
        showToast('导入失败', res?.error || '');
        return;
      }
      for (const f of res.files || []) {
        if (aiState.attachments.some((a) => a.name === f.name && a.chars === f.chars)) continue;
        aiState.attachments.push(f);
      }
      renderAiAttachments();
      if ((res.errors || []).length) {
        const detail = res.errors.map((e) => `${e.name}：${e.error}`).join('；');
        showToast(`${res.errors.length} 个文件未能导入`, detail.slice(0, 300));
      } else if ((res.files || []).length) {
        showToast(`已导入 ${res.files.length} 个文件`, '说明要放到哪里，例如“填进日历”“存进文档”');
        $('#aiInput')?.focus();
      }
    } catch (err) {
      showToast('导入失败', String(err.message || err));
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function sendAiMessage(textOverride) {
    if (aiState.busy) return;
    const input = $('#aiInput');
    let text = String(textOverride !== undefined ? textOverride : input.value).trim();
    const attachments = aiState.attachments.slice();
    if (!text && !attachments.length) return;
    if (!text) text = '帮我整理导入的文件。';

    const provider = data.assistant.provider;
    if (!provider.baseUrl || !provider.model) {
      showToast('请先配置 AI 接口', '填写 API 地址与模型名称');
      openAiSettings();
      return;
    }

    let sess = activeSession();
    if (!sess) {
      newAiSession();
      sess = activeSession();
    }
    if (!sess) return;

    sess.messages.push({
      id: uid(),
      role: 'user',
      content: text,
      attachments: attachments.map((f) => ({ name: f.name, chars: f.chars, size: f.size })),
      createdAt: new Date().toISOString(),
      tools: []
    });
    if (!sess.title || sess.title === '新对话') {
      sess.title = text.replace(/\s+/g, ' ').slice(0, 20) || '新对话';
    }
    sess.updatedAt = new Date().toISOString();
    if (textOverride === undefined) {
      input.value = '';
      autoGrowInput();
    }
    renderAiSessions();
    renderAiMessages();
    persist();

    const base = { todos: cloneJson(data.todos), docs: cloneJson(data.docs) };
    await flushPersist();

    aiState.requestId = uid();
    aiState.touchedTodoIds = new Set();
    aiState.touchedDocIds = new Set();
    deferredPersist = false;
    setAiBusy(true);
    beginStreaming();

    const messages = sess.messages
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .slice(-30)
      .map((m) => ({ role: m.role, content: m.content }));

    // 附件正文只注入本次请求，不写入会话存储；总量控制在 9 万字以内
    if (attachments.length) {
      const budget = 90000;
      let remaining = budget;
      const blocks = [];
      for (const f of attachments) {
        if (remaining <= 0) break;
        const slice = String(f.text || '').slice(0, remaining);
        remaining -= slice.length;
        const cut = slice.length < String(f.text || '').length ? '\n（附件过长，已截断）' : '';
        blocks.push(`【附件：${f.name}】\n${slice}${f.warning ? `\n（${f.warning}）` : ''}${cut}`);
      }
      const last = messages[messages.length - 1];
      if (last && last.role === 'user') last.content = `${last.content}\n\n${blocks.join('\n\n')}`;
      aiState.attachments = [];
      renderAiAttachments();
    }

    try {
      const res = await api.assistantChat({ requestId: aiState.requestId, messages });
      finishAiReply(res, sess, base);
    } catch (err) {
      finishAiReply({ ok: false, error: String(err.message || err) }, sess, base);
    } finally {
      aiState.requestId = null;
      setAiBusy(false);
      if (deferredPersist) {
        deferredPersist = false;
        persist();
      }
    }
  }

  function abortAi() {
    if (!aiState.busy || !aiState.requestId) return;
    const btn = $('#aiSend');
    if (btn) btn.textContent = '停止中…';
    try {
      api.assistantAbort(aiState.requestId);
    } catch {
      /* 忽略中止异常 */
    }
  }

  function bindAssistantEvents() {
    if (typeof api.onAssistantEvent !== 'function') return;
    api.onAssistantEvent((ev) => {
      if (!ev || ev.requestId !== aiState.requestId || !aiState.streamEl) return;
      if (ev.type === 'delta' && ev.text) {
        aiState.streamText += ev.text;
        scheduleStreamRender();
      } else if (ev.type === 'tool' && ev.event) {
        collectTouched([ev.event]);
        appendStreamTool(ev.event);
      }
    });
  }

  /* ---- AI 设置与记忆 ---- */
  function syncApiStyleHints() {
    const gemini = $('#aiApiStyle').value === 'gemini';
    $('#aiBaseUrl').placeholder = gemini ? 'https://generativelanguage.googleapis.com' : 'https://api.openai.com/v1';
    $('#aiModel').placeholder = gemini ? 'gemini-2.0-flash' : 'gpt-4o-mini';
  }

  function openAiSettings() {
    const p = data.assistant.provider;
    $('#aiApiStyle').value = p.apiStyle === 'gemini' ? 'gemini' : 'openai';
    $('#aiBaseUrl').value = p.baseUrl || '';
    $('#aiModel').value = p.model || '';
    $('#aiApiKey').value = p.apiKey || '';
    $('#aiExtraPrompt').value = p.extraPrompt || '';
    syncApiStyleHints();
    renderMemoryList();
    $('#aiSettingsModal').classList.remove('hidden');
  }

  function closeAiSettings() {
    $('#aiSettingsModal').classList.add('hidden');
  }

  function saveAiSettings() {
    const p = data.assistant.provider;
    p.baseUrl = $('#aiBaseUrl').value.trim();
    p.model = $('#aiModel').value.trim();
    p.apiKey = $('#aiApiKey').value.trim();
    p.extraPrompt = $('#aiExtraPrompt').value.trim();
    p.apiStyle = $('#aiApiStyle').value === 'gemini' ? 'gemini' : 'openai';
    persist();
    closeAiSettings();
    showToast('已保存 AI 设置', p.model || '');
  }

  async function testAiConnection() {
    const btn = $('#aiTestBtn');
    const original = btn.textContent;
    btn.disabled = true;
    btn.textContent = '测试中…';
    try {
      const res = await api.assistantTest({
        baseUrl: $('#aiBaseUrl').value.trim(),
        model: $('#aiModel').value.trim(),
        apiKey: $('#aiApiKey').value.trim(),
        apiStyle: $('#aiApiStyle').value === 'gemini' ? 'gemini' : 'openai'
      });
      if (res && res.ok) showToast('连接成功', res.message || '');
      else showToast('连接失败', (res && (res.error || res.message)) || '未知错误');
    } catch (err) {
      showToast('连接失败', String(err.message || err));
    } finally {
      btn.disabled = false;
      btn.textContent = original;
    }
  }

  function renderMemoryList() {
    const list = data.assistant.memory;
    const count = $('#aiMemCount');
    if (count) count.textContent = `${list.length} 条`;
    const wrap = $('#aiMemoryList');
    if (!wrap) return;
    wrap.innerHTML = list.length
      ? list
          .map(
            (m) =>
              `<li><span>${escapeHtml(m.text)}</span><button type="button" data-mem-del="${m.id}" title="删除记忆">×</button></li>`
          )
          .join('')
      : '<li class="ai-mem-empty">还没有记忆。对话中让小桌“记住……”即可。</li>';
  }

  function addMemory() {
    const input = $('#aiMemInput');
    const text = input.value.trim();
    if (!text) return;
    if (!data.assistant.memory.some((m) => m.text === text)) {
      data.assistant.memory.push({ id: uid(), text: text.slice(0, 500), createdAt: new Date().toISOString() });
    }
    input.value = '';
    persist();
    renderMemoryList();
    showToast('已添加记忆', '');
  }

  /* ---- 对话内容存入文档 ---- */
  function openSaveToDoc(msgId) {
    aiSaveMsgId = msgId;
    const sel = $('#aiDocTarget');
    sel.innerHTML =
      '<option value="__new__">＋ 新建文档</option>' +
      docs()
        .map((d) => `<option value="${d.id}">${escapeHtml(d.title || '未命名文档')}</option>`)
        .join('');
    $('#aiDocTitle').value = '';
    $('#aiDocTitleWrap').classList.remove('hidden');
    $('#aiDocAppend').checked = true;
    $('#aiSaveModal').classList.remove('hidden');
  }

  function submitSaveToDoc(event) {
    event.preventDefault();
    const sess = activeSession();
    const msg = sess ? sess.messages.find((m) => m.id === aiSaveMsgId) : null;
    if (!msg) {
      $('#aiSaveModal').classList.add('hidden');
      return;
    }
    const target = $('#aiDocTarget').value;
    const content = msg.content || '';
    const now = new Date().toISOString();
    let doc = null;

    if (target === '__new__') {
      const title = ($('#aiDocTitle').value.trim() || `对话记录 ${pad(new Date().getMonth() + 1)}-${pad(new Date().getDate())}`).slice(
        0,
        120
      );
      doc = { id: uid(), title, content, categoryId: null, createdAt: now, updatedAt: now };
      data.docs.push(doc);
    } else {
      doc = data.docs.find((d) => d.id === target) || null;
      if (!doc) return;
      if ($('#aiDocAppend').checked) {
        const sep = doc.content && doc.content.trim() ? '\n\n---\n\n' : '';
        doc.content = `${doc.content || ''}${sep}${content}`;
      } else {
        doc.content = content;
      }
      doc.updatedAt = now;
    }

    $('#aiSaveModal').classList.add('hidden');
    persist();

    // 存入后定位到该文档，并使用纯预览视图，隐藏左侧 Markdown 源码
    state.docId = doc.id;
    state.docPage = 1;
    state.docMode = 'preview';
    if (target === '__new__') {
      state.docCategory = 'all';
      state.docQuery = '';
      const searchEl = $('#docSearch');
      if (searchEl) searchEl.value = '';
    }
    renderDocs();
    showToast('已存入文档', `${doc.title} · 预览`);
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      showToast('已复制', '');
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
        showToast('已复制', '');
      } catch {
        showToast('复制失败', '请手动选择文本');
      }
      ta.remove();
    }
  }

  /* ---- 宠物位置与拖拽 ---- */
  function applyPetPosition() {
    const pet = $('#pet');
    if (!pet) return;
    const size = pet.offsetWidth || 58;
    const p = data.assistant.pet;
    let x = p && Number.isFinite(p.x) ? p.x : window.innerWidth - 26 - size;
    let y = p && Number.isFinite(p.y) ? p.y : window.innerHeight - 26 - size;
    x = Math.max(8, Math.min(window.innerWidth - size - 8, x));
    y = Math.max(8, Math.min(window.innerHeight - size - 8, y));
    pet.style.left = `${x}px`;
    pet.style.top = `${y}px`;
  }

  function bindPet() {
    const pet = $('#pet');
    if (!pet) return;
    let drag = null;

    pet.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || aiState.open) return;
      drag = { sx: e.clientX, sy: e.clientY, ox: pet.offsetLeft, oy: pet.offsetTop, moved: false };
      try {
        pet.setPointerCapture(e.pointerId);
      } catch {
        /* 忽略捕获失败 */
      }
      pet.classList.add('is-dragging');
    });

    pet.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.sx;
      const dy = e.clientY - drag.sy;
      if (!drag.moved && Math.abs(dx) + Math.abs(dy) > 5) drag.moved = true;
      if (!drag.moved) return;
      const size = pet.offsetWidth || 58;
      pet.style.left = `${Math.max(8, Math.min(window.innerWidth - size - 8, drag.ox + dx))}px`;
      pet.style.top = `${Math.max(8, Math.min(window.innerHeight - size - 8, drag.oy + dy))}px`;
    });

    const finishDrag = () => {
      if (!drag) return;
      const moved = drag.moved;
      drag = null;
      pet.classList.remove('is-dragging');
      if (moved) {
        data.assistant.pet = { x: pet.offsetLeft, y: pet.offsetTop };
        persist();
        pet.dataset.skipClick = '1';
        setTimeout(() => delete pet.dataset.skipClick, 80);
      }
    };
    pet.addEventListener('pointerup', finishDrag);
    pet.addEventListener('pointercancel', finishDrag);

    pet.addEventListener('click', (e) => {
      if (pet.dataset.skipClick) {
        e.preventDefault();
        return;
      }
      setAiPanel(!aiState.open);
    });

    window.addEventListener('resize', applyPetPosition);
  }

  function bindAiUi() {
    $('#aiClose').addEventListener('click', () => setAiPanel(false));
    $('#aiNew').addEventListener('click', newAiSession);
    $('#aiSettings').addEventListener('click', openAiSettings);

    $('#aiSession').addEventListener('change', (e) => {
      data.assistant.activeSessionId = e.target.value || null;
      persist();
      renderAiMessages();
    });

    $('#aiForm').addEventListener('submit', (e) => {
      e.preventDefault();
      if (aiState.busy) abortAi();
      else sendAiMessage();
    });

    $('#aiInput').addEventListener('input', autoGrowInput);
    $('#aiInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        if (!aiState.busy) sendAiMessage();
      }
    });

    $('#aiQuick').addEventListener('click', (e) => {
      const imp = e.target.closest('[data-import]');
      if (imp) {
        setAiPanel(true);
        pickAiFiles();
        return;
      }
      const chip = e.target.closest('[data-prompt]');
      if (!chip) return;
      setAiPanel(true);
      $('#aiInput').value = chip.dataset.prompt;
      autoGrowInput();
      $('#aiInput').focus();
    });

    $('#aiAttach').addEventListener('click', pickAiFiles);
    $('#aiAttachStrip').addEventListener('click', (e) => {
      const del = e.target.closest('[data-attach-del]');
      if (!del) return;
      aiState.attachments.splice(Number(del.dataset.attachDel), 1);
      renderAiAttachments();
    });

    $('#aiMsgs').addEventListener('click', (e) => {
      const save = e.target.closest('[data-ai-save]');
      if (save) {
        openSaveToDoc(save.dataset.aiSave);
        return;
      }
      const copy = e.target.closest('[data-ai-copy]');
      if (copy) {
        const sess = activeSession();
        const msg = sess ? sess.messages.find((m) => m.id === copy.dataset.aiCopy) : null;
        if (msg) copyText(msg.content);
      }
    });

    $('#aiSettingsMask').addEventListener('click', closeAiSettings);
    $('#aiSettingsCancel').addEventListener('click', closeAiSettings);
    $('#aiSettingsSave').addEventListener('click', saveAiSettings);
    $('#aiTestBtn').addEventListener('click', testAiConnection);
    $('#aiApiStyle').addEventListener('change', syncApiStyleHints);

    $('#aiMemForm').addEventListener('submit', (e) => {
      e.preventDefault();
      addMemory();
    });
    $('#aiMemoryList').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-mem-del]');
      if (!btn) return;
      data.assistant.memory = data.assistant.memory.filter((m) => m.id !== btn.dataset.memDel);
      persist();
      renderMemoryList();
    });

    $('#aiSaveMask').addEventListener('click', () => $('#aiSaveModal').classList.add('hidden'));
    $('#aiSaveCancel').addEventListener('click', () => $('#aiSaveModal').classList.add('hidden'));
    $('#aiSaveForm').addEventListener('submit', submitSaveToDoc);
    $('#aiDocTarget').addEventListener('change', () => {
      $('#aiDocTitleWrap').classList.toggle('hidden', $('#aiDocTarget').value !== '__new__');
    });

    try {
      if (localStorage.getItem('ai-pet-hint') === '1') $('#petBubble').classList.remove('show');
    } catch {
      /* 忽略存储异常 */
    }
  }

  /* ---------------- 页面切换 ---------------- */
  function switchPage(page) {
    state.page = page;
    document.querySelectorAll('.nav-item').forEach((b) => b.classList.toggle('is-active', b.dataset.page === page));
    document.querySelectorAll('.page').forEach((s) => s.classList.toggle('is-active', s.id === `page-${page}`));
    const [title, sub] = PAGE_META[page];
    $('#pageTitle').textContent = title;
    $('#pageSub').textContent = sub;
    $('#btnNewLabel').textContent = page === 'docs' ? '新建文档' : '新建待办';
    if (page === 'docs') renderDocs();
    if (page === 'completed') renderCompleted();
  }

  /* ---------------- 待办操作 ---------------- */
  function toggleTodo(id) {
    const t = data.todos.find((x) => x.id === id);
    if (!t) return;
    t.done = !t.done;
    t.doneAt = t.done ? new Date().toISOString() : null;
    if (t.done) delete data.notified?.[t.id];
    persist();
    renderAll();
  }

  function deleteTodo(id) {
    const t = data.todos.find((x) => x.id === id);
    if (!t) return;
    if (!window.confirm(`删除待办「${t.title}」？`)) return;
    data.todos = data.todos.filter((x) => x.id !== id);
    delete data.notified?.[id];
    state.batchSel.delete(id);
    persist();
    renderAll();
  }

  function addQuickTodo() {
    const title = $('#quickTitle').value.trim();
    if (!title) {
      $('#quickTitle').focus();
      return;
    }
    const time = $('#quickTime').value;
    data.todos.push({
      id: uid(),
      title,
      note: '',
      date: state.selected,
      time,
      deadline: '',
      periodStart: '',
      periodEnd: '',
      color: '',
      reminder: !!time,
      priority: 'medium',
      done: false,
      doneAt: null,
      createdAt: new Date().toISOString()
    });
    $('#quickTitle').value = '';
    $('#quickTime').value = '';
    persist();
    renderAll();
  }

  /* ---------------- 弹窗 ---------------- */
  let editingId = null;
  let modalPriority = 'medium';
  let modalColor = '';

  function setPriority(p) {
    modalPriority = p;
    document.querySelectorAll('#fPriority button').forEach((b) => b.classList.toggle('is-active', b.dataset.priority === p));
  }

  function setModalColor(color) {
    modalColor = color || '';
    document.querySelectorAll('#fColor .color-choice').forEach((b) => {
      b.classList.toggle('is-active', (b.dataset.color || '') === modalColor);
    });
  }

  function openModal(todo, presetDate) {
    editingId = todo ? todo.id : null;
    $('#modalTitle').textContent = todo ? '编辑待办' : '新建待办';
    $('#fTitle').value = todo ? todo.title : '';
    $('#fDate').value = todo ? todo.date : presetDate || todayKey();
    $('#fTime').value = todo ? todo.time || '' : '';
    $('#fDeadline').value = todo ? todo.deadline || '' : '';
    $('#fPeriodStart').value = todo ? todo.periodStart || '' : '';
    $('#fPeriodEnd').value = todo ? todo.periodEnd || '' : '';
    $('#fNote').value = todo ? todo.note || '' : '';
    $('#fReminder').checked = todo ? todo.reminder !== false : true;
    setPriority(todo ? todo.priority : 'medium');
    setModalColor(todo ? todo.color || '' : '');
    $('#modal').classList.remove('hidden');
    setTimeout(() => $('#fTitle').focus(), 30);
  }

  function closeModal() {
    $('#modal').classList.add('hidden');
    editingId = null;
  }

  function submitModal(event) {
    event.preventDefault();
    const title = $('#fTitle').value.trim();
    const date = $('#fDate').value;
    if (!title || !date) return;
    const time = $('#fTime').value;
    let periodStart = $('#fPeriodStart').value;
    let periodEnd = $('#fPeriodEnd').value;
    if (periodStart && !periodEnd) periodEnd = periodStart;
    if (!periodStart && periodEnd) periodStart = periodEnd;
    if (periodStart && periodEnd && periodEnd < periodStart) {
      const tmp = periodStart;
      periodStart = periodEnd;
      periodEnd = tmp;
    }
    const payload = {
      title,
      note: $('#fNote').value.trim(),
      date,
      time,
      deadline: $('#fDeadline').value.slice(0, 16),
      periodStart,
      periodEnd,
      color: modalColor,
      reminder: $('#fReminder').checked && !!time,
      priority: modalPriority
    };

    if (editingId) {
      const t = data.todos.find((x) => x.id === editingId);
      if (t) {
        Object.assign(t, payload);
        if (time && t.reminder) delete data.notified?.[t.id];
      }
      showToast('已保存', title);
    } else {
      data.todos.push({
        id: uid(),
        ...payload,
        done: false,
        doneAt: null,
        createdAt: new Date().toISOString()
      });
      showToast('已添加待办', `${date} ${time || ''} ${title}`.trim());
      state.selected = date;
    }
    closeModal();
    persist();
    renderAll();
  }

  /* ---------------- 备忘录弹窗 ---------------- */
  let editingMemoId = null;
  let memoReminderTouched = false;

  function openMemoModal(memo, presetDate) {
    editingMemoId = memo ? memo.id : null;
    $('#memoModalTitle').textContent = memo ? '编辑备忘录' : '新建备忘录';
    $('#memoDate').value = memo ? memo.date : presetDate || state.selected || todayKey();
    $('#memoTime').value = memo ? memo.time || '' : '';
    $('#memoTitle').value = memo ? memo.title : '';
    $('#memoNote').value = memo ? memo.note || '' : '';
    // 编辑已有备忘录时保留原设置；新建时填了时间就默认提醒
    memoReminderTouched = !!memo;
    $('#memoReminder').checked = memo ? memo.reminder === true : false;
    syncMemoReminder();
    $('#memoModal').classList.remove('hidden');
    setTimeout(() => $('#memoTitle').focus(), 30);
  }

  // 没有时间就无法提醒，勾选框随之禁用
  function syncMemoReminder() {
    const hasTime = !!$('#memoTime').value;
    const box = $('#memoReminder');
    if (!hasTime) box.checked = false;
    else if (!memoReminderTouched) box.checked = true;
    box.disabled = !hasTime;
    $('#memoReminderHint').textContent = hasTime
      ? '到点后会弹出系统通知并播放提示音（应用需保持运行）。'
      : '需要先填写时间，到点后会弹出系统通知并播放提示音。';
  }

  function closeMemoModal() {
    $('#memoModal').classList.add('hidden');
    editingMemoId = null;
  }

  function submitMemo(event) {
    event.preventDefault();
    const title = $('#memoTitle').value.trim();
    const date = $('#memoDate').value;
    if (!title || !date) {
      showToast('请填写备忘录标题和日期');
      return;
    }
    const payload = {
      date,
      time: $('#memoTime').value,
      title,
      note: $('#memoNote').value.trim(),
      reminder: $('#memoReminder').checked && !!$('#memoTime').value
    };
    data.memos = data.memos || [];
    if (editingMemoId) {
      const memo = data.memos.find((m) => m.id === editingMemoId);
      if (memo) {
        Object.assign(memo, payload, { updatedAt: new Date().toISOString() });
        if (payload.reminder) delete data.notified?.[memo.id];
      }
      showToast('已保存备忘录', title);
    } else {
      data.memos.push({
        id: uid(),
        ...payload,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      });
      showToast('已添加备忘录', `${date} ${title}`);
      state.selected = date;
      const d = parseKey(date);
      state.view = { y: d.getFullYear(), m: d.getMonth() };
    }
    closeMemoModal();
    persist();
    renderAll();
  }

  function deleteMemo(id) {
    data.memos = data.memos || [];
    const index = data.memos.findIndex((m) => m.id === id);
    if (index < 0) return;
    const [memo] = data.memos.splice(index, 1);
    delete data.notified?.[id];
    persist();
    renderAll();
    showToast('已删除备忘录', memo.title);
  }

  /* ---------------- 应用设置 ---------------- */
  async function openSettings() {
    $('#settingsModal').classList.remove('hidden');
    loadSyncSettings();
    loadUpdateSettings();
    loadWindowSettings();
    const toggle = $('#startupToggle');
    const hint = $('#startupHint');
    toggle.checked = false;
    toggle.disabled = true;
    hint.textContent = '正在读取系统设置...';
    try {
      const res = await api.getStartup();
      if (!res?.supported) {
        hint.textContent =
          res?.packaged === false ? '开发模式下不可用，安装打包版本后生效。' : '当前系统不支持开机自启动。';
        return;
      }
      toggle.checked = !!res.openAtLogin;
      toggle.disabled = false;
      hint.textContent = res.openAtLogin
        ? '已开启：登录 Windows 后会自动启动个人工作台。'
        : '已关闭：登录 Windows 后不会自动启动。';
    } catch (err) {
      hint.textContent = `读取失败：${err.message || err}`;
    }
  }

  function closeSettings() {
    $('#settingsModal').classList.add('hidden');
  }

  async function loadWindowSettings() {
    const toggle = $('#closeToTrayToggle');
    const hint = $('#closeToTrayHint');
    toggle.checked = true;
    toggle.disabled = true;
    hint.textContent = '正在读取设置...';
    try {
      const res = await api.getAppSettings();
      if (!res?.ok) {
        hint.textContent = res?.error || '读取失败';
        return;
      }
      toggle.checked = res.settings?.closeToTray !== false;
      if (res.supported === false) {
        hint.textContent = '仅桌面应用中可用。';
        return;
      }
      toggle.disabled = false;
      hint.textContent = toggle.checked
        ? '已开启：点击关闭按钮会隐藏到系统托盘，提醒继续生效；点击托盘图标可恢复窗口。'
        : '已关闭：点击关闭按钮会直接退出应用，到点提醒不会触发。';
    } catch (err) {
      hint.textContent = `读取失败：${err.message || err}`;
    }
  }

  async function toggleCloseToTray() {
    const toggle = $('#closeToTrayToggle');
    const hint = $('#closeToTrayHint');
    const enabled = toggle.checked;
    toggle.disabled = true;
    hint.textContent = '正在保存...';
    try {
      const res = await api.saveAppSettings({ closeToTray: enabled });
      if (!res?.ok) {
        toggle.checked = !enabled;
        hint.textContent = res?.error || '设置失败';
        showToast('设置失败', res?.error || '');
        return;
      }
      toggle.checked = res.settings?.closeToTray !== false;
      hint.textContent = toggle.checked
        ? '已开启：点击关闭按钮会隐藏到系统托盘，提醒继续生效；点击托盘图标可恢复窗口。'
        : '已关闭：点击关闭按钮会直接退出应用，到点提醒不会触发。';
      showToast(toggle.checked ? '已开启关闭时隐藏到托盘' : '已关闭关闭时隐藏到托盘', '');
    } catch (err) {
      toggle.checked = !enabled;
      hint.textContent = '设置失败';
      showToast('设置失败', String(err.message || err));
    } finally {
      toggle.disabled = false;
    }
  }

  async function toggleStartup() {
    const toggle = $('#startupToggle');
    const hint = $('#startupHint');
    const enabled = toggle.checked;
    toggle.disabled = true;
    hint.textContent = '正在保存...';
    try {
      const res = await api.setStartup(enabled);
      if (!res?.ok) {
        toggle.checked = !enabled;
        hint.textContent = res?.error || '设置失败';
        showToast('设置失败', res?.error || '');
        return;
      }
      toggle.checked = !!res.openAtLogin;
      hint.textContent = res.openAtLogin
        ? '已开启：登录 Windows 后会自动启动个人工作台。'
        : '已关闭：登录 Windows 后不会自动启动。';
      showToast(res.openAtLogin ? '已开启开机自启动' : '已关闭开机自启动', '');
    } catch (err) {
      toggle.checked = !enabled;
      hint.textContent = '设置失败';
      showToast('设置失败', String(err.message || err));
    } finally {
      toggle.disabled = false;
    }
  }

  /* ---------------- 云端同步设置 ---------------- */
  const formatSyncTime = (iso) => {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  function setSyncStatusText(text) {
    const el = $('#syncStatusHint');
    if (el) el.textContent = text;
  }

  async function loadSyncSettings() {
    const disable = (text) => {
      ['#syncToggle', '#syncServerUrl', '#syncToken', '#syncDeviceName', '#syncAuto', '#syncTestBtn', '#syncNowBtn', '#syncSaveBtn'].forEach(
        (sel) => {
          const el = $(sel);
          if (el) el.disabled = true;
        }
      );
      setSyncStatusText(text);
    };
    if (typeof api.getSyncConfig !== 'function') {
      disable('当前版本不支持云端同步');
      return;
    }
    try {
      const res = await api.getSyncConfig();
      if (!res?.ok) {
        disable(res?.error || '读取同步配置失败');
        return;
      }
      const cfg = res.config || {};
      $('#syncToggle').checked = !!cfg.enabled;
      $('#syncServerUrl').value = cfg.serverUrl || '';
      $('#syncToken').value = cfg.token || '';
      $('#syncDeviceName').value = cfg.deviceName || '';
      $('#syncAuto').checked = cfg.autoSync !== false;
      setSyncStatusText(
        cfg.enabled
          ? cfg.lastSyncAt
            ? `上次同步：${formatSyncTime(cfg.lastSyncAt)}`
            : '已启用，等待首次同步'
          : '未启用'
      );
    } catch (err) {
      disable(`读取同步配置失败：${err.message || err}`);
    }
  }

  function readSyncForm() {
    return {
      enabled: $('#syncToggle').checked,
      serverUrl: $('#syncServerUrl').value.trim(),
      token: $('#syncToken').value.trim(),
      deviceName: $('#syncDeviceName').value.trim(),
      autoSync: $('#syncAuto').checked
    };
  }

  async function saveSyncForm(showMessage = true) {
    const payload = readSyncForm();
    if (payload.enabled && !/^https?:\/\//i.test(payload.serverUrl)) {
      showToast('请填写服务器地址', '需要以 http:// 或 https:// 开头');
      return { ok: false, error: '服务器地址格式不正确' };
    }
    if (payload.enabled && !payload.token) {
      showToast('请填写访问令牌');
      return { ok: false, error: '缺少访问令牌' };
    }
    try {
      const res = await api.saveSyncConfig(payload);
      if (!res?.ok) {
        showToast('保存失败', res?.error || '');
        return res || { ok: false };
      }
      if (showMessage) showToast('已保存同步配置', payload.enabled ? '正在后台同步' : '');
      setSyncStatusText(payload.enabled ? '配置已保存，等待同步' : '未启用');
      return res;
    } catch (err) {
      showToast('保存失败', String(err.message || err));
      return { ok: false, error: String(err.message || err) };
    }
  }

  async function testSyncSettings() {
    const btn = $('#syncTestBtn');
    const payload = readSyncForm();
    if (!payload.serverUrl || !payload.token) {
      showToast('请先填写服务器地址和访问令牌');
      return;
    }
    const original = btn.textContent;
    btn.disabled = true;
    btn.textContent = '测试中…';
    setSyncStatusText('正在连接服务器…');
    try {
      const res = await api.testSync({ serverUrl: payload.serverUrl, token: payload.token });
      if (res?.ok) {
        setSyncStatusText(`连接成功，服务器当前版本 ${res.revision}`);
        showToast('连接成功', `服务器版本 ${res.revision}`);
      } else {
        setSyncStatusText(`连接失败：${res?.error || '未知错误'}`);
        showToast('连接失败', res?.error || '');
      }
    } catch (err) {
      setSyncStatusText(`连接失败：${err.message || err}`);
      showToast('连接失败', String(err.message || err));
    } finally {
      btn.disabled = false;
      btn.textContent = original;
    }
  }

  async function syncNowManual() {
    const btn = $('#syncNowBtn');
    const original = btn.textContent;
    btn.disabled = true;
    btn.textContent = '同步中…';
    try {
      await saveSyncForm(false);
      await flushPersist();
      setSyncStatusText('正在同步…');
      const res = await api.syncNow();
      if (res?.ok) {
        setSyncStatusText(res.changed ? '同步完成，已合并其他设备的修改' : '同步完成，内容已是最新');
        showToast('同步完成', res.changed ? '已合并其他设备的修改' : '');
      } else {
        setSyncStatusText(`同步失败：${res?.error || '未知错误'}`);
        showToast('同步失败', res?.error || '');
      }
    } catch (err) {
      setSyncStatusText(`同步失败：${err.message || err}`);
      showToast('同步失败', String(err.message || err));
    } finally {
      btn.disabled = false;
      btn.textContent = original;
    }
  }

  /* ---------------- 版本更新 ---------------- */
  let currentUpdateInfo = null;

  const setUpdateStatus = (text) => {
    const el = $('#updateStatusHint');
    if (el) el.textContent = text;
  };

  async function loadUpdateSettings() {
    const fields = ['#updateAuto', '#updateSource', '#updateToken', '#updateCheckBtn', '#updateSaveBtn'];
    if (typeof api.getUpdateConfig !== 'function') {
      fields.forEach((sel) => {
        const el = $(sel);
        if (el) el.disabled = true;
      });
      setUpdateStatus('当前版本不支持在线更新');
      return;
    }
    try {
      const res = await api.getUpdateConfig();
      if (!res?.ok) {
        setUpdateStatus(res?.error || '读取更新配置失败');
        return;
      }
      const cfg = res.config || {};
      const versionHint = $('#updateVersionHint');
      if (versionHint) versionHint.textContent = `当前版本：v${res.version || '-'}${res.packaged ? '' : '（开发模式）'}`;
      $('#updateAuto').checked = cfg.autoCheck !== false;
      $('#updateSource').value = cfg.sourceUrl || '';
      $('#updateToken').value = cfg.token || '';
      $('#updateProxy').value = cfg.downloadProxy || '';
      $('#updateMirrorUrl').value = cfg.mirrorUrl || '';
      $('#updateMirrorToken').value = cfg.mirrorToken || '';
      setUpdateStatus(
        cfg.lastCheckAt
          ? `上次检查：${formatSyncTime(cfg.lastCheckAt)}${cfg.latestVersion ? ` · 最新 v${cfg.latestVersion}` : ''}`
          : '未检查'
      );
    } catch (err) {
      setUpdateStatus(`读取更新配置失败：${err.message || err}`);
    }
  }

  async function saveUpdateSettings(showMessage = true) {
    if (typeof api.saveUpdateConfig !== 'function') return { ok: false };
    const payload = {
      enabled: true,
      autoCheck: $('#updateAuto').checked,
      sourceUrl: $('#updateSource').value.trim(),
      token: $('#updateToken').value.trim(),
      downloadProxy: $('#updateProxy').value.trim(),
      mirrorUrl: $('#updateMirrorUrl').value.trim(),
      mirrorToken: $('#updateMirrorToken').value.trim()
    };
    try {
      const res = await api.saveUpdateConfig(payload);
      if (!res?.ok) {
        showToast('保存失败', res?.error || '');
        return res || { ok: false };
      }
      if (showMessage) showToast('已保存更新设置');
      return res;
    } catch (err) {
      showToast('保存失败', String(err.message || err));
      return { ok: false, error: String(err.message || err) };
    }
  }

  function showUpdateDot() {
    const btn = $('#updateBtn');
    if (btn) btn.classList.remove('hidden');
  }

  function renderUpdateModal(info) {
    currentUpdateInfo = info;
    $('#updateVersion').textContent = `v${info.latestVersion}`;
    $('#updateCurrentHint').textContent = `当前版本 v${info.currentVersion}`;
    $('#updateNotes').textContent = (info.notes || '').trim() || '本次更新没有附加说明。';
    $('#updateProgress').classList.add('hidden');
    $('#updateProgressBar').style.width = '0%';
    $('#updateProgressHint').textContent = info.assetName ? `安装包：${info.assetName}` : '';
    const installBtn = $('#updateInstallBtn');
    installBtn.disabled = !info.canInstall;
    installBtn.textContent = '立即更新';
    $('#updateSkipBtn').disabled = false;
    $('#updateModal').classList.remove('hidden');
  }

  function closeUpdateModal() {
    $('#updateModal').classList.add('hidden');
  }

  async function checkUpdateManual() {
    const btn = $('#updateCheckBtn');
    const original = btn.textContent;
    btn.disabled = true;
    btn.textContent = '检查中…';
    setUpdateStatus('正在检查新版本…');
    try {
      await saveUpdateSettings(false);
      const res = await api.checkUpdate(true);
      if (!res?.ok) {
        setUpdateStatus(`检查失败：${res?.error || '未知错误'}`);
        showToast('检查更新失败', res?.error || '');
        return;
      }
      if (res.hasUpdate) {
        setUpdateStatus(`发现新版本 v${res.latestVersion}`);
        showUpdateDot();
        renderUpdateModal(res);
      } else {
        setUpdateStatus(`已是最新版本 v${res.currentVersion}`);
        showToast('已是最新版本', `当前 v${res.currentVersion}`);
      }
    } catch (err) {
      setUpdateStatus(`检查失败：${err.message || err}`);
      showToast('检查更新失败', String(err.message || err));
    } finally {
      btn.disabled = false;
      btn.textContent = original;
    }
  }

  async function installUpdate() {
    if (!currentUpdateInfo) return;
    const btn = $('#updateInstallBtn');
    btn.disabled = true;
    btn.textContent = '准备下载…';
    $('#updateSkipBtn').disabled = true;
    $('#updateProgress').classList.remove('hidden');
    $('#updateProgressHint').textContent = '正在下载安装包…';
    try {
      const res = await api.installUpdate();
      if (!res?.ok) {
        $('#updateProgressHint').textContent = `更新失败：${res?.error || '未知错误'}`;
        showToast('更新失败', res?.error || '');
        btn.disabled = false;
        btn.textContent = '重试';
        $('#updateSkipBtn').disabled = false;
        return;
      }
      if (res.hint) {
        $('#updateProgressHint').textContent = res.hint;
        showToast('安装包已打开', res.hint);
        btn.textContent = '已完成';
      } else {
        $('#updateProgressHint').textContent = '正在启动安装程序，应用即将退出…';
      }
    } catch (err) {
      $('#updateProgressHint').textContent = `更新失败：${err.message || err}`;
      showToast('更新失败', String(err.message || err));
      btn.disabled = false;
      btn.textContent = '重试';
      $('#updateSkipBtn').disabled = false;
    }
  }

  async function skipThisVersion() {
    if (typeof api.skipUpdate === 'function') {
      try {
        await api.skipUpdate();
      } catch {
        /* 忽略 */
      }
    }
    closeUpdateModal();
    showToast('已跳过该版本', '下次发布新版本时会再次提示');
  }

  async function mirrorCurrentUpdate() {
    if (typeof api.mirrorUpdate !== 'function') return;
    const btn = $('#updateMirrorBtn');
    const original = btn.textContent;
    btn.disabled = true;
    btn.textContent = '镜像中…';
    $('#updateProgress').classList.remove('hidden');
    $('#updateProgressBar').style.width = '0%';
    $('#updateProgressHint').textContent = '正在准备镜像…';
    try {
      await saveUpdateSettings(false);
      const res = await api.mirrorUpdate();
      if (!res?.ok) {
        $('#updateProgressHint').textContent = `镜像失败：${res?.error || '未知错误'}`;
        showToast('镜像失败', res?.error || '');
        return;
      }
      $('#updateProgressBar').style.width = '100%';
      $('#updateProgressHint').textContent = `已镜像 v${res.version}：${res.name}`;
      showToast('已上传到镜像', `v${res.version} 可直接从你的服务器下载`);
    } catch (err) {
      $('#updateProgressHint').textContent = `镜像失败：${err.message || err}`;
      showToast('镜像失败', String(err.message || err));
    } finally {
      btn.disabled = false;
      btn.textContent = original;
    }
  }

  function bindUpdateEvents() {
    $('#updateBtn').addEventListener('click', () => {
      if (currentUpdateInfo) renderUpdateModal(currentUpdateInfo);
      else checkUpdateManual();
    });
    $('#updateCheckBtn').addEventListener('click', checkUpdateManual);
    $('#updateSaveBtn').addEventListener('click', () => saveUpdateSettings(true));
    $('#updateInstallBtn').addEventListener('click', installUpdate);
    $('#updateSkipBtn').addEventListener('click', skipThisVersion);
    $('#updateMirrorBtn').addEventListener('click', mirrorCurrentUpdate);
    $('#updateLaterBtn').addEventListener('click', closeUpdateModal);
    $('#updateBrowserBtn').addEventListener('click', async () => {
      if (typeof api.openReleasePage !== 'function') return;
      try {
        const res = await api.openReleasePage();
        if (!res?.ok) showToast('打开失败', res?.error || '请稍后重试');
      } catch (err) {
        showToast('打开失败', String(err.message || err));
      }
    });
    $('#updateMask').addEventListener('click', closeUpdateModal);

    if (typeof api.onUpdateAvailable === 'function') {
      api.onUpdateAvailable((info) => {
        if (!info) return;
        showUpdateDot();
        setUpdateStatus(`发现新版本 v${info.latestVersion}`);
        renderUpdateModal(info);
      });
    }
    if (typeof api.onUpdateProgress === 'function') {
      api.onUpdateProgress((p) => {
        if (!p) return;
        $('#updateProgress').classList.remove('hidden');
        if (p.stage === 'retry') {
          const next = p.attempt < p.totalAttempts ? '正在切换下载通道…' : '';
          $('#updateProgressHint').textContent = `${p.via}失败：${p.error}${next ? `，${next}` : ''}`;
          $('#updateProgressBar').style.width = '0%';
          return;
        }
        if (p.stage === 'start') {
          $('#updateProgressHint').textContent = `开始通过${p.via}下载…`;
          return;
        }
        if (p.stage === 'upload') {
          $('#updateProgressBar').style.width = `${p.percent || 0}%`;
          $('#updateProgressHint').textContent =
            p.percent >= 100 ? '已上传到镜像服务器' : `正在上传到镜像服务器…（${Math.round((p.total || 0) / 1048576)} MB）`;
          return;
        }
        $('#updateProgressBar').style.width = `${p.percent || 0}%`;
        const viaText = p.via ? `（${p.via}）` : '';
        if (p.percent < 100) $('#updateProgressHint').textContent = `正在下载安装包${viaText}… ${p.percent || 0}%`;
        else $('#updateProgressHint').textContent = '下载完成，正在启动安装程序…';
      });
    }
  }

  function applyCloudData(snap) {
    if (!snap || typeof snap !== 'object') return;
    try {
      data = {
        version: 1,
        theme: ['blue', 'khaki', 'mint'].includes(snap.theme) ? snap.theme : 'blue',
        todos: Array.isArray(snap.todos) ? snap.todos : data.todos,
        memos: Array.isArray(snap.memos) ? snap.memos : data.memos,
        docs: Array.isArray(snap.docs) ? snap.docs : data.docs,
        docCategories: (Array.isArray(snap.docCategories) ? snap.docCategories : data.docCategories).map((c) => ({ ...c, parentId: c.parentId || null })),
        reviews: Array.isArray(snap.reviews) ? snap.reviews : data.reviews || [],
        notified: snap.notified || data.notified || {},
        assistant: normalizeAssistant(snap.assistant),
        syncMeta: normalizeSyncMetaLocal(snap.syncMeta)
      };
      applyTheme(data.theme);
      renderAll();
      if (state.page === 'docs') renderDocs();
      renderAiSessions();
      renderAiMessages();
      applyPetPosition();
    } catch (err) {
      console.error('应用云端数据失败', err);
    }
  }

  function bindSyncEvents() {
    if (typeof api.onSyncStatus === 'function') {
      api.onSyncStatus((ev) => {
        if (!ev) return;
        if (ev.state === 'syncing') setSyncStatusText(ev.message || '正在同步…');
        else if (ev.state === 'error') setSyncStatusText(`同步失败：${ev.message || '未知错误'}`);
        else setSyncStatusText(`${ev.message || '同步完成'}${ev.lastSyncAt ? ` · ${formatSyncTime(ev.lastSyncAt)}` : ''}`);
      });
    }
    if (typeof api.onSyncData === 'function') {
      api.onSyncData((payload) => {
        if (!payload || !payload.data) return;
        applyCloudData(payload.data);
        showToast('云端内容已更新', '已合并其他设备的修改');
      });
    }
  }

  /* ---------------- 提醒（浏览器模式） ---------------- */
  function checkLocalReminders() {
    if (isElectron) return;
    const now = Date.now();
    const fired = [];
    data.notified = data.notified || {};
    const collect = (item, kind) => {
      if (!item || !item.reminder || !item.time) return;
      if (kind === 'todo' && item.done) return;
      const due = new Date(`${item.date}T${item.time}:00`).getTime();
      const key = `${item.date}T${item.time}`;
      if (!due || due > now || now - due > 12 * 3600e3) return;
      if (data.notified[item.id] === key) return;
      data.notified[item.id] = key;
      fired.push({ ...item, kind });
    };
    for (const t of data.todos) collect(t, 'todo');
    for (const m of data.memos || []) collect(m, 'memo');
    if (fired.length) {
      persist();
      fired.forEach((item) =>
        showToast(item.kind === 'memo' ? '备忘录提醒' : '待办提醒', `${item.time} · ${item.title}`)
      );
      beep();
    }
  }

  /* ---------------- Toast / 声音 ---------------- */
  let toastTimer = null;

  function showToast(title, body) {
    const el = $('#toast');
    el.innerHTML = `<strong>${escapeHtml(title)}</strong>${escapeHtml(body)}`;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 5000);
  }

  function beep() {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      const ctx = new Ctx();
      const play = (start, freq) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(0.18, start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.3);
        osc.connect(gain).connect(ctx.destination);
        osc.start(start);
        osc.stop(start + 0.32);
      };
      play(ctx.currentTime, 880);
      play(ctx.currentTime + 0.36, 1180);
      setTimeout(() => ctx.close(), 1200);
    } catch {
      /* 忽略音频错误 */
    }
  }

  /* ---------------- 事件绑定 ---------------- */
  function bindEvents() {
    $('#themeSwitch').addEventListener('click', (e) => {
      const dot = e.target.closest('.theme-dot');
      if (!dot) return;
      data.theme = dot.dataset.theme;
      applyTheme(data.theme);
      persist();
    });

    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.addEventListener('click', () => switchPage(btn.dataset.page));
    });

    $('#btnNew').addEventListener('click', () => {
      if (state.page === 'docs') return newDoc();
      const fallback = state.page === 'completed' ? state.doneAnchor : state.page === 'calendar' ? state.selected : todayKey();
      openModal(null, fallback);
    });

    $('#calPrev').addEventListener('click', () => shiftMonth(-1));
    $('#calNext').addEventListener('click', () => shiftMonth(1));
    $('#calToday').addEventListener('click', () => {
      const now = new Date();
      state.view = { y: now.getFullYear(), m: now.getMonth() };
      state.selected = todayKey();
      renderCalendar();
    });
    $('#calExportBtn').addEventListener('click', openMemoExportModal);

    $('#calGrid').addEventListener('click', (e) => {
      const bar = e.target.closest('.period-bar');
      if (bar) {
        e.stopPropagation();
        const todo = data.todos.find((t) => t.id === bar.dataset.id);
        if (todo) openModal(todo);
        return;
      }
      const cell = e.target.closest('.cal-cell');
      if (!cell) return;
      const key = cell.dataset.date;
      state.selected = key;
      const d = parseKey(key);
      if (d.getMonth() !== state.view.m || d.getFullYear() !== state.view.y) {
        state.view = { y: d.getFullYear(), m: d.getMonth() };
      }
      renderCalendar();
      $('#quickTitle').focus();
    });

    $('#calGrid').addEventListener('dblclick', (e) => {
      const cell = e.target.closest('.cal-cell');
      if (cell) openModal(null, cell.dataset.date);
    });

    $('#dayAddBtn').addEventListener('click', () => openModal(null, state.selected));
    $('#dayMemoAddBtn').addEventListener('click', () => openMemoModal(null, state.selected));
    $('#quickAddForm').addEventListener('submit', (e) => {
      e.preventDefault();
      addQuickTodo();
    });

    const delegateTodo = (e) => {
      const item = e.target.closest('[data-id]');
      if (!item) return;
      const id = item.dataset.id;
      if (state.batchMode && e.currentTarget.id === 'todosList') {
        e.stopPropagation();
        toggleBatchSelect(id);
        return;
      }
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      e.stopPropagation();
      if (btn.dataset.act === 'toggle') toggleTodo(id);
      else if (btn.dataset.act === 'delete') deleteTodo(id);
      else if (btn.dataset.act === 'edit') openModal(data.todos.find((t) => t.id === id));
    };
    $('#dayPendingList').addEventListener('click', delegateTodo);
    $('#dayDoneList').addEventListener('click', delegateTodo);
    $('#todosList').addEventListener('click', delegateTodo);

    const delegateMemo = (e) => {
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      const item = e.target.closest('[data-id]');
      if (!item) return;
      e.stopPropagation();
      const memo = (data.memos || []).find((m) => m.id === item.dataset.id);
      if (!memo) return;
      if (btn.dataset.act === 'delete') deleteMemo(memo.id);
      else if (btn.dataset.act === 'edit') openMemoModal(memo);
    };
    $('#dayMemoList').addEventListener('click', delegateMemo);

    /* ---- 工作总结 ---- */
    $('#doneCalPrev').addEventListener('click', () => shiftDoneMonth(-1));
    $('#doneCalNext').addEventListener('click', () => shiftDoneMonth(1));
    $('#doneCalToday').addEventListener('click', () => {
      const now = new Date();
      state.doneView = { y: now.getFullYear(), m: now.getMonth() };
      state.doneAnchor = todayKey();
      renderCompleted();
    });
    $('#doneCalGrid').addEventListener('click', (e) => {
      const cell = e.target.closest('.cal-cell');
      if (!cell) return;
      state.doneAnchor = cell.dataset.date;
      const d = parseKey(state.doneAnchor);
      state.doneView = { y: d.getFullYear(), m: d.getMonth() };
      renderCompleted();
    });
    $('#doneScope').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-scope]');
      if (!btn) return;
      state.doneScope = btn.dataset.scope;
      renderCompleted();
    });
    $('#donePrev').addEventListener('click', () => shiftDonePeriod(-1));
    $('#doneNext').addEventListener('click', () => shiftDonePeriod(1));
    $('#doneReportBtn').addEventListener('click', () => {
      setAiPanel(true);
      $('#aiInput').value = doneReportPrompt();
      autoGrowInput();
      $('#aiInput').focus();
    });
    $('#doneList').addEventListener('click', (e) => {
      const item = e.target.closest('.done-item');
      if (!item) return;
      const todo = data.todos.find((t) => t.id === item.dataset.id);
      if (todo) openModal(todo);
    });
    $('#reportList').addEventListener('click', (e) => {
      const item = e.target.closest('.report-item');
      if (item) openReport(item.dataset.reportId);
    });
    $('#reportMask').addEventListener('click', closeReport);
    $('#reportCloseBtn').addEventListener('click', closeReport);
    $('#reportToDocBtn').addEventListener('click', reportToDoc);
    $('#reportDeleteBtn').addEventListener('click', deleteReport);

    $('#filters').addEventListener('click', (e) => {
      const chip = e.target.closest('.chip');
      if (!chip) return;
      state.filter = chip.dataset.filter;
      state.pageIndex = 1;
      state.batchSel.clear();
      document.querySelectorAll('#filters .chip').forEach((c) => c.classList.toggle('is-active', c === chip));
      renderTodos();
    });

    $('#searchInput').addEventListener('input', (e) => {
      state.query = e.target.value;
      state.pageIndex = 1;
      state.batchSel.clear();
      renderTodos();
    });

    $('#todosExportBtn').addEventListener('click', openExportModal);
    $('#todosBatchBtn').addEventListener('click', () => setBatchMode(!state.batchMode));
    $('#batchSelectPage').addEventListener('click', batchSelectPage);
    $('#batchSelectAll').addEventListener('click', batchSelectAll);
    $('#batchCancel').addEventListener('click', () => setBatchMode(false));
    $('#batchComplete').addEventListener('click', completeBatchSelected);
    $('#exportMask').addEventListener('click', closeExportModal);
    $('#exportCancel').addEventListener('click', closeExportModal);
    $('#exportScope').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-scope]');
      if (!btn) return;
      exportState.scope = btn.dataset.scope;
      document.querySelectorAll('#exportScope button').forEach((b) => b.classList.toggle('is-active', b === btn));
      updateExportSummary();
    });
    $('#exportDate').addEventListener('change', () => {
      const value = $('#exportDate').value;
      if (!value) return;
      exportState.anchor = value;
      updateExportSummary();
    });
    $('#exportForm').addEventListener('submit', (e) => {
      e.preventDefault();
      submitExport();
    });

    $('#memoExportMask').addEventListener('click', closeMemoExportModal);
    $('#memoExportCancel').addEventListener('click', closeMemoExportModal);
    $('#memoExportScope').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-scope]');
      if (!btn) return;
      memoExportState.scope = btn.dataset.scope;
      document.querySelectorAll('#memoExportScope button').forEach((b) => b.classList.toggle('is-active', b === btn));
      updateMemoExportSummary();
    });
    $('#memoExportDate').addEventListener('change', () => {
      const value = $('#memoExportDate').value;
      if (!value) return;
      memoExportState.anchor = value;
      updateMemoExportSummary();
    });
    $('#memoExportForm').addEventListener('submit', (e) => {
      e.preventDefault();
      submitMemoExport();
    });

    $('#pagerPrev').addEventListener('click', () => {
      state.pageIndex -= 1;
      renderTodos();
    });
    $('#pagerNext').addEventListener('click', () => {
      state.pageIndex += 1;
      renderTodos();
    });
    $('#pagerPages').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-page-num]');
      if (!btn) return;
      state.pageIndex = Number(btn.dataset.pageNum);
      renderTodos();
    });
    $('#pageSize').addEventListener('change', (e) => {
      state.pageSize = Number(e.target.value);
      state.pageIndex = 1;
      renderTodos();
    });

    /* ---- 文档 ---- */
    $('#docNewBtn').addEventListener('click', newDoc);
    $('#docEmptyNew').addEventListener('click', newDoc);
    $('#docDelete').addEventListener('click', deleteDoc);

    $('#catAddTopBtn').addEventListener('click', () => {
      const name = window.prompt('新建顶级分类：');
      if (name) addCategory(name, null);
    });

    /* 树形容器：事件委托 */
    $('#docTree').addEventListener('click', (e) => {
      // 展开/折叠
      const exp = e.target.closest('[data-expand]');
      if (exp) {
        const id = exp.dataset.expand;
        if (state.docCollapsed.has(id)) state.docCollapsed.delete(id);
        else state.docCollapsed.add(id);
        renderDocList();
        return;
      }
      // 重命名按钮
      const renameBtn = e.target.closest('[data-cat-rename]');
      if (renameBtn) {
        e.stopPropagation();
        const id = renameBtn.dataset.catRename;
        const c = docCategories().find((x) => x.id === id);
        if (!c) return;
        const n = window.prompt('重命名分类：', c.name);
        if (n && n.trim() && n.trim() !== c.name) renameCategory(id, n.trim());
        return;
      }
      // 子分类按钮
      const subBtn = e.target.closest('[data-subcat]');
      if (subBtn) {
        e.stopPropagation();
        const parentId = subBtn.dataset.subcat;
        const name = window.prompt('新建子分类：');
        if (name) addCategory(name, parentId);
        return;
      }
      // 分类行：选中 + 展开
      const catRow = e.target.closest('[data-cat]');
      if (catRow) {
        const id = catRow.dataset.cat;
        state.docCategory = id;
        state.docPage = 1;
        // 如果没展开，自动展开
        if (state.docCollapsed.has(id)) state.docCollapsed.delete(id);
        renderDocList();
        renderDocEditor();
        return;
      }
      // 文档行
      const docRow = e.target.closest('[data-doc]');
      if (docRow) {
        selectDoc(docRow.dataset.doc);
      }
    });

    /* 扁平列表（搜索结果） */
    $('#docList')?.addEventListener('click', (e) => {
      const item = e.target.closest('[data-doc]');
      if (item) selectDoc(item.dataset.doc);
    });

    $('#docPrev').addEventListener('click', () => {
      state.docPage -= 1;
      renderDocList();
    });
    $('#docNext').addEventListener('click', () => {
      state.docPage += 1;
      renderDocList();
    });

    $('#docSearch').addEventListener('input', (e) => {
      state.docQuery = e.target.value;
      state.docPage = 1;
      renderDocList();
    });

    /* 右键菜单 */
    $('#docTree').addEventListener('contextmenu', (e) => {
      const catRow = e.target.closest('.tree-cat-row[data-cat]');
      if (!catRow) return;
      e.preventDefault();
      const id = catRow.dataset.cat;
      if (id === '__all__' || id === '__none__') return; // 虚拟分组不可右键
      state.ctxCatId = id;
      const menu = $('#treeCtxMenu');
      menu.classList.remove('hidden');
      menu.style.left = `${e.clientX}px`;
      menu.style.top = `${e.clientY}px`;
    });

    $('#treeCtxMenu').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-cmd]');
      if (!btn) return;
      const cmd = btn.dataset.cmd;
      const id = state.ctxCatId;
      $('#treeCtxMenu').classList.add('hidden');
      state.ctxCatId = null;
      if (!id) return;
      if (cmd === 'add-sub') {
        const name = window.prompt('新建子分类：');
        if (name) addCategory(name, id);
      } else if (cmd === 'rename') {
        const c = docCategories().find((x) => x.id === id);
        if (!c) return;
        const n = window.prompt('重命名分类：', c.name);
        if (n && n.trim() && n.trim() !== c.name) renameCategory(id, n.trim());
      } else if (cmd === 'add-doc') {
        state.docCategory = id;
        newDoc();
      } else if (cmd === 'delete') {
        deleteCategory(id);
      }
    });

    // 点击外部关闭右键菜单
    document.addEventListener('click', (e) => {
      const menu = $('#treeCtxMenu');
      if (!menu.classList.contains('hidden') && !menu.contains(e.target)) {
        menu.classList.add('hidden');
        state.ctxCatId = null;
      }
    });

    $('#docTitle').addEventListener('input', (e) => {
      const doc = currentDoc();
      if (!doc) return;
      doc.title = e.target.value;
      doc.updatedAt = new Date().toISOString();
      persist();
      renderDocList();
      markDocDirty();
    });
    $('#docTitle').addEventListener('blur', (e) => {
      const doc = currentDoc();
      if (!doc) return;
      if (!e.target.value.trim()) {
        doc.title = '未命名文档';
        e.target.value = doc.title;
        persist();
        renderDocList();
      }
    });

    $('#docCategory').addEventListener('change', (e) => {
      const doc = currentDoc();
      if (!doc) return;
      doc.categoryId = e.target.value || null;
      doc.updatedAt = new Date().toISOString();
      persist();
      renderDocList();
    });

    $('#docMode').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-mode]');
      if (!btn) return;
      state.docMode = btn.dataset.mode;
      applyDocMode();
      if (state.docMode !== 'edit') updatePreview();
    });

    $('#mdToolbar').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-md]');
      if (btn) handleMdAction(btn.dataset.md);
    });

    $('#mdSource').addEventListener('input', onDocInput);

    // 粘贴图片
    const taEl = $('#mdSource');
    const pickImages = (list) => Array.from(list || []).filter((f) => f && /^image\//.test(f.type));
    taEl.addEventListener('paste', (e) => {
      const dt = e.clipboardData;
      if (!dt) return;
      const fromItems = Array.from(dt.items || [])
        .filter((it) => it.kind === 'file' && /^image\//.test(it.type))
        .map((it) => it.getAsFile())
        .filter(Boolean);
      const files = pickImages(dt.files).length ? pickImages(dt.files) : fromItems;
      if (!files.length) return;
      e.preventDefault();
      files.forEach((f) => insertImageFromFile(f));
    });

    // 拖拽图片
    taEl.addEventListener('dragover', (e) => {
      if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) {
        e.preventDefault();
        taEl.classList.add('drag-over');
      }
    });
    taEl.addEventListener('dragleave', () => taEl.classList.remove('drag-over'));
    taEl.addEventListener('drop', (e) => {
      e.preventDefault();
      taEl.classList.remove('drag-over');
      pickImages(e.dataTransfer ? e.dataTransfer.files : []).forEach((f) => insertImageFromFile(f));
    });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', (e) => e.preventDefault());

    $('#docExport').addEventListener('change', (e) => {
      const format = e.target.value;
      e.target.value = '';
      if (format) exportDoc(format);
    });

    $('#tableCancel').addEventListener('click', () => $('#tableModal').classList.add('hidden'));
    $('#tableModalMask').addEventListener('click', () => $('#tableModal').classList.add('hidden'));
    $('#tableForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const rows = Math.min(20, Math.max(1, Number($('#tableRows').value) || 1));
      const cols = Math.min(8, Math.max(1, Number($('#tableCols').value) || 1));
      $('#tableModal').classList.add('hidden');
      insertTable(rows, cols);
    });

    $('#fPriority').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-priority]');
      if (btn) setPriority(btn.dataset.priority);
    });
    $('#fColor').addEventListener('click', (e) => {
      const btn = e.target.closest('.color-choice');
      if (!btn) return;
      setModalColor(btn.dataset.color || '');
    });

    $('#todoForm').addEventListener('submit', submitModal);
    $('#btnCancel').addEventListener('click', closeModal);
    $('#modalMask').addEventListener('click', closeModal);

    $('#memoForm').addEventListener('submit', submitMemo);
    $('#memoCancel').addEventListener('click', closeMemoModal);
    $('#memoMask').addEventListener('click', closeMemoModal);
    $('#memoTime').addEventListener('input', syncMemoReminder);
    $('#memoTime').addEventListener('change', syncMemoReminder);
    $('#memoReminder').addEventListener('change', () => {
      memoReminderTouched = true;
    });

    $('#settingsBtn').addEventListener('click', openSettings);
    $('#settingsMask').addEventListener('click', closeSettings);
    $('#settingsClose').addEventListener('click', closeSettings);
    $('#startupToggle').addEventListener('change', toggleStartup);
    $('#closeToTrayToggle').addEventListener('change', toggleCloseToTray);
    $('#syncSaveBtn').addEventListener('click', () => saveSyncForm());
    $('#syncTestBtn').addEventListener('click', testSyncSettings);
    $('#syncNowBtn').addEventListener('click', syncNowManual);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (!$('#modal').classList.contains('hidden')) closeModal();
        if (!$('#memoModal').classList.contains('hidden')) closeMemoModal();
        if (!$('#memoExportModal').classList.contains('hidden')) closeMemoExportModal();
        if (!$('#settingsModal').classList.contains('hidden')) closeSettings();
        if (!$('#updateModal').classList.contains('hidden')) closeUpdateModal();
        if (!$('#tableModal').classList.contains('hidden')) $('#tableModal').classList.add('hidden');
        if (!$('#aiSettingsModal').classList.contains('hidden')) closeAiSettings();
        if (!$('#aiSaveModal').classList.contains('hidden')) $('#aiSaveModal').classList.add('hidden');
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        if (state.page === 'docs') newDoc();
        else openModal(null, state.selected);
      }
    });

    bindAiUi();
    bindPet();
    bindAssistantEvents();
    bindSyncEvents();
    bindUpdateEvents();
  }

  function shiftMonth(delta) {
    const d = new Date(state.view.y, state.view.m + delta, 1);
    state.view = { y: d.getFullYear(), m: d.getMonth() };
    renderCalendar();
  }

  /* ---------------- 启动 ---------------- */
  async function init() {
    try {
      const loaded = await api.load();
      data = {
        version: 1,
        theme: ['blue', 'khaki', 'mint'].includes(loaded?.theme) ? loaded.theme : 'blue',
        todos: Array.isArray(loaded?.todos) ? loaded.todos : [],
        memos: Array.isArray(loaded?.memos) ? loaded.memos : [],
        docs: Array.isArray(loaded?.docs) ? loaded.docs : [],
        docCategories: (Array.isArray(loaded?.docCategories) ? loaded.docCategories : []).map((c) => ({ ...c, parentId: c.parentId || null })),
        reviews: Array.isArray(loaded?.reviews) ? loaded.reviews : [],
        notified: loaded?.notified || {},
        assistant: normalizeAssistant(loaded?.assistant),
        syncMeta: normalizeSyncMetaLocal(loaded?.syncMeta)
      };
    } catch (err) {
      showToast('加载数据失败', String(err.message || err));
    }

    applyTheme(data.theme);
    bindEvents();
    switchPage('calendar');
    renderAll();
    setInterval(renderClock, 1000);
    renderDocs();
    renderAiSessions();
    renderAiMessages();
    applyPetPosition();

    api.onReminder((list) => {
      if (!Array.isArray(list) || !list.length) return;
      // 系统提示音已由主进程播放，这里只负责页面内的 Toast 与刷新
      list.forEach((item) =>
        showToast(item.kind === 'memo' ? '备忘录提醒' : '待办提醒', `${item.time} · ${item.title}`)
      );
      renderAll();
    });

    if (!isElectron) {
      setInterval(checkLocalReminders, 15 * 1000);
      setTimeout(checkLocalReminders, 1500);
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
