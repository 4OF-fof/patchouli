// コア・CLI・コアの窓・Voile を本番の設定でビルドし、cargo-packager で Windows のインストーラーを作る。
// Go と cargo-packager（`cargo install cargo-packager --locked`）を入れておく。
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { readVersion } from './version.mjs'

const core = path.resolve(import.meta.dirname, '..', 'core')
const windowCrate = path.join(core, 'window')
const voile = path.resolve(import.meta.dirname, '..', 'client', 'voile')
const release = path.join(core, 'target', 'release')
const voileOut = path.join(core, 'target', 'voile')
const out = path.join(core, 'target', 'package')

const IDENTIFIER = 'dev.4of.patchouli.core'

const run = (cmd: string, args: string[], cwd: string, env: Record<string, string> = {}) =>
  execFileSync(cmd, args, { cwd, stdio: 'inherit', env: { ...process.env, ...env } })

const version = readVersion()

run('cargo', ['build', '--release'], core)
run('cargo', ['build', '--release'], windowCrate)
// mygo build はタグの引数を持たず、GOFLAGS のタグを使う
run(
  'go',
  ['tool', 'mygo', 'build', '-platform', 'windows/amd64', '-skip-installer', '-version', version, '-o', voileOut],
  voile,
  { GOFLAGS: '-tags=release' },
)

// 配布物に入れる llama.cpp の共有ライブラリ。core の build.rs が本番のビルドのときに置く
const llama = path.join(core, 'target', 'llama')
const dlls = fs.readdirSync(llama).filter((f) => f.endsWith('.dll'))
if (dlls.length === 0) throw new Error(`${llama} に llama.cpp の共有ライブラリがない`)

const licenses = path.join(out, 'LICENSES.txt')
run(process.execPath, [path.join(import.meta.dirname, 'licenses.ts'), licenses], core)

const config = {
  // 書かないと cargo-packager が設定のファイルをフォルダとして開こうとして失敗する
  name: 'patchouli-core',
  productName: 'Patchouli Core',
  version,
  identifier: IDENTIFIER,
  publisher: '4OF',
  description: 'Patchouli のコアと Voile',
  outDir: out,
  binariesDir: release,
  binaries: [
    { path: path.join(windowCrate, 'target', 'release', 'patchouli'), main: true },
    { path: 'patchouli-core' },
    { path: 'patchouli-cli' },
    { path: path.join(voileOut, 'windows-amd64', 'Voile') },
  ],
  resources: [
    ...dlls.map((f) => ({ src: path.join(llama, f), target: f })),
    { src: licenses, target: path.basename(licenses) },
  ],
  formats: ['nsis'],
  nsis: {
    template: path.join(core, 'installer', 'installer.nsi'),
    installerIcon: path.join(core, 'icons', 'icon.ico'),
    languages: ['Japanese'],
    appdataPaths: [`$APPDATA/${IDENTIFIER}`, `$LOCALAPPDATA/${IDENTIFIER}`, '$APPDATA/Voile', '$LOCALAPPDATA/Voile'],
  },
}
fs.mkdirSync(out, { recursive: true })
const file = path.join(out, 'packager.json')
fs.writeFileSync(file, JSON.stringify(config, null, 2))
run('cargo', ['packager', '--config', file], core)
