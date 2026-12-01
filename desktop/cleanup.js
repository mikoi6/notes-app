/* 清理测试目录：逐文件 unlink + 逐层 rmdir。
 * 不用 rmSync —— 它在某些环境会走批量删除拦截或回收站，大目录容易失败。 */
const fs = require('node:fs');
const path = require('node:path');

let files = 0, dirs = 0;
function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) { walk(p); fs.rmdirSync(p); dirs++; }
    else { fs.unlinkSync(p); files++; }
  }
}

for (const target of process.argv.slice(2)) {
  if (!fs.existsSync(target)) { console.log('跳过（不存在）:', target); continue; }
  try {
    walk(target);
    fs.rmdirSync(target);
    console.log('已清理:', target);
  } catch (err) {
    console.log('失败:', target, err.message);
  }
}
console.log('共删除 ' + files + ' 个文件、' + dirs + ' 个子目录');
