/* 把仓库根目录的 index.html 复制到 desktop/，顺带校验版本号一致。
   页面永远只有一份源文件，壳里这份是构建产物，别手改。 */
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const src = path.join(root, 'index.html');
const dst = path.join(__dirname, 'index.html');

const html = fs.readFileSync(src, 'utf8');
const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));

const m = html.match(/const APP_VERSION\s*=\s*'([^']+)'/);
const pageVer = m ? m[1] : '(未找到)';
if (pageVer !== pkg.version) {
  console.error('[sync] 版本号不一致：index.html = ' + pageVer + '，package.json = ' + pkg.version);
  process.exit(1);
}

fs.copyFileSync(src, dst);
console.log('[sync] index.html → desktop/ (' + (html.length / 1024).toFixed(0) + ' KB, v' + pageVer + ')');
