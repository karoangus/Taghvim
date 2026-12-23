const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', Object.freeze({
  updates: Object.freeze({
    getState: () => ipcRenderer.invoke('taghvim:updates:state'),
    check: () => ipcRenderer.invoke('taghvim:updates:check'),
    download: () => ipcRenderer.invoke('taghvim:updates:download'),
    install: () => ipcRenderer.invoke('taghvim:updates:install'),
    onState(listener) {
      if (typeof listener !== 'function') return () => {};
      const forward = (_event, state) => listener(state);
      ipcRenderer.on('taghvim:updates:state', forward);
      return () => ipcRenderer.removeListener('taghvim:updates:state', forward);
    },
  }),
  openExternal: (url) => ipcRenderer.invoke('taghvim:shell:open-external', url),
  setBackgroundColor: (color) => ipcRenderer.send('taghvim:shell:background', color),
}));
