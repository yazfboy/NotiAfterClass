'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('notiDesktop', {
  isDesktop: true,
  getVersion: () => ipcRenderer.invoke('desktop:get-version'),
  pickExcelFile: () => ipcRenderer.invoke('desktop:pick-excel'),
  readExcelFile: (filePath) => ipcRenderer.invoke('desktop:read-excel', filePath),
  openDataFolder: () => ipcRenderer.invoke('desktop:open-data-folder'),
  getAutoStart: () => ipcRenderer.invoke('desktop:get-auto-start'),
  setAutoStart: (enabled) => ipcRenderer.invoke('desktop:set-auto-start', Boolean(enabled)),
});
