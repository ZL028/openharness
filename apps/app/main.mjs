// Electron shell: starts the local OpenHarness web server as a child process,
// reads the tokenised URL it prints, and shows the web client in a hardened
// window. The UI is the same as `openharness web`; nothing is duplicated.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { app, BrowserWindow, dialog, Menu, shell } from 'electron'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const cli = join(root, 'apps', 'cli', 'src', 'bin.ts')
const tsx = join(root, 'node_modules', 'tsx', 'dist', 'cli.mjs')
let server
let origin = ''

if (!app.requestSingleInstanceLock()) app.quit()

function startServer() {
  return new Promise((resolve, reject) => {
    if (!existsSync(join(root, 'apps', 'web', 'dist', 'index.html'))) {
      reject(new Error('Web 客户端尚未构建，请先在项目根目录运行：pnpm build:web'))
      return
    }
    // The system Node (24+) runs the server so run_code can use `node --permission`.
    server = spawn('node', [tsx, cli, 'web', '--no-open', '--port', '0', '-C', homedir(), ...process.argv.filter((a) => a === '--browser' || a === '--desktop')], {
      cwd: root,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let output = ''
    const timer = setTimeout(() => reject(new Error(`服务启动超时：\n${output.slice(-2000)}`)), 60_000)
    const onData = (chunk) => {
      output += chunk.toString('utf8')
      const match = /http:\/\/127\.0\.0\.1:\d+\/#token=[a-f0-9]+/.exec(output)
      if (match) {
        clearTimeout(timer)
        resolve(match[0])
      }
    }
    server.stdout.on('data', onData)
    server.stderr.on('data', onData)
    server.on('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`服务进程退出（代码 ${code}）：\n${output.slice(-2000)}`))
    })
  })
}

function createWindow(url) {
  origin = new URL(url).origin
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 900,
    minHeight: 600,
    title: 'OpenHarness',
    backgroundColor: '#0f1115',
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  })
  // Only the local server may load in the app window; everything else opens in the system browser.
  win.webContents.setWindowOpenHandler(({ url: target }) => {
    void shell.openExternal(target)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event, target) => {
    if (new URL(target).origin !== origin) {
      event.preventDefault()
      void shell.openExternal(target)
    }
  })
  void win.loadURL(url)
}

app.on('web-contents-created', (_event, contents) => {
  contents.session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
})

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null)
  try {
    createWindow(await startServer())
  } catch (error) {
    dialog.showErrorBox('OpenHarness 启动失败', error instanceof Error ? error.message : String(error))
    app.quit()
  }
})

app.on('second-instance', () => BrowserWindow.getAllWindows()[0]?.focus())
app.on('window-all-closed', () => app.quit())
app.on('before-quit', () => server?.kill())
