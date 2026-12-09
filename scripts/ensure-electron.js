// 确保 Electron 二进制已安装。
// 新版 Node 下官方 install.js 可能只解压出部分文件，这里在检测失败时用 7zip 重新解压缓存包。
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const electronDir = path.join(root, 'node_modules', 'electron');
const installScript = path.join(electronDir, 'install.js');
const distDir = path.join(electronDir, 'dist');
const platformPath =
  process.platform === 'win32'
    ? 'electron.exe'
    : process.platform === 'darwin'
      ? 'Electron.app/Contents/MacOS/Electron'
      : 'electron';
const binary = path.join(distDir, platformPath);
const pathFile = path.join(electronDir, 'path.txt');
const fallbackMirror = 'https://npmmirror.com/mirrors/electron/';

function isInstalled() {
  return fs.existsSync(binary) && fs.existsSync(pathFile);
}

function runInstall(extraArgs, extraEnv) {
  return spawnSync(process.execPath, [...extraArgs, installScript], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, ...extraEnv }
  });
}

async function extractCachedZip() {
  const { downloadArtifact } = require(require.resolve('@electron/get', { paths: [electronDir] }));
  const electronPackage = require(path.join(electronDir, 'package.json'));
  const zip = await downloadArtifact({
    version: electronPackage.version,
    artifactName: 'electron',
    platform: process.platform,
    arch: process.arch,
    checksums: require(path.join(electronDir, 'checksums.json'))
  });

  const sevenZip = require('7zip-bin').path7za;
  fs.rmSync(distDir, { recursive: true, force: true });
  fs.mkdirSync(distDir, { recursive: true });
  const result = spawnSync(sevenZip, ['x', zip, `-o${distDir}`, '-y'], { encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`7zip 解压失败: ${(result.stderr || result.stdout || '').trim()}`);
  }
  fs.writeFileSync(pathFile, platformPath);
}

(async () => {
  // 生产安装（--omit=dev）没有 electron，不阻断安装流程
  if (!fs.existsSync(electronDir)) return;
  if (isInstalled()) return;

  console.log('[ensure-electron] 正在准备 Electron 运行时...');
  const attempts = [];

  // 1. 先走官方安装脚本，正常网络和 Node 版本会直接成功
  const first = runInstall([], {});
  if (isInstalled()) return;
  attempts.push((first.stderr || first.stdout || '').trim());

  // 2. 使用系统证书库并回退镜像重试，解决部分 Windows 证书链问题
  const mirror = process.env.ELECTRON_MIRROR || fallbackMirror;
  process.env.ELECTRON_MIRROR = mirror;
  const second = runInstall(['--use-system-ca'], { ELECTRON_MIRROR: mirror });
  if (isInstalled()) return;
  attempts.push((second.stderr || second.stdout || '').trim());

  // 3. 官方解压失败时，用 7zip 解压已经下载好的缓存包
  try {
    await extractCachedZip();
  } catch (err) {
    console.error('[ensure-electron] Electron 安装失败:', err.message);
    const detail = attempts.filter(Boolean).join('\n').trim();
    if (detail) console.error(detail);
    console.error('请检查网络，或设置 ELECTRON_MIRROR 后重新运行 npm ci。');
    process.exit(1);
  }

  if (!isInstalled()) {
    console.error('[ensure-electron] 解压后仍未找到 Electron 可执行文件');
    process.exit(1);
  }
  console.log('[ensure-electron] Electron 运行时已就绪。');
})();
