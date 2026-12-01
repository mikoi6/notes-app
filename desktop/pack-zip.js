/* 把 dist/win-unpacked 打成「解压出来就是一个文件夹」的 zip。
 *
 * electron-builder 自带的 zip target 会把 72 个文件平铺在压缩包根目录，
 * 用户解压后桌面一片狼藉。这里要的是外面套一层 Notes-vX.Y.Z/。
 *
 * 做法上不走「复制到临时目录 → 压缩 → 删临时目录」：那会白白复制 270MB，
 * 而且某些环境对「一次删 50 个以上文件」有拦截。改成临时改名，
 * 让 7z 的条目路径自然带上文件夹名，压完再改回来。
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const pkg = require('./package.json');
const folder = 'Notes-v' + pkg.version;
const dist = path.join(__dirname, 'dist');
const unpacked = path.join(dist, 'win-unpacked');
const renamed = path.join(dist, folder);
const finalZip = path.join(dist, 'notes-v' + pkg.version + '-win.zip');
const tmpZip = path.join(dist, '.packing.zip');

if (!fs.existsSync(unpacked)) {
  console.error('[pack] 找不到 dist/win-unpacked，先跑 electron-builder');
  process.exit(1);
}

const sevenZip = require('7zip-bin').path7za;

// 上回中断可能留下改过名的目录
if (fs.existsSync(renamed)) fs.rmSync(renamed, { recursive: true, force: true });

console.log('[pack] 临时重命名 win-unpacked → ' + folder);
fs.renameSync(unpacked, renamed);

try {
  console.log('[pack] 压缩中（约 270 MB，需要一分钟左右）…');
  if (fs.existsSync(tmpZip)) fs.rmSync(tmpZip, { force: true });
  /* 排除运行过一次才会出现的文件。要在打包前跑过 --smoke，
     win-unpacked 里就会多出 data.json 和截图，跟着进包等于把调试数据发给用户 */
  const skip = ['data.json', 'data.json.tmp', 'smoke.png', 'app.log']
    .map(f => '-x!' + folder + '/' + f);
  execFileSync(sevenZip, ['a', '-tzip', '-mx=7', tmpZip, folder].concat(skip), {
    cwd: dist,
    stdio: 'inherit'
  });
  if (fs.existsSync(finalZip)) fs.rmSync(finalZip, { force: true });
  fs.renameSync(tmpZip, finalZip);
} finally {
  // 不管成功失败都把目录名改回去，免得下次构建找不到 win-unpacked
  fs.renameSync(renamed, unpacked);
}

const mb = (fs.statSync(finalZip).size / 1024 / 1024).toFixed(1);
console.log('[pack] 完成：' + finalZip + '（' + mb + ' MB）');
