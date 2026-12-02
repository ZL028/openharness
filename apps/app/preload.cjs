// Sandboxed preload: exposes exactly two things to the page, nothing from Node.
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('openharnessDesktop', {
  /** Native folder picker; resolves to an absolute path or null. */
  pickFolder: (defaultPath) => ipcRenderer.invoke('oh:pick-folder', typeof defaultPath === 'string' ? defaultPath : undefined),
  /** True when the window uses the Windows 11 acrylic backdrop, so the page can let it show through. */
  acrylic: process.argv.includes('--oh-acrylic'),
})
