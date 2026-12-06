/*
 * SDK（@patchouli/plugin）を組み立てて、テンプレートと隣に並べたプラグインの patchouli/ に写す。
 * プラグインは patchouli/ を link: で依存するので、写せばそのまま新しい SDK で型検査とビルドができる。
 */
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const app = path.join(root, 'app')
const sdk = path.join(app, 'plugins', 'sdk')
const plugins = path.join(root, '..', 'patchouli-plugin')
const template = path.join(plugins, 'patchouli-plugin-template')
const dest = path.join(template, 'patchouli')
/** テンプレートのほかに SDK を写すプラグイン。SDK を patchouli/ に置いているものを写す */
const others = fs
  .readdirSync(plugins, { withFileTypes: true })
  .filter((e) => e.isDirectory() && e.name.startsWith('patchouli-plugin-'))
  .map((e) => path.join(plugins, e.name))
  .filter((dir) => dir !== template && fs.existsSync(path.join(dir, 'patchouli', 'index.ts')))
const rel = (p: string) => path.relative(process.cwd(), p)

fs.rmSync(dest, { recursive: true, force: true })
fs.cpSync(sdk, dest, { recursive: true })
console.log(`${rel(sdk)} を ${rel(dest)} に写した`)

// 部品と動きのライブラリはプラグインに同梱せず実行時に本体から受け取るので、SDK には型の宣言だけを入れる
const LIBS = ['ui', 'motion']
const ts = createRequire(path.join(app, 'package.json'))('typescript') as typeof import('typescript')
const config = ts.getParsedCommandLineOfConfigFile(
  path.join(app, 'tsconfig.app.json'),
  {},
  {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (d) => {
      throw new Error(ts.flattenDiagnosticMessageText(d.messageText, '\n'))
    },
  },
)
if (!config) throw new Error('app/tsconfig.app.json を読めない')
const types = path.join(dest, 'types')
const program = ts.createProgram(
  LIBS.map((lib) => path.join(app, 'packages', lib, 'index.ts')),
  {
    ...config.options,
    noEmit: false,
    declaration: true,
    emitDeclarationOnly: true,
    rootDir: path.join(app, 'packages'),
    outDir: types,
    incremental: false,
    tsBuildInfoFile: undefined,
  },
)
const emitted = program.emit(undefined, undefined, undefined, true)
const errors = [...ts.getPreEmitDiagnostics(program), ...emitted.diagnostics].filter(
  (d) => d.category === ts.DiagnosticCategory.Error,
)
if (errors.length) {
  const host = { getCanonicalFileName: (f: string) => f, getCurrentDirectory: () => process.cwd(), getNewLine: () => '\n' }
  console.error(ts.formatDiagnostics(errors, host))
  process.exit(1)
}
// CSS の import は型には要らず、プラグインの側にはファイルがないので消す
for (const file of fs.readdirSync(types, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.d.ts'))) {
  const full = path.join(types, file)
  const text = fs.readFileSync(full, 'utf8')
  const stripped = text.replace(/^import '[^']+\.css';\r?\n/gm, '')
  if (stripped !== text) fs.writeFileSync(full, stripped)
}
// 本体が画面を組み立てるのに使うものは、プラグインに型を出さない（実行時に渡す名前空間には残る）
const HOST_ONLY: Record<string, string[]> = {
  ui: ['addHost', 'raise','ScrollbarHost', 'TooltipHost', 'ToastArea', 'ToastAreaProps', 'createToaster', 'Toaster', 'ToastItem'],
}
for (const [lib, names] of Object.entries(HOST_ONLY)) {
  const index = path.join(types, lib, 'index.d.ts')
  const text = fs.readFileSync(index, 'utf8')
  const hidden = new Set(names)
  const out = text.replace(/^export \{([^}]*)\} from ('[^']+');?\r?\n/gm, (_, list: string, from: string) => {
    const kept = list
      .split(',')
      .map((x) => x.trim())
      .filter((x) => x && !hidden.has(x.replace(/^type /, '')))
    return kept.length ? `export { ${kept.join(', ')} } from ${from};\n` : ''
  })
  for (const n of names) {
    const named = new RegExp(`\\b${n}\\b`)
    if (!named.test(text) || named.test(out)) throw new Error(`${rel(index)} から ${n} を外せない`)
  }
  fs.writeFileSync(index, out)
}
console.log(`${LIBS.map((lib) => `@patchouli/${lib}`).join('・')} の型を ${rel(types)} に書いた`)

// build がプラグインの icons と本体のアイコン名の重なりを確かめるのに使う
const iconFile = program.getSourceFiles().find((f) => f.fileName.endsWith('/packages/ui/Icon/Icon.tsx'))
const iconName = iconFile?.statements.find(
  (s): s is import('typescript').TypeAliasDeclaration => ts.isTypeAliasDeclaration(s) && s.name.text === 'IconName',
)
if (!iconName) throw new Error('app/packages/ui/Icon/Icon.tsx に IconName が見つからない')
const iconType = program.getTypeChecker().getTypeAtLocation(iconName.name)
const iconNames = (iconType.isUnion() ? iconType.types : [iconType])
  .flatMap((t) => (t.isStringLiteral() ? [t.value] : []))
  .toSorted()
fs.writeFileSync(path.join(dest, 'icons.json'), `${JSON.stringify(iconNames, null, 2)}\n`)
console.log(`本体のアイコン名 ${iconNames.length} 件を ${rel(path.join(dest, 'icons.json'))} に書いた`)

// パッケージの版は SDK の版（WIT の版）にする
const wit = fs.readFileSync(path.join(dest, 'wit', 'plugin.wit'), 'utf8')
const sdkVersion = /^package patchouli:plugin@(\S+);/m.exec(wit)?.[1]
if (!sdkVersion) throw new Error('wit/plugin.wit から SDK の版を読み取れない')
const sdkPackage = path.join(dest, 'package.json')
const { name, ...rest } = JSON.parse(fs.readFileSync(sdkPackage, 'utf8')) as { name: string }
fs.writeFileSync(sdkPackage, `${JSON.stringify({ name, version: sdkVersion, ...rest }, null, 2)}\n`)

for (const dir of others) {
  const to = path.join(dir, 'patchouli')
  fs.rmSync(to, { recursive: true, force: true })
  fs.cpSync(dest, to, { recursive: true })
}
if (others.length)
  console.log(`${name} ${sdkVersion} を ${others.map((dir) => rel(path.join(dir, 'patchouli'))).join('・')} にも写した`)

const appPackage = JSON.parse(fs.readFileSync(path.join(app, 'package.json'), 'utf8')) as {
  version: string
  dependencies: Record<string, string>
  devDependencies: Record<string, string>
}
const { version } = appPackage
const manifest = path.join(template, 'plugin.json')
const plugin = JSON.parse(fs.readFileSync(manifest, 'utf8')) as { version: string }
if (plugin.version !== version) {
  fs.writeFileSync(manifest, `${JSON.stringify({ ...plugin, version }, null, 2)}\n`)
  console.log(`${rel(manifest)} の版を ${version} にした`)
}

// 型の宣言と JSX の変換に使うパッケージは、使っているプラグインでは本体と同じ版にする
const SOLID = ['solid-js', '@solidjs/web', '@solidjs/compiler']
const want = Object.fromEntries(SOLID.map((n) => [n, appPackage.dependencies[n] ?? appPackage.devDependencies[n]]))
for (const dir of [template, ...others]) {
  const packageFile = path.join(dir, 'package.json')
  const pkg = JSON.parse(fs.readFileSync(packageFile, 'utf8')) as { devDependencies?: Record<string, string> }
  const deps = pkg.devDependencies ?? {}
  const stale = SOLID.filter((n) => n in deps && deps[n] !== want[n])
  if (!stale.length) continue
  pkg.devDependencies = { ...deps, ...Object.fromEntries(stale.map((n) => [n, want[n]])) }
  fs.writeFileSync(packageFile, `${JSON.stringify(pkg, null, 2)}\n`)
  console.log(`${rel(packageFile)} の ${stale.join('・')} を本体と同じ版にした`)
}
