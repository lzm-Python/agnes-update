// 让前端知道自己在电脑版里跑，外链交给系统浏览器
const { ipcRenderer } = require('electron');

window.agnesPC = true;
window.agnesPCVer = '5.1';
window.agnesIPC = {
  probe: (src) => ipcRenderer.invoke('agnes:probe', src),
  clip: (o) => ipcRenderer.invoke('agnes:clip', o),
  delogo: (o) => ipcRenderer.invoke('agnes:delogo', o),
  cancel: () => ipcRenderer.invoke('agnes:cancel'),
  exportMany: (list) => ipcRenderer.invoke('agnes:exportMany', list),
  reveal: (p) => ipcRenderer.invoke('agnes:reveal', p),
  onProg: (fn) => ipcRenderer.on('agnes:prog', (_e, v) => fn(v))
};
