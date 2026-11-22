import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const sdk = path.join(root, 'app', 'plugins', 'sdk')
const template = path.join(root, '..', 'patchouli-plugin', 'patchouli-plugin-template')
const dest = path.join(template, 'patchouli')

fs.rmSync(dest, { recursive: true, force: true })
fs.cpSync(sdk, dest, { recursive: true })
console.log(`${path.relative(process.cwd(), sdk)} を ${path.relative(process.cwd(), dest)} に写した`)

const { version } = JSON.parse(fs.readFileSync(path.join(root, 'app', 'package.json'), 'utf8')) as { version: string }
const manifest = path.join(template, 'plugin.json')
const plugin = JSON.parse(fs.readFileSync(manifest, 'utf8')) as { version: string }
if (plugin.version !== version) {
  fs.writeFileSync(manifest, `${JSON.stringify({ ...plugin, version }, null, 2)}\n`)
  console.log(`${path.relative(process.cwd(), manifest)} の版を ${version} にした`)
}
