'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mergeSync, stampSyncMeta, toSyncPayload } = require('./sync-core');

const iso = (value) => new Date(value).toISOString();

function baseData() {
  return {
    version: 1,
    theme: 'blue',
    todos: [],
    memos: [],
    docs: [],
    docCategories: [],
    notified: {},
    assistant: {
      provider: { baseUrl: 'https://api.openai.com/v1', apiKey: '', model: 'gpt-4o-mini' },
      memory: [],
      sessions: [],
      activeSessionId: null,
      pet: { x: 1, y: 2 }
    },
    syncMeta: { deleted: {}, themeUpdatedAt: '', providerUpdatedAt: '' }
  };
}

test('较新的待办编辑胜出', () => {
  const local = baseData();
  local.todos = [{ id: 't1', title: '本地旧标题', date: '2026-12-09', createdAt: iso('2026-12-01'), _syncAt: iso('2026-12-05') }];
  const remote = baseData();
  remote.todos = [{ id: 't1', title: '云端新标题', date: '2026-12-09', createdAt: iso('2026-12-01'), _syncAt: iso('2026-12-08') }];

  const merged = mergeSync(local, remote);
  assert.equal(merged.todos.length, 1);
  assert.equal(merged.todos[0].title, '云端新标题');
});

test('删除墓碑不会让旧数据复活', () => {
  const local = baseData();
  local.syncMeta.deleted = { 'todo:t1': iso('2026-12-08T10:00:00Z') };
  const remote = baseData();
  remote.todos = [{ id: 't1', title: '旧待办', date: '2026-12-09', createdAt: iso('2026-12-01'), _syncAt: iso('2026-12-07') }];

  const merged = mergeSync(local, remote);
  assert.equal(merged.todos.length, 0);
  assert.ok(merged.syncMeta.deleted['todo:t1']);
});

test('删除后较新的编辑可以恢复条目', () => {
  const local = baseData();
  local.syncMeta.deleted = { 'todo:t1': iso('2026-12-08T10:00:00Z') };
  const remote = baseData();
  remote.todos = [
    { id: 't1', title: '重新编辑', date: '2026-12-09', createdAt: iso('2026-12-01'), _syncAt: iso('2026-12-08T11:00:00Z') }
  ];

  const merged = mergeSync(local, remote);
  assert.equal(merged.todos.length, 1);
  assert.equal(merged.todos[0].title, '重新编辑');
});

test('主题与 AI 服务商按更新时间合并', () => {
  const local = baseData();
  local.theme = 'blue';
  local.syncMeta.themeUpdatedAt = iso('2026-12-05');
  local.assistant.provider.apiKey = 'old-key';
  local.syncMeta.providerUpdatedAt = iso('2026-12-05');

  const remote = baseData();
  remote.theme = 'mint';
  remote.syncMeta.themeUpdatedAt = iso('2026-12-08');
  remote.assistant.provider.apiKey = 'new-key';
  remote.syncMeta.providerUpdatedAt = iso('2026-12-08');

  const merged = mergeSync(local, remote);
  assert.equal(merged.theme, 'mint');
  assert.equal(merged.assistant.provider.apiKey, 'new-key');
});

test('文档按 id 合并并保持本地顺序', () => {
  const local = baseData();
  local.docs = [
    { id: 'd1', title: '一', content: '旧内容', updatedAt: iso('2026-12-01'), _syncAt: iso('2026-12-01') },
    { id: 'd2', title: '二', content: '本地', updatedAt: iso('2026-12-02'), _syncAt: iso('2026-12-02') }
  ];
  const remote = baseData();
  remote.docs = [
    { id: 'd1', title: '一', content: '新内容', updatedAt: iso('2026-12-08'), _syncAt: iso('2026-12-08') },
    { id: 'd3', title: '三', content: '云端', updatedAt: iso('2026-12-03'), _syncAt: iso('2026-12-03') }
  ];

  const merged = mergeSync(local, remote);
  assert.deepEqual(
    merged.docs.map((d) => d.id),
    ['d1', 'd2', 'd3']
  );
  assert.equal(merged.docs[0].content, '新内容');
});

test('保存时标记修改与删除，并记录墓碑', () => {
  const prev = baseData();
  prev.todos = [
    { id: 'a', title: 'A', date: '2026-12-09', createdAt: iso('2026-12-01'), _syncAt: iso('2026-12-02') },
    { id: 'b', title: 'B', date: '2026-12-09', createdAt: iso('2026-12-01'), _syncAt: iso('2026-12-02') }
  ];
  const next = JSON.parse(JSON.stringify(prev));
  next.todos = [{ ...next.todos[0], title: 'A2' }];
  const now = '2026-12-09T12:00:00.000Z';

  const result = stampSyncMeta(prev, next, now);
  assert.equal(result.changed, true);
  assert.equal(result.data.todos[0]._syncAt, now);
  assert.equal(result.data.syncMeta.deleted['todo:b'], now);
});

test('没有变化时不重新打时间戳', () => {
  const prev = baseData();
  prev.todos = [{ id: 'a', title: 'A', date: '2026-12-09', createdAt: iso('2026-12-01'), _syncAt: iso('2026-12-02') }];
  const next = JSON.parse(JSON.stringify(prev));

  const result = stampSyncMeta(prev, next, '2026-12-09T12:00:00.000Z');
  assert.equal(result.changed, false);
  assert.equal(result.data.todos[0]._syncAt, prev.todos[0]._syncAt);
});

test('同步载荷不包含设备本地状态', () => {
  const payload = toSyncPayload(baseData());
  assert.equal(payload.notified, undefined);
  assert.equal(payload.assistant.pet, undefined);
  assert.equal(payload.assistant.activeSessionId, undefined);
});

test('周期总结按 id 合并并保留较新内容', () => {
  const local = baseData();
  local.reviews = [
    { id: 'r1', period: 'week', start: '2026-12-01', end: '2026-12-07', title: '本地周报', content: '旧', createdAt: iso('2026-12-07'), _syncAt: iso('2026-12-07') }
  ];
  const remote = baseData();
  remote.reviews = [
    { id: 'r1', period: 'week', start: '2026-12-01', end: '2026-12-07', title: '云端周报', content: '新', createdAt: iso('2026-12-07'), _syncAt: iso('2026-12-08') },
    { id: 'r2', period: 'month', start: '2026-12-01', end: '2026-12-31', title: '月报', content: '月', createdAt: iso('2026-12-08'), _syncAt: iso('2026-12-08') }
  ];

  const merged = mergeSync(local, remote);
  assert.deepEqual(
    merged.reviews.map((r) => r.id),
    ['r1', 'r2']
  );
  assert.equal(merged.reviews[0].content, '新');
});

test('保存时给周期总结打时间戳并记录删除墓碑', () => {
  const prev = baseData();
  prev.reviews = [{ id: 'r1', period: 'week', title: '周报', _syncAt: iso('2026-12-02') }];
  const next = JSON.parse(JSON.stringify(prev));
  next.reviews = [];
  const now = '2026-12-09T12:00:00.000Z';

  const result = stampSyncMeta(prev, next, now);
  assert.equal(result.changed, true);
  assert.equal(result.data.syncMeta.deleted['review:r1'], now);
});
