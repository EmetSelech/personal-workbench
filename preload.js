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
  autostartGet: () => ipcRenderer.invoke('autostart:get'),
  autostartSet: (enabled) => ipcRenderer.invoke('autostart:set', enabled),
  assistantChat: (payload) => ipcRenderer.invoke('assistant:chat', payload),
  assistantAbort: (requestId) => ipcRenderer.invoke('assistant:abort', requestId),
  assistantTest: (config) => ipcRenderer.invoke('assistant:test', config),
  onAssistantEvent: (cb) => {
    ipcRenderer.on('assistant:event', (_event, payload) => cb(payload));
  },
  onReminder: (cb) => {
    ipcRenderer.on('reminders:fired', (_event, list) => cb(list));
  }
});
