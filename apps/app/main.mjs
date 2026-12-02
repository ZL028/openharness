// Electron shell: starts the local OpenHarness web server as a child process,
// reads the tokenised URL it prints, and shows the web client in a hardened
// window. The UI is the same as `openharness web`; nothing is duplicated.
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { homedir, release } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { app, BrowserWindow, dialog, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, shell, Tray } from 'electron'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..', '..')
const cli = join(root, 'apps', 'cli', 'src', 'bin.ts')
const tsx = join(root, 'node_modules', 'tsx', 'dist', 'cli.mjs')
let server
let origin = ''
let mainWindow
let tray
let quitting = false

if (!app.requestSingleInstanceLock()) app.quit()

const flags = process.argv.filter((a) => a === '--browser' || a === '--desktop')

/**
 * Packaged: Electron's own Node runs the bundled server from resources/, so no
 * Node install is needed. Development: the system Node runs the TypeScript
 * sources through tsx.
 */
function serverCommand() {
  const args = ['web', '--no-open', '--port', '0', '-C', homedir(), ...flags]
  if (app.isPackaged) {
    const res = process.resourcesPath
    return {
      command: process.execPath,
      args: [join(res, 'server', 'server.mjs'), ...args],
      cwd: res,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        OPENHARNESS_WEB_DIST: join(res, 'web'),
        OPENHARNESS_RG_PATH: join(res, 'bin', 'rg.exe'),
        OPENHARNESS_DESKTOP_HELPER: join(res, 'helper', 'desktop-helper.ps1'),
        OPENHARNESS_RUN_CODE_RUNNER: join(res, 'server', 'run-code-runner.mjs'),
      },
    }
  }
  if (!existsSync(join(root, 'apps', 'web', 'dist', 'index.html'))) throw new Error('Web 客户端尚未构建，请先在项目根目录运行：pnpm build:web')
  return { command: 'node', args: [tsx, cli, ...args], cwd: root, env: process.env }
}

const ENV_TEMPLATE = '# OpenHarness 配置：填入 DeepSeek API Key 后保存，再重新打开 OpenHarness。\nDEEPSEEK_API_KEY=\n'

/** First run without a key: create ~/.openharness/.env and open it for the user. */
async function offerKeySetup() {
  const dir = join(homedir(), '.openharness')
  const file = join(dir, '.env')
  if (!existsSync(file)) {
    mkdirSync(dir, { recursive: true })
    writeFileSync(file, ENV_TEMPLATE, 'utf8')
  }
  await dialog.showMessageBox({ type: 'info', title: 'OpenHarness', message: '需要 DeepSeek API Key', detail: `请在打开的文件中填写 DEEPSEEK_API_KEY，保存后重新启动 OpenHarness。\n\n${file}` })
  await shell.openPath(file)
}

function startServer() {
  return new Promise((resolve, reject) => {
    const { command, args, cwd, env } = serverCommand()
    server = spawn(command, args, { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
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

// Windows 11 22H2+ (build 22621) supports the acrylic backdrop material.
const acrylic = process.platform === 'win32' && Number(release().split('.')[2] ?? 0) >= 22621

ipcMain.on('oh:theme', (event, theme) => {
  if (!origin || new URL(event.senderFrame?.url ?? 'about:blank').origin !== origin) return
  if (theme === 'system' || theme === 'light' || theme === 'dark') nativeTheme.themeSource = theme
})

ipcMain.handle('oh:pick-folder', async (event, defaultPath) => {
  // Only the local app page may ask for the picker.
  if (!origin || new URL(event.senderFrame?.url ?? 'about:blank').origin !== origin) return null
  const win = BrowserWindow.fromWebContents(event.sender)
  const options = { title: '选择工作区', properties: ['openDirectory'], ...(typeof defaultPath === 'string' ? { defaultPath } : {}) }
  const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
  return result.canceled ? null : (result.filePaths[0] ?? null)
})

function createWindow(url) {
  origin = new URL(url).origin
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 900,
    minHeight: 600,
    title: 'OpenHarness',
    backgroundColor: acrylic ? '#00000000' : '#0f1115',
    ...(acrylic ? { backgroundMaterial: 'acrylic' } : {}),
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: join(here, 'preload.cjs'),
      additionalArguments: acrylic ? ['--oh-acrylic'] : [],
    },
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
  mainWindow = win
  // Closing hides to the tray so reminders and scheduled tasks keep running; quit from the tray menu.
  win.on('close', (event) => {
    if (quitting) return
    event.preventDefault()
    win.hide()
  })
  void win.loadURL(url)
  createTray()
  registerShortcut()
}

function showWindow() {
  if (!mainWindow) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

/** A 16 px dot drawn in code, so no icon file has to ship. */
function trayIcon() {
  const size = 16
  const pixels = Buffer.alloc(size * size * 4)
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - 7.5, y - 7.5)
      const alpha = d < 6 ? 255 : d < 7 ? Math.round((7 - d) * 255) : 0
      // BGRA: a light ring with a hollow centre, readable on dark and light taskbars.
      const hollow = d > 2.4 && d < 4.2
      pixels.set([235, 235, 235, hollow ? Math.round(alpha * 0.15) : alpha], (y * size + x) * 4)
    }
  return nativeImage.createFromBitmap(pixels, { width: size, height: size })
}

function createTray() {
  if (tray) return
  tray = new Tray(trayIcon())
  tray.setToolTip('OpenHarness')
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '打开 OpenHarness', click: showWindow },
      { type: 'separator' },
      { label: '退出', click: () => { quitting = true; app.quit() } },
    ]),
  )
  tray.on('click', showWindow)
}

/** Alt+Space shows or hides the window from anywhere; falls back when another app (e.g. PowerToys Run) owns it. */
function registerShortcut() {
  const toggle = () => (mainWindow?.isVisible() && mainWindow.isFocused() ? mainWindow.hide() : showWindow())
  for (const accelerator of ['Alt+Space', 'Alt+Shift+Space']) if (globalShortcut.register(accelerator, toggle)) return
}

app.on('web-contents-created', (_event, contents) => {
  // Deny everything except location and notifications for the local app page (the assistant's get_location asks the user first).
  const allowed = (permission, url) => (permission === 'geolocation' || permission === 'notifications') && !!origin && safeOrigin(url) === origin
  contents.session.setPermissionRequestHandler((_wc, permission, callback, details) => callback(allowed(permission, details.requestingUrl)))
  contents.session.setPermissionCheckHandler((_wc, permission, requestingOrigin) => allowed(permission, requestingOrigin))
})

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null)
  try {
    createWindow(await startServer())
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (message.includes('DEEPSEEK_API_KEY')) await offerKeySetup()
    else dialog.showErrorBox('OpenHarness 启动失败', message)
    app.quit()
  }
})

app.on('second-instance', showWindow)
app.on('window-all-closed', () => {
  if (quitting) app.quit()
})
app.on('before-quit', () => {
  quitting = true
  server?.kill()
})
app.on('will-quit', () => globalShortcut.unregisterAll())

function safeOrigin(url) {
  try {
    return new URL(url).origin
  } catch {
    return ''
  }
}
