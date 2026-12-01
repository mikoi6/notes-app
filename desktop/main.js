/* 便签 · 桌面版主进程
 *
 * 设计要点：
 * 1. 数据落 data.json 而不是 localStorage —— 便携、可备份、可手改。
 * 2. 便携优先：exe 放哪，数据就在哪；目录不可写时退到 AppData。
 * 3. 复用页面里的 window.AndroidBridge 契约（saveFile / saveTree），
 *    页面因此一行不用改就能在桌面上导出文件。
 */
const { app, BrowserWindow, Menu, dialog, ipcMain, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

/* ---------- 诊断日志：写到固定的 AppData，便携版临时目录退出时会被删掉 ---------- */
let LOG_FILE = null;
function log(...args) {
  if (!LOG_FILE) {
    try { LOG_FILE = path.join(app.getPath('userData'), 'app.log'); } catch (e) { return; }
  }
  try { fs.appendFileSync(LOG_FILE, new Date().toISOString() + ' ' + args.join(' ') + '\n'); } catch (e) {}
}
log('==== 启动 ====');
log('argv=', JSON.stringify(process.argv));
log('isPackaged=', app.isPackaged);
log('PORTABLE_EXECUTABLE_DIR=', process.env.PORTABLE_EXECUTABLE_DIR || '(空)');
log('exe=', app.getPath('exe'));

/* ---------- 数据目录 ---------- */
function pickDataDir() {
  // 开发态：放 desktop/.devdata，别污染 node_modules
  if (!app.isPackaged) {
    const devDir = path.join(__dirname, '.devdata');
    try { fs.mkdirSync(devDir, { recursive: true }); } catch (e) {}
    return devDir;
  }

  const tries = [];
  // portable 单文件 exe 会自解压到临时目录运行，真实位置只有这个变量知道
  if (process.env.PORTABLE_EXECUTABLE_DIR) tries.push(process.env.PORTABLE_EXECUTABLE_DIR);
  tries.push(path.dirname(app.getPath('exe')));
  tries.push(app.getPath('userData'));

  for (const dir of tries) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      const probe = path.join(dir, '.write-probe');
      fs.writeFileSync(probe, '1');
      fs.unlinkSync(probe);
      return dir;
    } catch (e) { /* 换个地方继续试 */ }
  }
  return app.getPath('userData');
}

const DATA_DIR = pickDataDir();
const DATA_FILE = path.join(DATA_DIR, 'data.json');
log('DATA_DIR=', DATA_DIR, '可写=', (() => { try { fs.accessSync(DATA_DIR, fs.constants.W_OK); return true; } catch (e) { return false; } })());

/* ---------- 读写：先写临时文件再改名，避免写一半断电留下半个 JSON ---------- */
function readData() {
  try {
    return fs.readFileSync(DATA_FILE, 'utf8');
  } catch (e) {
    return null; // 不存在就返回 null，页面会退回到 localStorage（首次迁移用）
  }
}

function writeData(text) {
  try {
    const tmp = DATA_FILE + '.tmp';
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, DATA_FILE);
    return true;
  } catch (e) {
    console.error('[write] data.json 写入失败:', e.message);
    return false;
  }
}

/* ---------- 文件名清洗：Windows 保留字符 + 路径穿越 ---------- */
function safeSeg(s) {
  return String(s)
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/^\.+/, '')
    .trim() || '_';
}

/* ---------- IPC ---------- */
ipcMain.on('bridge:read', (e) => { e.returnValue = readData(); });
ipcMain.on('bridge:write', (e, text) => { e.returnValue = writeData(text); });

// 单文件保存：与安卓壳同名同签名，返回 boolean
ipcMain.on('bridge:save-file', (e, filename, text, mime) => {
  try {
    const ext = path.extname(filename) || '.txt';
    const r = dialog.showSaveDialogSync(win, {
      title: '导出',
      defaultPath: path.join(app.getPath('downloads'), safeSeg(filename)),
      filters: [{ name: ext.slice(1).toUpperCase() || '文本', extensions: [ext.slice(1) || 'txt'] }]
    });
    if (!r) { e.returnValue = false; return; }
    fs.writeFileSync(r, text, 'utf8');
    e.returnValue = true;
  } catch (err) {
    e.returnValue = false;
  }
});

// 目录树导出：选一个目录，在里面建 plan.root 并把文件铺进去
ipcMain.on('bridge:save-tree', (e, json) => {
  try {
    const plan = JSON.parse(json);
    const picked = dialog.showOpenDialogSync(win, {
      title: '选择导出位置',
      defaultPath: app.getPath('downloads'),
      properties: ['openDirectory', 'createDirectory']
    });
    if (!picked || !picked[0]) { e.returnValue = 'err|已取消'; return; }

    const base = path.join(picked[0], safeSeg(plan.root || '便签导出'));
    fs.mkdirSync(base, { recursive: true });

    let wrote = 0, skipped = 0;
    (plan.dirs || []).forEach(function (d) {
      const rel = String(d).split('/').filter(seg => seg && seg !== '.' && seg !== '..').map(safeSeg).join(path.sep);
      if (!rel) { skipped++; return; }
      try { fs.mkdirSync(path.join(base, rel), { recursive: true }); } catch (err) { skipped++; }
    });
    (plan.files || []).forEach(function (f) {
      const segs = String(f.dir || '').split('/').filter(seg => seg && seg !== '.' && seg !== '..').map(safeSeg);
      const dir = path.join(base, ...segs);
      try {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, safeSeg(f.name)), String(f.content), 'utf8');
        wrote++;
      } catch (err) { skipped++; }
    });
    e.returnValue = 'ok|' + wrote + '|' + skipped;
  } catch (err) {
    e.returnValue = 'err|' + String(err.message || err).slice(0, 60);
  }
});

/* ---------- 窗口 ---------- */
let win = null;

function createWindow() {
  win = new BrowserWindow({
    width: 1120,
    height: 800,
    minWidth: 360,
    minHeight: 480,
    title: '便签',
    backgroundColor: '#f6f3ed',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
      additionalArguments: ['--data-dir=' + DATA_DIR]
    }
  });

  win.loadFile(path.join(__dirname, 'index.html'));
  win.once('ready-to-show', () => win.show());

  win.webContents.on('did-finish-load', () => log('页面加载完成'));
  win.webContents.on('did-fail-load', (e, code, desc, url) => log('加载失败', code, desc, url));
  win.webContents.on('render-process-gone', (e, d) => log('渲染进程崩溃', JSON.stringify(d)));

  // 外链走系统浏览器，别在应用里开新窗口
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  return win;
}

/* ---------- 菜单：只放系统级动作，撤销/查找等留给页面自己处理 ---------- */
function buildMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: '文件',
      submenu: [
        { label: '打开数据文件夹', click: () => shell.showItemInFolder(DATA_FILE) },
        {
          label: '备份当前数据…',
          click: async () => {
            const r = await dialog.showSaveDialog(win, {
              title: '备份',
              defaultPath: path.join(app.getPath('desktop'), 'notes-backup-' + Date.now() + '.json'),
              filters: [{ name: 'JSON', extensions: ['json'] }]
            });
            if (!r.canceled && r.filePath) {
              try { fs.copyFileSync(DATA_FILE, r.filePath); dialog.showMessageBox(win, { message: '已备份到 ' + r.filePath, type: 'info' }); }
              catch (e) { dialog.showMessageBox(win, { message: '备份失败：' + e.message, type: 'error' }); }
            }
          }
        },
        { type: 'separator' },
        { role: 'quit', label: '退出' }
      ]
    },
    {
      label: '编辑',
      submenu: [
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' }
      ]
    },
    {
      label: '视图',
      submenu: [
        { role: 'reload', label: '重新载入' },
        { role: 'resetZoom', label: '实际大小' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '全屏' },
        { role: 'toggleDevTools', label: '开发者工具' }
      ]
    }
  ]));
}

/* ---------- 启动 ---------- */
// 单实例锁：两个进程同时开着会各自把内存里的整份数据写回同一个 data.json，
// 后写的直接盖掉先写的 —— 这是最容易悄悄丢数据的地方，必须挡住。
if (!app.requestSingleInstanceLock()) {
  log('单实例锁：没抢到，退出');
  app.quit();
} else {
  log('单实例锁：OK');
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });

  app.whenReady().then(async () => {
    log('whenReady 触发');
    buildMenu();
    createWindow();
    log('窗口已创建');

    if (process.argv.includes('--smoke')) {
    // 冒烟测试：截图 + 汇报数据文件落点，然后自己退出
    win.webContents.once('did-finish-load', async () => {
      await new Promise(r => setTimeout(r, 1200));
      let page = {};
      try {
        page = JSON.parse(await win.webContents.executeJavaScript(`JSON.stringify({
          bridge: typeof window.DesktopBridge,
          android: typeof window.AndroidBridge,
          lsBytes: (function(){ try { return (localStorage.getItem('noteapp.v1') || '').length; } catch(e) { return -1; } })(),
          notes: (function(){ try { return db.notes.length; } catch(e) { return -1; } })(),
          folders: (function(){ try { return db.folders.length; } catch(e) { return -1; } })()
        })`));
      } catch (e) { page = { error: e.message }; }
      try {
        const img = await win.webContents.capturePage();
        fs.writeFileSync(path.join(DATA_DIR, 'smoke.png'), img.toPNG());
      } catch (e) { console.error('截图失败', e); }
      console.log(JSON.stringify({
        smoke: true,
        dataDir: DATA_DIR,
        dataFile: DATA_FILE,
        dataExists: fs.existsSync(DATA_FILE),
        dataBytes: fs.existsSync(DATA_FILE) ? fs.statSync(DATA_FILE).size : 0,
        page: page
      }, null, 1));
      setTimeout(() => app.quit(), 300);
    });
    }
  });

  app.on('window-all-closed', () => app.quit());
}
