const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('workbench', {
  load: () => ipcRenderer.invoke('data:load'),
  save: (data) => ipcRenderer.invoke('data:save', data),
  info: () => ipcRenderer.invoke('app:info'),
  importImage: () => ipcRenderer.invoke('image:import'),
  saveImage: (bytes, ext, name) => ipcRenderer.invoke('image:save', { bytes, ext, name }),
  exportDoc: (payload) => ipcRenderer.invoke('doc:export', payload),
  exportTodosExcel: (payload) => ipcRenderer.invoke('todos:exportExcel', payload),
  exportMemosExcel: (payload) => ipcRenderer.invoke('memos:exportExcel', payload),
  getStartup: () => ipcRenderer.invoke('app:getStartup'),
  setStartup: (enabled) => ipcRenderer.invoke('app:setStartup', enabled),
  getAppSettings: () => ipcRenderer.invoke('app:getSettings'),
  saveAppSettings: (patch) => ipcRenderer.invoke('app:saveSettings', patch),
  getUpdateConfig: () => ipcRenderer.invoke('update:getConfig'),
  saveUpdateConfig: (patch) => ipcRenderer.invoke('update:saveConfig', patch),
  checkUpdate: (manual) => ipcRenderer.invoke('update:check', manual),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  mirrorUpdate: () => ipcRenderer.invoke('update:mirror'),
  skipUpdate: () => ipcRenderer.invoke('update:skip'),
  openReleasePage: () => ipcRenderer.invoke('update:openPage'),
  onUpdateAvailable: (cb) => {
    ipcRenderer.on('update:available', (_event, payload) => cb(payload));
  },
  onUpdateProgress: (cb) => {
    ipcRenderer.on('update:progress', (_event, payload) => cb(payload));
  },
  getSyncConfig: () => ipcRenderer.invoke('sync:getConfig'),
  saveSyncConfig: (patch) => ipcRenderer.invoke('sync:saveConfig', patch),
  testSync: (config) => ipcRenderer.invoke('sync:test', config),
  syncNow: () => ipcRenderer.invoke('sync:now'),
  onSyncStatus: (cb) => {
    ipcRenderer.on('sync:status', (_event, payload) => cb(payload));
  },
  onSyncData: (cb) => {
    ipcRenderer.on('sync:data', (_event, payload) => cb(payload));
  },
  assistantChat: (payload) => ipcRenderer.invoke('assistant:chat', payload),
  pickAiFiles: () => ipcRenderer.invoke('file:pickForAi'),
  assistantAbort: (requestId) => ipcRenderer.invoke('assistant:abort', requestId),
  assistantTest: (config) => ipcRenderer.invoke('assistant:test', config),
  onAssistantEvent: (cb) => {
    ipcRenderer.on('assistant:event', (_event, payload) => cb(payload));
  },
  onReminder: (cb) => {
    ipcRenderer.on('reminders:fired', (_event, list) => cb(list));
  }
});
