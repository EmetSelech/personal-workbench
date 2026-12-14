'use strict';

/*
 * 个人工作台同步服务（零依赖，Node.js >= 18）
 *
 * 启动：
 *   SYNC_TOKEN=你的访问令牌 node sync-server.js
 *
 * 常用环境变量：
 *   PORT          监听端口，默认 8787
 *   HOST          监听地址，默认 0.0.0.0
 *   SYNC_TOKEN    访问令牌，必填，需与客户端一致
 *   DATA_DIR      数据目录，默认 ./data
 *   MAX_BODY_MB   JSON 请求体上限，默认 64
 *   TLS_CERT      HTTPS 证书路径（可选）
 *   TLS_KEY       HTTPS 私钥路径（可选）
 */

const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '0.0.0.0';
const TOKEN = String(process.env.SYNC_TOKEN || '');
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const IMAGES_DIR = path.join(DATA_DIR, 'images');
const UPDATES_DIR = path.join(DATA_DIR, 'updates');
const UPDATE_INDEX = path.join(UPDATES_DIR, 'index.json');
const MAX_BODY = Math.max(1, Number(process.env.MAX_BODY_MB || 64)) * 1024 * 1024;
const MAX_IMAGE = 32 * 1024 * 1024;
const MAX_UPDATE = Math.max(1, Number(process.env.MAX_UPDATE_MB || 200)) * 1024 * 1024;
const NAME_RE = /^[A-Za-z0-9._-]+$/;

if (!TOKEN) {
  console.error('缺少 SYNC_TOKEN，请先设置访问令牌后再启动。');
  process.exit(1);
}

fs.mkdirSync(IMAGES_DIR, { recursive: true });
fs.mkdirSync(UPDATES_DIR, { recursive: true });

function readState() {
  try {
    const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    return {
      revision: Number(raw.revision) || 0,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
      data: raw.data === undefined ? null : raw.data
    };
  } catch {
    return { revision: 0, updatedAt: '', data: null };
  }
}

let state = readState();

function persistState() {
  const tmp = `${STATE_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state), 'utf8');
  fs.renameSync(tmp, STATE_FILE);
}

function listImages() {
  try {
    return fs
      .readdirSync(IMAGES_DIR)
      .filter((name) => NAME_RE.test(name))
      .map((name) => {
        const st = fs.statSync(path.join(IMAGES_DIR, name));
        return { name, size: st.size };
      });
  } catch {
    return [];
  }
}

function mimeOf(name) {
  const ext = path.extname(name).toLowerCase();
  return (
    { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp' }[
      ext
    ] || 'application/octet-stream'
  );
}

/* ---------- 更新包镜像 ---------- */
function readUpdateIndex() {
  try {
    const raw = JSON.parse(fs.readFileSync(UPDATE_INDEX, 'utf8'));
    if (Array.isArray(raw.assets)) return raw.assets.filter((item) => item && NAME_RE.test(item.name));
  } catch {
    /* 索引不存在 */
  }
  return [];
}

function writeUpdateIndex(assets) {
  const tmp = `${UPDATE_INDEX}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ assets }, null, 2), 'utf8');
  fs.renameSync(tmp, UPDATE_INDEX);
}

function updateMetaOf(name, size, sha256) {
  const version = (name.match(/(\d+\.\d+\.\d+)/) || [])[1] || '';
  const ext = path.extname(name).toLowerCase();
  const platform = ext === '.exe' ? 'win32' : ext === '.dmg' || ext === '.zip' ? 'darwin' : ext === '.appimage' ? 'linux' : '';
  const arch = /arm64/i.test(name) ? 'arm64' : /(x64|amd64|intel)/i.test(name) ? 'x64' : '';
  const kind = /setup/i.test(name) ? 'installer' : 'portable';
  return { name, size, sha256, version, platform, arch, kind, uploadedAt: new Date().toISOString() };
}

function listUpdates() {
  return readUpdateIndex().map((item) => {
    const file = path.join(UPDATES_DIR, item.name);
    try {
      return { ...item, size: fs.statSync(file).size };
    } catch {
      return item;
    }
  });
}

function sendJson(res, status, body) {
  const buf = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': buf.length,
    'Cache-Control': 'no-store'
  });
  res.end(buf);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        const err = new Error('请求体过大');
        err.status = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function authorized(req) {
  const header = String(req.headers.authorization || '');
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) return false;
  const given = Buffer.from(match[1].trim());
  const expected = Buffer.from(TOKEN);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

async function handle(req, res) {
  const url = new URL(req.url || '/', 'http://localhost');
  const pathname = url.pathname;

  if (!authorized(req)) {
    sendJson(res, 401, { ok: false, error: '访问令牌不正确' });
    return;
  }

  if (pathname === '/api/health' && req.method === 'GET') {
    sendJson(res, 200, {
      ok: true,
      service: 'personal-workbench-sync',
      version: 1,
      revision: state.revision,
      images: listImages().length,
      updates: readUpdateIndex().length
    });
    return;
  }

  if (pathname === '/api/state' && req.method === 'GET') {
    sendJson(res, 200, {
      ok: true,
      revision: state.revision,
      updatedAt: state.updatedAt,
      data: state.data,
      images: listImages()
    });
    return;
  }

  if (pathname === '/api/state' && req.method === 'PUT') {
    let payload;
    try {
      payload = JSON.parse((await readBody(req, MAX_BODY)).toString('utf8'));
    } catch (err) {
      sendJson(res, err && err.status ? err.status : 400, {
        ok: false,
        error: err && err.status === 413 ? '数据过大' : '请求格式错误'
      });
      return;
    }
    const baseRevision = Number(payload && payload.baseRevision) || 0;
    if (baseRevision !== state.revision) {
      sendJson(res, 409, {
        ok: false,
        error: '版本冲突',
        revision: state.revision,
        updatedAt: state.updatedAt,
        data: state.data,
        images: listImages()
      });
      return;
    }
    if (!payload || !payload.data || typeof payload.data !== 'object') {
      sendJson(res, 400, { ok: false, error: '缺少 data' });
      return;
    }
    state = {
      revision: state.revision + 1,
      updatedAt: new Date().toISOString(),
      data: payload.data
    };
    persistState();
    sendJson(res, 200, { ok: true, revision: state.revision, updatedAt: state.updatedAt });
    return;
  }

  /* ---------- 更新包镜像 ---------- */
  if (pathname === '/api/updates' && req.method === 'GET') {
    sendJson(res, 200, { ok: true, assets: listUpdates() });
    return;
  }

  const updateMatch = pathname.match(/^\/api\/updates\/([^/]+)$/);
  if (updateMatch) {
    let name;
    try {
      name = decodeURIComponent(updateMatch[1]);
    } catch {
      sendJson(res, 400, { ok: false, error: '文件名不合法' });
      return;
    }
    if (!NAME_RE.test(name)) {
      sendJson(res, 400, { ok: false, error: '文件名不合法' });
      return;
    }
    const file = path.join(UPDATES_DIR, name);

    if (req.method === 'GET') {
      if (!fs.existsSync(file)) {
        sendJson(res, 404, { ok: false, error: '更新包不存在' });
        return;
      }
      const st = fs.statSync(file);
      const common = {
        'Content-Type': 'application/octet-stream',
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store',
        'Content-Disposition': `attachment; filename="${encodeURIComponent(name)}"`
      };
      const range = String(req.headers.range || '');
      const match = range.match(/^bytes=(\d*)-(\d*)$/);
      if (match) {
        let start = match[1] ? Number(match[1]) : 0;
        let end = match[2] ? Number(match[2]) : st.size - 1;
        if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= st.size) {
          res.writeHead(416, { ...common, 'Content-Range': `bytes */${st.size}` });
          res.end();
          return;
        }
        end = Math.min(end, st.size - 1);
        res.writeHead(206, {
          ...common,
          'Content-Length': end - start + 1,
          'Content-Range': `bytes ${start}-${end}/${st.size}`
        });
        fs.createReadStream(file, { start, end }).pipe(res);
        return;
      }
      res.writeHead(200, { ...common, 'Content-Length': st.size });
      fs.createReadStream(file).pipe(res);
      return;
    }

    if (req.method === 'PUT') {
      try {
        const buf = await readBody(req, MAX_UPDATE);
        if (!buf.length) {
          sendJson(res, 400, { ok: false, error: '空文件' });
          return;
        }
        const tmp = `${file}.tmp`;
        fs.writeFileSync(tmp, buf);
        fs.renameSync(tmp, file);
        const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
        const meta = updateMetaOf(name, buf.length, sha256);
        const assets = readUpdateIndex().filter((item) => item.name !== name);
        assets.unshift(meta);
        assets.sort((a, b) => String(b.uploadedAt).localeCompare(String(a.uploadedAt)));
        writeUpdateIndex(assets);
        sendJson(res, 200, { ok: true, asset: meta });
      } catch (err) {
        sendJson(res, err && err.status ? err.status : 500, {
          ok: false,
          error: err && err.status === 413 ? '更新包过大' : '写入失败'
        });
      }
      return;
    }
  }

  const imageMatch = pathname.match(/^\/api\/images\/([^/]+)$/);
  if (imageMatch) {
    let name;
    try {
      name = decodeURIComponent(imageMatch[1]);
    } catch {
      sendJson(res, 400, { ok: false, error: '文件名不合法' });
      return;
    }
    if (!NAME_RE.test(name)) {
      sendJson(res, 400, { ok: false, error: '文件名不合法' });
      return;
    }
    const file = path.join(IMAGES_DIR, name);

    if (req.method === 'GET') {
      if (!fs.existsSync(file)) {
        sendJson(res, 404, { ok: false, error: '图片不存在' });
        return;
      }
      const st = fs.statSync(file);
      res.writeHead(200, { 'Content-Type': mimeOf(name), 'Content-Length': st.size });
      fs.createReadStream(file).pipe(res);
      return;
    }

    if (req.method === 'PUT') {
      try {
        const buf = await readBody(req, MAX_IMAGE);
        if (!buf.length) {
          sendJson(res, 400, { ok: false, error: '空文件' });
          return;
        }
        const tmp = `${file}.tmp`;
        fs.writeFileSync(tmp, buf);
        fs.renameSync(tmp, file);
        sendJson(res, 200, { ok: true, name, size: buf.length });
      } catch (err) {
        sendJson(res, err && err.status ? err.status : 500, {
          ok: false,
          error: err && err.status === 413 ? '图片过大' : '写入失败'
        });
      }
      return;
    }
  }

  sendJson(res, 404, { ok: false, error: '接口不存在' });
}

const handler = (req, res) => {
  handle(req, res).catch((err) => {
    console.error('请求处理失败:', err);
    if (!res.headersSent) sendJson(res, 500, { ok: false, error: '服务器内部错误' });
    else res.end();
  });
};

const useTls = process.env.TLS_CERT && process.env.TLS_KEY;
const server = useTls
  ? https.createServer(
      {
        cert: fs.readFileSync(process.env.TLS_CERT),
        key: fs.readFileSync(process.env.TLS_KEY)
      },
      handler
    )
  : http.createServer(handler);

server.listen(PORT, HOST, () => {
  console.log(`个人工作台同步服务已启动：${useTls ? 'https' : 'http'}://${HOST}:${PORT}`);
  console.log(`数据目录：${DATA_DIR}`);
  console.log(`当前版本号：${state.revision}`);
});
