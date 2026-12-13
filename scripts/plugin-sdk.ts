/*
 * SDK（@patchouli/plugin）を組み立てて、テンプレートと隣に並べたプラグインの patchouli/ に写す。
 * プラグインは patchouli/ を link: で依存するので、写せばそのまま新しい SDK でビルドができる。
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
  .filter((dir) => dir !== template && fs.existsSync(path.join(dir, 'patchouli', 'cli.ts')))
const rel = (p: string) => path.relative(process.cwd(), p)

fs.rmSync(dest, { recursive: true, force: true })
fs.cpSync(sdk, dest, { recursive: true })
console.log(`${rel(sdk)} を ${rel(dest)} に写した`)

// build がプラグインの icons と本体のアイコン名の重なりを確かめるのに使う
const ts = createRequire(path.join(app, 'package.json'))('typescript') as typeof import('typescript')
const iconPath = path.join(app, 'packages', 'ui', 'Icon', 'Icon.tsx')
const program = ts.createProgram([iconPath], { noEmit: true, jsx: ts.JsxEmit.Preserve, skipLibCheck: true })
const iconFile = program.getSourceFile(iconPath)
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

const { version } = JSON.parse(fs.readFileSync(path.join(app, 'package.json'), 'utf8')) as { version: string }
const manifest = path.join(template, 'plugin.json')
const plugin = JSON.parse(fs.readFileSync(manifest, 'utf8')) as { version: string }
if (plugin.version !== version) {
  fs.writeFileSync(manifest, `${JSON.stringify({ ...plugin, version }, null, 2)}\n`)
  console.log(`${rel(manifest)} の版を ${version} にした`)
}
