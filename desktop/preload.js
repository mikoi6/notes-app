/* 便签 · 桌面版预加载脚本
 *
 * 两个桥：
 *  · DesktopBridge —— 桌面专属，数据文件读写
 *  · AndroidBridge —— 故意起这个名字，因为 index.html 里已经写好了
 *    `if (window.AndroidBridge && window.AndroidBridge.saveFile)`，
 *    在这里提供同名同签名的实现，页面的导出功能零改动就能用。
 */
const { contextBridge, ipcRenderer } = require('electron');

const arg = process.argv.find(a => a.startsWith('--data-dir='));
const DATA_DIR = arg ? arg.slice('--data-dir='.length) : '';

contextBridge.exposeInMainWorld('DesktopBridge', {
  dataDir: DATA_DIR,
  // 同步！页面里的 save() 是同步调用链，异步会把保存时序打乱
  readData: () => ipcRenderer.sendSync('bridge:read'),
  writeData: (text) => ipcRenderer.sendSync('bridge:write', text)
});

contextBridge.exposeInMainWorld('AndroidBridge', {
  saveFile: (filename, text, mime) => ipcRenderer.sendSync('bridge:save-file', filename, text, mime),
  saveTree: (json) => ipcRenderer.sendSync('bridge:save-tree', json)
});
