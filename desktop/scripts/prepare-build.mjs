/**
 * 打包前把「桌面壳 + 共享核心 + 工具 + 许可证」复制到 desktop/.build-stage/，
 * 保持 desktop/main.js 里的相对路径可用：
 *
 *   .build-stage/
 *     package.json        ← 应用清单（main 指向 desktop/main.js，build 配置在里面）
 *     desktop/{main.js, preload.cjs, renderer/}
 *     core/ lib/ assets/ build/ LICENSE
 *
 * 然后：electron-builder --projectDir .build-stage --win
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP = path.resolve(HERE, '..');
const ROOT = path.resolve(DESKTOP, '..');
const STAGE = path.join(DESKTOP, '.build-stage');

function need(p) {
  if (!fs.existsSync(p)) throw new Error('缺少打包输入：' + p);
  return p;
}
const copy = (from, to) => fs.cpSync(need(from), to, { recursive: true, force: true });

fs.rmSync(STAGE, { recursive: true, force: true });
fs.mkdirSync(STAGE, { recursive: true });

copy(path.join(DESKTOP, 'main.js'), path.join(STAGE, 'desktop', 'main.js'));
copy(path.join(DESKTOP, 'tool-updater.js'), path.join(STAGE, 'desktop', 'tool-updater.js'));
copy(path.join(DESKTOP, 'ai.js'), path.join(STAGE, 'desktop', 'ai.js'));
copy(path.join(DESKTOP, 'ai-provider.js'), path.join(STAGE, 'desktop', 'ai-provider.js'));
copy(path.join(DESKTOP, 'aria2.js'), path.join(STAGE, 'desktop', 'aria2.js'));
copy(path.join(DESKTOP, 'float.js'), path.join(STAGE, 'desktop', 'float.js'));
copy(path.join(DESKTOP, 'float-geometry.js'), path.join(STAGE, 'desktop', 'float-geometry.js'));
copy(path.join(DESKTOP, 'preload.cjs'), path.join(STAGE, 'desktop', 'preload.cjs'));
copy(path.join(DESKTOP, 'renderer'), path.join(STAGE, 'desktop', 'renderer'));
copy(path.join(DESKTOP, 'resources', 'bin'), path.join(STAGE, 'desktop', 'resources', 'bin'));
// 内置解压器只带 win/x64 的 7za.exe（从 devDependency 7zip-bin 取）；
// 不再把整个 7zip-bin（含 linux/mac/arm64 等全平台二进制）打进 asar.unpacked
const zaSrc = path.join(DESKTOP, 'node_modules', '7zip-bin', 'win', 'x64', '7za.exe');
if (!fs.existsSync(zaSrc)) throw new Error('缺少 7za.exe（请先在 desktop 目录 npm install）：' + zaSrc);
fs.copyFileSync(zaSrc, path.join(STAGE, 'desktop', 'resources', 'bin', '7za.exe'));
copy(path.join(DESKTOP, 'resources', 'licenses'), path.join(STAGE, 'desktop', 'resources', 'licenses'));
copy(path.join(DESKTOP, 'build', 'icon.ico'), path.join(STAGE, 'build', 'icon.ico'));
copy(path.join(ROOT, 'core'), path.join(STAGE, 'core'));
copy(path.join(ROOT, 'tools'), path.join(STAGE, 'tools'));
copy(path.join(ROOT, 'lib'), path.join(STAGE, 'lib'));
copy(path.join(ROOT, 'assets'), path.join(STAGE, 'assets'));
copy(path.join(ROOT, 'LICENSE'), path.join(STAGE, 'LICENSE'));

const pkg = JSON.parse(fs.readFileSync(path.join(DESKTOP, 'package.json'), 'utf8'));
const appPkg = {
  name: pkg.name,
  version: pkg.version,
  private: true,
  description: pkg.description,
  author: '琉璃羽Ryuribana',
  license: 'MIT',
  main: 'desktop/main.js',
  type: 'module',
  dependencies: pkg.dependencies || {},
  build: {
    appId: 'com.nakinashi.dsh-mikan.desktop',
    productName: '追番助手',
    copyright: 'Copyright © 2026 琉璃羽Ryuribana',
    electronVersion: '44.11.5',
    directories: { output: '../dist', buildResources: 'build' },
    files: [
      'package.json',
      'desktop/**/*',
      '!desktop/resources/**',
      'core/**/*',
      'tools/**/*',
      'lib/**/*',
      'assets/**/*',
      'build/**/*',
      'LICENSE',
    ],
    extraResources: [
      { from: 'desktop/resources/bin', to: 'bin', filter: ['**/*'] },
      { from: 'desktop/resources/licenses', to: 'licenses', filter: ['**/*'] },
    ],
    asar: true,
    publish: [{ provider: 'github', owner: 'nakinashi', repo: 'dsh-mikan' }],
    win: {
      target: [{ target: 'nsis', arch: ['x64'] }, { target: 'zip', arch: ['x64'] }],
      icon: 'build/icon.ico',
      // 只留中英文语言包，locales 从 ~48MB 降到 ~3MB
      electronLanguages: ['zh-CN', 'en-US'],
    },
    nsis: {
      oneClick: false,
      perMachine: false,
      allowToChangeInstallationDirectory: true,
      createDesktopShortcut: true,
      createStartMenuShortcut: true,
      shortcutName: '追番助手',
      // 自动更新的 latest.yml 里用的路径是 `${name}-setup-${version}.exe`（GitHub 安全的 ASCII 名），
      // 这里让本地产物名与之一致，上传 Release 时不用改名。
      artifactName: 'dsh-mikan-desktop-setup-${version}.${ext}',
    },
    // GitHub Release 会剔除非 ASCII 字符，产物名保持 ASCII，和 Release 资产一致
    artifactName: 'dsh-mikan-desktop-${version}-portable.${ext}',
  },
};
fs.writeFileSync(path.join(STAGE, 'package.json'), JSON.stringify(appPkg, null, 2), 'utf8');

console.log('  staged: ' + STAGE);
console.log('  version ' + pkg.version + ' | bundled bin: ' + fs.readdirSync(path.join(STAGE, 'desktop', 'resources', 'bin')).filter((f) => f.endsWith('.exe')).join(', '));
