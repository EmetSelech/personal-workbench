'use strict';

/*
 * 云端同步核心：只做纯数据计算，不依赖 Electron，便于宿主测试。
 * 规则：
 * - 每条数据用 _syncAt（或 updatedAt/createdAt）判断新旧，较新者胜出；
 * - 删除通过 syncMeta.deleted 墓碑记录，避免其他设备把已删数据重新合并回来；
 * - 主题与 AI 服务商设置分别记录更新时间；
 * - 设备本地状态（notified、pet、activeSessionId）不参与同步。
 */

const TOMBSTONE_TTL_DAYS = 180;
const DAY_MS = 86400000;

const COLLECTIONS = [
  { key: 'todos', prefix: 'todo' },
  { key: 'memos', prefix: 'memo' },
  { key: 'docs', prefix: 'doc' },
  { key: 'docCategories', prefix: 'category' },
  { key: 'reviews', prefix: 'review' }
];

const ASSISTANT_COLLECTIONS = [
  { key: 'memory', prefix: 'memory' },
  { key: 'sessions', prefix: 'session' }
];

function toTime(value) {
  const t = Date.parse(typeof value === 'string' ? value : '');
  return Number.isFinite(t) ? t : 0;
}

function laterIso(a, b) {
  if (toTime(b) > toTime(a)) return b;
  return a || b || '';
}

function emptySyncMeta() {
  return { deleted: {}, themeUpdatedAt: '', providerUpdatedAt: '' };
}

function normalizeSyncMeta(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const meta = emptySyncMeta();
  const cutoff = Date.now() - TOMBSTONE_TTL_DAYS * DAY_MS;
  const deleted = src.deleted && typeof src.deleted === 'object' ? src.deleted : {};
  for (const [key, value] of Object.entries(deleted)) {
    if (!/^(todo|memo|doc|category|review|memory|session):[^:]+$/.test(key)) continue;
    const t = toTime(value);
    if (!t || t < cutoff) continue;
    const iso = new Date(t).toISOString();
    if (!meta.deleted[key] || toTime(meta.deleted[key]) < t) meta.deleted[key] = iso;
  }
  meta.themeUpdatedAt = typeof src.themeUpdatedAt === 'string' ? src.themeUpdatedAt : '';
  meta.providerUpdatedAt = typeof src.providerUpdatedAt === 'string' ? src.providerUpdatedAt : '';
  return meta;
}

function mergeDeleted(a, b) {
  const out = {};
  for (const src of [a, b]) {
    if (!src || typeof src !== 'object') continue;
    for (const [key, value] of Object.entries(src)) {
      const t = toTime(value);
      if (!t) continue;
      if (!out[key] || toTime(out[key]) < t) out[key] = new Date(t).toISOString();
    }
  }
  return out;
}

function itemTime(item) {
  if (!item || typeof item !== 'object') return 0;
  return Math.max(toTime(item._syncAt), toTime(item.updatedAt), toTime(item.createdAt));
}

function stripMeta(item) {
  const copy = { ...item };
  delete copy._syncAt;
  return copy;
}

function mergeList(localList, remoteList, prefix, deleted) {
  const items = new Map();
  const order = [];
  const put = (item) => {
    if (!item || typeof item !== 'object' || item.id == null) return;
    const id = String(item.id);
    if (!items.has(id)) order.push(id);
    const prev = items.get(id);
    if (!prev || itemTime(item) > itemTime(prev)) items.set(id, item);
  };
  for (const item of Array.isArray(localList) ? localList : []) put(item);
  for (const item of Array.isArray(remoteList) ? remoteList : []) put(item);

  const result = [];
  for (const id of order) {
    const item = items.get(id);
    const tombstone = deleted[`${prefix}:${id}`];
    if (tombstone && toTime(tombstone) >= itemTime(item)) continue;
    result.push(item);
  }
  return result;
}

function chooseScalar(localValue, remoteValue, localAt, remoteAt, fallback) {
  const lt = toTime(localAt);
  const rt = toTime(remoteAt);
  if (rt > lt) return remoteValue === undefined ? fallback : remoteValue;
  if (lt > rt) return localValue === undefined ? fallback : localValue;
  return localValue === undefined ? (remoteValue === undefined ? fallback : remoteValue) : localValue;
}

function toSyncPayload(source) {
  const d = source && typeof source === 'object' ? source : {};
  const a = d.assistant && typeof d.assistant === 'object' ? d.assistant : {};
  return {
    version: 1,
    theme: ['blue', 'khaki', 'mint'].includes(d.theme) ? d.theme : 'blue',
    todos: Array.isArray(d.todos) ? d.todos : [],
    memos: Array.isArray(d.memos) ? d.memos : [],
    docs: Array.isArray(d.docs) ? d.docs : [],
    docCategories: Array.isArray(d.docCategories) ? d.docCategories : [],
    reviews: Array.isArray(d.reviews) ? d.reviews : [],
    assistant: {
      provider: a.provider && typeof a.provider === 'object' ? a.provider : {},
      memory: Array.isArray(a.memory) ? a.memory : [],
      sessions: Array.isArray(a.sessions) ? a.sessions : []
    },
    syncMeta: normalizeSyncMeta(d.syncMeta)
  };
}

function mergeSync(local, remote) {
  const l = toSyncPayload(local);
  const r = toSyncPayload(remote);
  const lMeta = l.syncMeta;
  const rMeta = r.syncMeta;
  const deleted = mergeDeleted(lMeta.deleted, rMeta.deleted);
  const meta = {
    deleted,
    themeUpdatedAt: laterIso(lMeta.themeUpdatedAt, rMeta.themeUpdatedAt),
    providerUpdatedAt: laterIso(lMeta.providerUpdatedAt, rMeta.providerUpdatedAt)
  };

  const merged = {
    version: 1,
    theme: chooseScalar(l.theme, r.theme, lMeta.themeUpdatedAt, rMeta.themeUpdatedAt, 'blue'),
    todos: mergeList(l.todos, r.todos, 'todo', deleted),
    memos: mergeList(l.memos, r.memos, 'memo', deleted),
    docs: mergeList(l.docs, r.docs, 'doc', deleted),
    docCategories: mergeList(l.docCategories, r.docCategories, 'category', deleted),
    reviews: mergeList(l.reviews, r.reviews, 'review', deleted),
    assistant: {
      provider: chooseScalar(l.assistant.provider, r.assistant.provider, lMeta.providerUpdatedAt, rMeta.providerUpdatedAt, {}),
      memory: mergeList(l.assistant.memory, r.assistant.memory, 'memory', deleted),
      sessions: mergeList(l.assistant.sessions, r.assistant.sessions, 'session', deleted)
    },
    syncMeta: meta
  };
  return merged;
}

/**
 * 比较上次已保存的数据与本次数据，补充 _syncAt 与删除墓碑。
 * 返回 { data, changed }，changed 表示是否有需要上传的同步变化。
 */
function stampSyncMeta(prev, next, now) {
  const stamp = now || new Date().toISOString();
  const prevData = prev && typeof prev === 'object' ? prev : {};
  const nextData = next && typeof next === 'object' ? next : {};
  const prevMeta = normalizeSyncMeta(prevData.syncMeta);
  const nextMeta = normalizeSyncMeta(nextData.syncMeta);
  const meta = {
    deleted: mergeDeleted(prevMeta.deleted, nextMeta.deleted),
    themeUpdatedAt: laterIso(prevMeta.themeUpdatedAt, nextMeta.themeUpdatedAt),
    providerUpdatedAt: laterIso(prevMeta.providerUpdatedAt, nextMeta.providerUpdatedAt)
  };
  let changed = false;

  const stampList = (prevList, nextList, prefix) => {
    const prevMap = new Map();
    for (const item of Array.isArray(prevList) ? prevList : []) {
      if (item && item.id != null) prevMap.set(String(item.id), item);
    }
    const seen = new Set();
    const out = [];
    for (const item of Array.isArray(nextList) ? nextList : []) {
      if (!item || typeof item !== 'object' || item.id == null) continue;
      const id = String(item.id);
      seen.add(id);
      const prior = prevMap.get(id);
      let syncAt = prior && typeof prior._syncAt === 'string' ? prior._syncAt : '';
      if (!prior) {
        syncAt = stamp;
        changed = true;
      } else if (JSON.stringify(stripMeta(prior)) !== JSON.stringify(stripMeta(item))) {
        syncAt = stamp;
        changed = true;
      }
      if (!syncAt) {
        syncAt = stamp;
        changed = true;
      }
      out.push({ ...item, _syncAt: syncAt });
    }
    for (const id of prevMap.keys()) {
      if (seen.has(id)) continue;
      meta.deleted[`${prefix}:${id}`] = stamp;
      changed = true;
    }
    return out;
  };

  const stamped = { ...nextData, syncMeta: meta };
  for (const { key, prefix } of COLLECTIONS) {
    stamped[key] = stampList(prevData[key], nextData[key], prefix);
  }

  const prevAssistant = prevData.assistant && typeof prevData.assistant === 'object' ? prevData.assistant : {};
  const nextAssistant = nextData.assistant && typeof nextData.assistant === 'object' ? nextData.assistant : {};
  const assistant = { ...nextAssistant };
  for (const { key, prefix } of ASSISTANT_COLLECTIONS) {
    assistant[key] = stampList(prevAssistant[key], nextAssistant[key], prefix);
  }
  stamped.assistant = assistant;

  if (JSON.stringify(prevAssistant.provider || {}) !== JSON.stringify(nextAssistant.provider || {})) {
    meta.providerUpdatedAt = laterIso(meta.providerUpdatedAt, stamp);
    changed = true;
  }
  if ((prevData.theme || 'blue') !== (nextData.theme || 'blue')) {
    meta.themeUpdatedAt = laterIso(meta.themeUpdatedAt, stamp);
    changed = true;
  }

  return { data: stamped, changed };
}

module.exports = {
  TOMBSTONE_TTL_DAYS,
  emptySyncMeta,
  normalizeSyncMeta,
  mergeSync,
  stampSyncMeta,
  toSyncPayload
};
