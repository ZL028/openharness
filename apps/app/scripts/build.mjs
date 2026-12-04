// Prepares apps/app/build for electron-builder: the server bundled into one
// ESM file plus the assets it loads at runtime. The packaged app runs the
// server with Electron's own Node (ELECTRON_RUN_AS_NODE), so users need no Node install.
import { execSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { build } from 'esbuild'

const root = join(import.meta.dirname, '..', '..', '..')
const out = join(import.meta.dirname, '..', 'build')

const webDist = join(root, 'apps', 'web', 'dist')
if (!existsSync(join(webDist, 'index.html'))) throw new Error('Run `pnpm build:web` first.')

rmSync(out, { recursive: true, force: true })
await build({
  entryPoints: [join(root, 'apps', 'cli', 'src', 'bin.ts')],
  outfile: join(out, 'server', 'server.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  legalComments: 'none',
  // The real package resolves its platform binary at import time; the app ships rg.exe itself.
  alias: { '@vscode/ripgrep': join(import.meta.dirname, 'ripgrep-shim.mjs') },
  // Local embeddings load a native ONNX runtime: keep the library outside the bundle (installed below).
  external: ['@huggingface/transformers'],
  logLevel: 'warning',
  // Some dependencies are CommonJS and call require(); give the ESM bundle one.
  banner: { js: "import { createRequire as __ohRequire } from 'node:module'; const require = __ohRequire(import.meta.url);" },
})

cpSync(join(root, 'packages', 'core', 'src', 'run-code-runner.mjs'), join(out, 'server', 'run-code-runner.mjs'))
mkdirSync(join(out, 'helper'), { recursive: true })
cpSync(join(root, 'packages', 'desktop', 'helper', 'desktop-helper.ps1'), join(out, 'helper', 'desktop-helper.ps1'))
cpSync(webDist, join(out, 'web'), { recursive: true })
const { rgPath } = createRequire(join(root, 'packages', 'tools', 'package.json'))('@vscode/ripgrep')
mkdirSync(join(out, 'bin'), { recursive: true })
cpSync(rgPath, join(out, 'bin', process.platform === 'win32' ? 'rg.exe' : 'rg'))
// The embedding library and its runtime deps, next to server.mjs so its dynamic import resolves.
const transformers = JSON.parse(readFileSync(join(root, 'packages', 'memory', 'package.json'), 'utf8')).dependencies['@huggingface/transformers']
writeFileSync(join(out, 'server', 'package.json'), JSON.stringify({ name: 'openharness-server', private: true, type: 'module', dependencies: { '@huggingface/transformers': transformers } }, null, 2))
execSync('npm install --omit=dev --ignore-scripts --no-audit --no-fund --no-package-lock', { cwd: join(out, 'server'), stdio: 'inherit' })
// Not needed in Node: the web runtime is inlined into transformers' own bundle, sharp has a native build.
for (const dir of ['onnxruntime-web', join('@img', 'sharp-wasm32')]) rmSync(join(out, 'server', 'node_modules', dir), { recursive: true, force: true })
// Only this platform's ONNX binaries are needed.
const ortBin = join(out, 'server', 'node_modules', 'onnxruntime-node', 'bin', 'napi-v6')
if (existsSync(ortBin))
  for (const os of readdirSync(ortBin))
    for (const arch of readdirSync(join(ortBin, os))) if (os !== process.platform || arch !== process.arch) rmSync(join(ortBin, os, arch), { recursive: true, force: true })
console.log(`app build ready: ${out}`)
