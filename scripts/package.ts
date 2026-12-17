// コア（CLI と窓を含む）と Voile を本番の設定でビルドし、cargo-packager で Windows のインストーラーを core/target/package に作る。
//   patchouli_<版>_x64-setup.exe       コアと Voile の両方
//   patchouli-core_<版>_x64-setup.exe  コアだけ
//   voile_<版>_x64-setup.exe           Voile だけ
// Go と cargo-packager（`cargo install cargo-packager --locked`）を入れておく。
// 使い方: node scripts/package.ts [core | voile]  省くと 3 つとも作る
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

const only = process.argv[2]
if (only !== undefined && only !== 'core' && only !== 'voile') throw new Error(`core か voile を指定する：${only}`)

const run = (cmd: string, args: string[], cwd: string, env: Record<string, string> = {}) =>
  execFileSync(cmd, args, { cwd, stdio: 'inherit', env: { ...process.env, ...env } })

const version = readVersion()

interface Part {
  /** installer.nsi は、コアと Voile のどちらを入れるかをこれで見分ける */
  identifier: string
  productName: string
  description: string
  /** インストーラーのアイコン（.ico） */
  icon: string
  /** 初めのものを、インストーラーの終わりに開く */
  binaries: string[]
  resources: { src: string; target: string }[]
  appdataPaths: string[]
}

/** name のインストーラーを作る途中のファイルの置き場 */
const workOf = (name: string) => path.join(out, 'work', name)

function pack(name: string, part: Part) {
  const work = workOf(name)
  fs.mkdirSync(work, { recursive: true })
  const config = {
    // 書かないと cargo-packager が設定のファイルをフォルダとして開こうとして失敗する
    name,
    productName: part.productName,
    version,
    identifier: part.identifier,
    publisher: '4OF',
    description: part.description,
    outDir: work,
    binariesDir: release,
    binaries: part.binaries.map((p, i) => ({ path: p, main: i === 0 })),
    resources: part.resources,
    formats: ['nsis'],
    nsis: {
      template: path.join(core, 'installer', 'installer.nsi'),
      installerIcon: part.icon,
      languages: ['Japanese'],
      appdataPaths: part.appdataPaths,
    },
  }
  const file = path.join(work, 'packager.json')
  fs.writeFileSync(file, JSON.stringify(config, null, 2))
  run('cargo', ['packager', '--config', file], core)
  // cargo-packager は初めの実行ファイルの名前を付けるので、コアだけのものと両方のものが同じ名前になる
  const made = `${path.basename(part.binaries[0] ?? '')}_${version}_x64-setup.exe`
  const setup = path.join(out, `${name}_${version}_x64-setup.exe`)
  fs.renameSync(path.join(work, made), setup)
  console.log(`${setup} を作った`)
}

function licenses(of: 'core' | 'voile', name: string, target: string) {
  const src = path.join(workOf(name), target)
  run(process.execPath, [path.join(import.meta.dirname, 'licenses.ts'), of, src], core)
  return { src, target }
}

function buildCore(): Part {
  run('cargo', ['build', '--release'], core)
  run('cargo', ['build', '--release'], windowCrate)
  // 配布物に入れる llama.cpp の共有ライブラリ。core の build.rs が本番のビルドのときに置く
  const llama = path.join(core, 'target', 'llama')
  const dlls = fs.readdirSync(llama).filter((f) => f.endsWith('.dll'))
  if (dlls.length === 0) throw new Error(`${llama} に llama.cpp の共有ライブラリがない`)
  const identifier = 'dev.4of.patchouli.core'
  return {
    identifier,
    productName: 'Patchouli Core',
    description: 'Patchouli のコア',
    icon: path.join(core, 'icons', 'icon.ico'),
    binaries: [path.join(windowCrate, 'target', 'release', 'patchouli'), 'patchouli-core', 'patchouli-cli'],
    resources: [
      ...dlls.map((f) => ({ src: path.join(llama, f), target: f })),
      licenses('core', 'patchouli-core', 'LICENSES.txt'),
    ],
    appdataPaths: [`$APPDATA/${identifier}`, `$LOCALAPPDATA/${identifier}`],
  }
}

function buildVoile(): Part {
  // mygo build はタグの引数を持たず、GOFLAGS のタグを使う
  run(
    'go',
    ['tool', 'mygo', 'build', '-platform', 'windows/amd64', '-skip-installer', '-version', version, '-o', voileOut],
    voile,
    { GOFLAGS: '-tags=release' },
  )
  return {
    identifier: 'dev.4of.patchouli.voile',
    productName: 'Voile',
    description: 'Patchouli の素材管理アプリ',
    icon: path.join(voile, 'icon.ico'),
    binaries: [path.join(voileOut, 'windows-amd64', 'Voile')],
    // 同じフォルダに入るコアの LICENSES.txt と重ねない
    resources: [licenses('voile', 'voile', 'LICENSES-Voile.txt')],
    appdataPaths: ['$APPDATA/Voile', '$LOCALAPPDATA/Voile'],
  }
}

const corePart = only === 'voile' ? undefined : buildCore()
const voilePart = only === 'core' ? undefined : buildVoile()
if (corePart) pack('patchouli-core', corePart)
if (voilePart) pack('voile', voilePart)

if (corePart && voilePart) {
  // アンインストーラーは、上で作ったそれぞれのものを入れる
  const uninstaller = (name: string, target: string) => ({ src: path.join(workOf(name), target), target })
  pack('patchouli', {
    identifier: 'dev.4of.patchouli',
    productName: corePart.productName,
    description: 'Patchouli のコアと Voile',
    icon: corePart.icon,
    binaries: [...corePart.binaries, ...voilePart.binaries],
    resources: [
      ...corePart.resources,
      ...voilePart.resources,
      uninstaller('patchouli-core', 'uninstall.exe'),
      uninstaller('voile', 'uninstall-voile.exe'),
    ],
    appdataPaths: [],
  })
}
