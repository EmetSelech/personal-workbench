const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

const PORT = 18787;
const TOKEN = 'test-token';
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-srv-'));
const ASSET = 'PersonalWorkbench-Setup-1.8.1.exe';
const PAYLOAD = crypto.randomBytes(4096);

let child;

function request(method, pathname, { body, headers = {}, token = TOKEN } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: PORT,
        method,
        path: pathname,
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}),
          ...headers
        }
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      }
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

before(async () => {
  child = spawn(process.execPath, [path.join(__dirname, 'sync-server.js')], {
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', SYNC_TOKEN: TOKEN, DATA_DIR },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const deadline = Date.now() + 15000;
  for (;;) {
    try {
      const res = await request('GET', '/api/health');
      if (res.status === 200) return;
    } catch {
      /* 等待启动 */
    }
    if (Date.now() > deadline) throw new Error('同步服务启动超时');
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
});

after(() => {
  if (child) child.kill();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

test('健康检查包含更新包数量', async () => {
  const res = await request('GET', '/api/health');
  assert.strictEqual(res.status, 200);
  assert.strictEqual(JSON.parse(res.body).updates, 0);
});

test('上传更新包后写入索引并返回 sha256', async () => {
  const res = await request('PUT', `/api/updates/${encodeURIComponent(ASSET)}`, { body: PAYLOAD });
  assert.strictEqual(res.status, 200);
  const { asset } = JSON.parse(res.body);
  assert.strictEqual(asset.version, '1.8.1');
  assert.strictEqual(asset.platform, 'win32');
  assert.strictEqual(asset.kind, 'installer');
  assert.strictEqual(asset.size, PAYLOAD.length);
  assert.strictEqual(asset.sha256, crypto.createHash('sha256').update(PAYLOAD).digest('hex'));

  const list = await request('GET', '/api/updates');
  const assets = JSON.parse(list.body).assets;
  assert.ok(assets.some((item) => item.name === ASSET && item.sha256 === asset.sha256));
});

test('下载更新包内容一致', async () => {
  const res = await request('GET', `/api/updates/${encodeURIComponent(ASSET)}`);
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.headers['accept-ranges'], 'bytes');
  assert.ok(res.body.equals(PAYLOAD));
});

test('支持断点续传 Range 请求', async () => {
  const res = await request('GET', `/api/updates/${encodeURIComponent(ASSET)}`, { headers: { Range: 'bytes=100-199' } });
  assert.strictEqual(res.status, 206);
  assert.strictEqual(res.headers['content-range'], `bytes 100-199/${PAYLOAD.length}`);
  assert.ok(res.body.equals(PAYLOAD.slice(100, 200)));
});

test('令牌错误返回 401', async () => {
  const res = await request('GET', '/api/updates', { token: 'wrong-token' });
  assert.strictEqual(res.status, 401);
});

test('非法文件名被拒绝', async () => {
  const res = await request('PUT', `/api/updates/${encodeURIComponent('../evil.exe')}`, { body: Buffer.from('x') });
  assert.strictEqual(res.status, 400);
});
