/* 启动器：清掉 ELECTRON_RUN_AS_NODE 再拉起 Electron。
 * 某些环境（比如宿主本身就是 Electron 应用时）会带这个变量，
 * 一旦为 1，electron.exe 会退化成纯 Node 跑，require('electron') 只拿到一个路径字符串，
 * 主进程里 app 就是 undefined。自己 spawn 一份干净环境最省事。 */
const { spawn } = require('node:child_process');
const path = require('node:path');

const exe = require('electron'); // npm 包在 Node 下导出的是可执行文件路径
const env = Object.assign({}, process.env);
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(exe, [path.join(__dirname, '..')].concat(process.argv.slice(2)), {
  stdio: 'inherit',
  env
});

child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code == null ? 0 : code);
});
