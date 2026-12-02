// Sandboxed preload: exposes a few narrow functions to the page, nothing from Node.
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('openharnessDesktop', {
  /** Native folder picker; resolves to an absolute path or null. */
  pickFolder: (defaultPath) => ipcRenderer.invoke('oh:pick-folder', typeof defaultPath === 'string' ? defaultPath : undefined),
  /** True when the window uses the Windows 11 acrylic backdrop, so the page can let it show through. */
  acrylic: process.argv.includes('--oh-acrylic'),
  /** Keeps the system backdrop (acrylic) in step with the app theme: 'system' | 'light' | 'dark'. */
  setTheme: (theme) => ipcRenderer.send('oh:theme', theme),
})
