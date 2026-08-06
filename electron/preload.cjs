const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('adbSecureStore', {
  getModels: () => ipcRenderer.invoke('secure-model-store:get'),
  setModels: (rawJson) => ipcRenderer.invoke('secure-model-store:set', rawJson),
});

contextBridge.exposeInMainWorld('adbAppControl', {
  restart: () => ipcRenderer.invoke('app:restart'),
});

contextBridge.exposeInMainWorld('adbFloatingControl', {
  setExpanded: (expanded) => ipcRenderer.send('floating:set-expanded', expanded === true),
  moveTo: (x, y) => ipcRenderer.send(
    'floating:move-to',
    Math.round(Number(x)),
    Math.round(Number(y))
  ),
  restoreMain: () => ipcRenderer.send('floating:restore-main'),
});
