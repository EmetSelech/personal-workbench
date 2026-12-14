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
    const dmgs = assets.filter((a) => /\.dmg$/i.test(a.name));
    const preferred = isArm ? dmgs.find((a) => /arm64/i.test(a.name)) : dmgs.find((a) => /x64|intel/i.test(a.name));
    return preferred || dmgs[0] || assets.find((a) => /\.zip$/i.test(a.name)) || null;
  }

  return assets.find((a) => /\.AppImage$/i.test(a.name)) || null;
}

function defaultUpdateConfig() {
  return {
    enabled: true,
    autoCheck: true,
    sourceUrl: 'https://api.github.com/repos/EmetSelech/personal-workbench/releases/latest',
    token: '',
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
    skippedVersion: typeof src.skippedVersion === 'string' ? src.skippedVersion.replace(/^v/i, '').trim() : '',
    lastCheckAt: typeof src.lastCheckAt === 'string' ? src.lastCheckAt : '',
    latestVersion: typeof src.latestVersion === 'string' ? src.latestVersion : ''
  };
}

module.exports = {
  normalizeVersion,
  compareVersions,
  isNewer,
  parseRelease,
  pickAsset,
  defaultUpdateConfig,
  normalizeUpdateConfig
};
