const test = require('node:test');
const assert = require('node:assert');
const {
  normalizeVersion,
  compareVersions,
  isNewer,
  parseRelease,
  pickAsset,
  normalizeUpdateConfig,
  normalizeDownloadProxies,
  buildDownloadUrls
} = require('./update-core');

test('版本号解析支持 v 前缀', () => {
  assert.deepStrictEqual(normalizeVersion('v1.6.0'), [1, 6, 0]);
  assert.deepStrictEqual(normalizeVersion('2.0.10'), [2, 0, 10]);
  assert.strictEqual(normalizeVersion('abc'), null);
});

test('版本比较按数值而非字符串', () => {
  assert.strictEqual(compareVersions('1.10.0', '1.9.9'), 1);
  assert.strictEqual(compareVersions('1.6.0', 'v1.6.0'), 0);
  assert.strictEqual(compareVersions('1.5.0', '1.6.0'), -1);
  assert.strictEqual(isNewer('1.7.0', '1.6.0'), true);
  assert.strictEqual(isNewer('1.6.0', '1.6.0'), false);
});

test('解析 GitHub Release 返回', () => {
  const rel = parseRelease({
    tag_name: 'v1.7.0',
    body: '更新说明',
    html_url: 'https://github.com/x/y/releases/tag/v1.7.0',
    assets: [
      { name: 'PersonalWorkbench-Setup-1.7.0.exe', browser_download_url: 'https://e/setup.exe', size: 100 },
      { name: 'PersonalWorkbench-1.7.0-arm64.dmg', browser_download_url: 'https://e/arm.dmg', size: 200 }
    ]
  });
  assert.strictEqual(rel.version, '1.7.0');
  assert.strictEqual(rel.assets.length, 2);
  assert.strictEqual(rel.pageUrl, 'https://github.com/x/y/releases/tag/v1.7.0');
  assert.strictEqual(parseRelease({ tag_name: 'nope' }), null);
});

test('Windows 优先选择 Setup 安装器', () => {
  const rel = parseRelease({
    tag_name: 'v1.7.0',
    assets: [
      { name: 'PersonalWorkbench-1.7.0.exe', browser_download_url: 'u1' },
      { name: 'PersonalWorkbench-Setup-1.7.0.exe', browser_download_url: 'u2' }
    ]
  });
  assert.strictEqual(pickAsset(rel, 'win32', 'x64').url, 'u2');
});

test('macOS 按架构挑选 dmg', () => {
  const rel = parseRelease({
    tag_name: 'v1.7.0',
    assets: [
      { name: 'PersonalWorkbench-1.7.0-x64.dmg', browser_download_url: 'intel' },
      { name: 'PersonalWorkbench-1.7.0-arm64.dmg', browser_download_url: 'apple' }
    ]
  });
  assert.strictEqual(pickAsset(rel, 'darwin', 'arm64').url, 'apple');
  assert.strictEqual(pickAsset(rel, 'darwin', 'x64').url, 'intel');
});

test('macOS 缺少同架构 dmg 时回退到同架构 zip，不跨架构选 dmg', () => {
  const rel = parseRelease({
    tag_name: 'v1.7.0',
    assets: [
      { name: 'PersonalWorkbench-1.7.0-arm64.dmg', browser_download_url: 'apple-dmg' },
      { name: 'PersonalWorkbench-1.7.0-arm64.zip', browser_download_url: 'apple-zip' },
      { name: 'PersonalWorkbench-1.7.0-x64.zip', browser_download_url: 'intel-zip' }
    ]
  });
  assert.strictEqual(pickAsset(rel, 'darwin', 'x64').url, 'intel-zip');
  assert.strictEqual(pickAsset(rel, 'darwin', 'arm64').url, 'apple-dmg');
});

test('无匹配资产时返回 null', () => {
  const rel = parseRelease({ tag_name: 'v1.7.0', assets: [{ name: 'readme.txt', browser_download_url: 'u' }] });
  assert.strictEqual(pickAsset(rel, 'win32', 'x64'), null);
});

test('更新配置归一化与默认值', () => {
  const cfg = normalizeUpdateConfig({ enabled: false, token: '  abc  ', skippedVersion: 'v1.6.0' });
  assert.strictEqual(cfg.enabled, false);
  assert.strictEqual(cfg.token, 'abc');
  assert.strictEqual(cfg.skippedVersion, '1.6.0');
  assert.strictEqual(cfg.downloadProxy, '');
  assert.match(cfg.sourceUrl, /^https:\/\/api\.github\.com/);
});

test('加速前缀补全协议与斜杠并去重', () => {
  const list = normalizeDownloadProxies('ghproxy.net, https://gh-proxy.com/ ; ghproxy.net');
  assert.deepStrictEqual(list, ['https://ghproxy.net/', 'https://gh-proxy.com/']);
  assert.deepStrictEqual(normalizeDownloadProxies(''), []);
});

test('下载候选地址：直连在前，加速依次回退', () => {
  const asset = { name: 'a.exe', url: 'https://github.com/x/a.exe', apiUrl: 'https://api.github.com/a', size: 1 };
  const plain = buildDownloadUrls(asset, 'ghproxy.net', false);
  assert.strictEqual(plain[0].mode, 'direct');
  assert.strictEqual(plain[1].url, 'https://ghproxy.net/https://github.com/x/a.exe');
  assert.strictEqual(plain[1].mode, 'proxy');

  const withToken = buildDownloadUrls(asset, '', true);
  assert.strictEqual(withToken[0].mode, 'api');
  assert.strictEqual(withToken[0].url, 'https://api.github.com/a');
  assert.strictEqual(withToken[1].mode, 'direct');
});
