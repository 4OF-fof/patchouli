/*
 * SDK（@patchouli/plugin、sdk/plugin/）を、テンプレートと隣に並べたプラグインの patchouli/ に写す。
 * プラグインは patchouli/ を link: で依存するので、写せばそのまま新しい SDK でビルドができる。
 */
import fs from 'node:fs'
import path from 'node:path'
import { readVersion } from './version.mjs'

const root = path.resolve(import.meta.dirname, '..')
const sdk = path.join(root, 'sdk', 'plugin')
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

const version = readVersion()
const manifest = path.join(template, 'plugin.json')
const plugin = JSON.parse(fs.readFileSync(manifest, 'utf8')) as { version: string }
if (plugin.version !== version) {
  fs.writeFileSync(manifest, `${JSON.stringify({ ...plugin, version }, null, 2)}\n`)
  console.log(`${rel(manifest)} の版を ${version} にした`)
}
