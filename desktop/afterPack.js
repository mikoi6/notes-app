/* afterPack 钩子：把图标和版本信息嵌进 Notes.exe。
 *
 * electron-builder 本来会用 winCodeSign 包里的 rcedit 干这件事，
 * 但那个包解压时要在 Windows 上创建指向 macOS dylib 的符号链接，
 * 没开「开发者模式」就会失败（"客户端没有所需的特权"），而且每次换下载源
 * 缓存 key 还会变，根本追不完。所以索性自带一份 rcedit 直接改。
 */
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

exports.default = async function afterPack(context) {
  const exe = path.join(context.appOutDir, 'Notes.exe');
  const rcedit = path.join(__dirname, 'tools', 'rcedit.exe');
  const icon = path.join(__dirname, 'icon.ico');

  if (!fs.existsSync(exe)) {
    console.warn('[afterPack] 找不到 exe，跳过：' + exe);
    return;
  }
  if (!fs.existsSync(rcedit) || !fs.existsSync(icon)) {
    console.warn('[afterPack] 缺 rcedit 或图标，跳过嵌入');
    return;
  }

  const pkg = require('./package.json');
  execFileSync(rcedit, [
    exe,
    '--set-icon', icon,
    '--set-file-version', pkg.version + '.0',
    '--set-product-version', pkg.version,
    '--set-version-string', 'ProductName', 'Notes',
    '--set-version-string', 'FileDescription', 'Notes 便签',
    '--set-version-string', 'CompanyName', 'mikoi6'
  ], { stdio: 'inherit' });

  console.log('[afterPack] 图标与版本信息已写入 exe');
};
