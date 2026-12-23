// 版本更新相关的纯函数：版本比较、发布信息解析、安装包选择。
// 不依赖 Electron，便于用 node --test 做宿主测试。

function normalizeVersion(input) {
  const text = String(input == null ? '' : input).trim().replace(/^v/i, '');
  const match = text.match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareVersions(a, b) {
  const left = normalizeVersion(a) || [0, 0, 0];
  const right = normalizeVersion(b) || [0, 0, 0];
  for (let i = 0; i < 3; i += 1) {
    if (left[i] > right[i]) return 1;
    if (left[i] < right[i]) return -1;
  }
  return 0;
}

function isNewer(candidate, current) {
  return compareVersions(candidate, current) > 0;
}

// 把 GitHub Releases API 的返回整理成应用需要的结构
function parseRelease(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const tag = String(raw.tag_name || raw.version || '').trim();
  const version = tag.replace(/^v/i, '');
  if (!normalizeVersion(version)) return null;
  const assets = Array.isArray(raw.assets)
    ? raw.assets
        .filter((a) => a && a.name && (a.browser_download_url || a.url))
        .map((a) => ({
          name: String(a.name),
          url: String(a.browser_download_url || a.url),
          // 私有仓库需要用 API 地址 + Accept: application/octet-stream 才能下载
          apiUrl: String(a.url || ''),
          size: Number(a.size) || 0
        }))
    : [];
  return {
    version,
    tag,
    notes: String(raw.body || ''),
    publishedAt: String(raw.published_at || ''),
    pageUrl: String(raw.html_url || ''),
    prerelease: !!raw.prerelease,
    assets
  };
}

// 按平台/架构挑安装包：Windows 优先 Setup 安装器，macOS 按架构挑 dmg
function pickAsset(release, platform, arch) {
  if (!release || !Array.isArray(release.assets) || release.assets.length === 0) return null;
  const assets = release.assets;

  if (platform === 'win32') {
    return (
      assets.find((a) => /-Setup-[\d.]+\.exe$/i.test(a.name)) ||
      assets.find((a) => /Setup.*\.exe$/i.test(a.name)) ||
      assets.find((a) => /\.exe$/i.test(a.name)) ||
      null
    );
  }

  if (platform === 'darwin') {
    const isArm = arch === 'arm64';
    const archPattern = isArm ? /arm64/i : /x64|intel/i;
    const dmgs = assets.filter((a) => /\.dmg$/i.test(a.name));
    const zips = assets.filter((a) => /\.zip$/i.test(a.name));
    // 优先同架构的 dmg，其次同架构的 zip；不支持架构的安装包只在没有 zip 时兜底
    return (
      dmgs.find((a) => archPattern.test(a.name)) ||
      zips.find((a) => archPattern.test(a.name)) ||
      zips[0] ||
      dmgs[0] ||
      null
    );
  }

  return assets.find((a) => /\.AppImage$/i.test(a.name)) || null;
}

function defaultUpdateConfig() {
  return {
    enabled: true,
    autoCheck: true,
    sourceUrl: 'https://api.github.com/repos/EmetSelech/personal-workbench/releases/latest',
    token: '',
    downloadProxy: '',
    mirrorUrl: '',
    mirrorToken: '',
    mirrorEnabled: true,
    skippedVersion: '',
    lastCheckAt: '',
    latestVersion: ''
  };
}

function normalizeUpdateConfig(raw) {
  const base = defaultUpdateConfig();
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    enabled: src.enabled !== false,
    autoCheck: src.autoCheck !== false,
    sourceUrl: typeof src.sourceUrl === 'string' && src.sourceUrl.trim() ? src.sourceUrl.trim() : base.sourceUrl,
    token: typeof src.token === 'string' ? src.token.trim() : '',
    downloadProxy: typeof src.downloadProxy === 'string' ? src.downloadProxy.trim() : '',
    mirrorUrl: typeof src.mirrorUrl === 'string' ? src.mirrorUrl.trim() : '',
    mirrorToken: typeof src.mirrorToken === 'string' ? src.mirrorToken.trim() : '',
    mirrorEnabled: src.mirrorEnabled !== false,
    skippedVersion: typeof src.skippedVersion === 'string' ? src.skippedVersion.replace(/^v/i, '').trim() : '',
    lastCheckAt: typeof src.lastCheckAt === 'string' ? src.lastCheckAt : '',
    latestVersion: typeof src.latestVersion === 'string' ? src.latestVersion : ''
  };
}

// 把用户填写的加速前缀整理成规范 URL 列表（支持逗号/换行分隔多个）
function normalizeDownloadProxies(raw) {
  const parts = String(raw || '')
    .split(/[\s,;，；]+/)
    .map((item) => item.trim())
    .filter(Boolean);
  const out = [];
  for (const part of parts) {
    let url = part;
    if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
    if (!url.endsWith('/')) url += '/';
    if (!out.includes(url)) out.push(url);
  }
  return out;
}

/**
 * 生成下载候选地址：直连优先，其次逐个加速前缀。
 * 私有仓库的资产必须走 API 地址，放在最前。
 */
function buildDownloadUrls(asset, proxyText, useApi) {
  if (!asset) return [];
  const candidates = [];
  if (useApi && asset.apiUrl) candidates.push({ url: asset.apiUrl, mode: 'api' });
  if (asset.url) {
    candidates.push({ url: asset.url, mode: 'direct' });
    for (const proxy of normalizeDownloadProxies(proxyText)) {
      candidates.push({ url: `${proxy}${asset.url}`, mode: 'proxy', proxy });
    }
  }
  return candidates;
}

module.exports = {
  normalizeVersion,
  compareVersions,
  isNewer,
  parseRelease,
  pickAsset,
  defaultUpdateConfig,
  normalizeUpdateConfig,
  normalizeDownloadProxies,
  buildDownloadUrls
};
