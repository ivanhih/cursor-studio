'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('cursorStudio', {
  postMessage(message) { ipcRenderer.send('cursor:command', message); },
  postMessageWithAdditionalObjects(message, files) {
    const paths = files.slice(0, 512).map(file => webUtils.getPathForFile(file)).filter(Boolean);
    ipcRenderer.send('cursor:drop', message, paths);
  },
  addEventListener(type, listener) {
    if (type === 'message') ipcRenderer.on('cursor:message', (event, data) => listener({ data }));
  }
});
