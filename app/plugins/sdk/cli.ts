#!/usr/bin/env node
/*
 * プラグインをビルドし、アプリに入れられる形（plugin.json・plugin.wasm・icons の SVG）を out に並べる。zip はそれを固める。
 * plugin.wasm は Cargo.toml から作る。
 * 使い方: patchouli-plugin build [フォルダ] [--out <dir>] [--no-wasm]
 *         patchouli-plugin zip [フォルダ] [--out <file>]
 * patchouli-plugin は @patchouli/plugin の bin で、node cli.ts としても動かせる。
 * フォルダの既定はいまの場所、out の既定は <フォルダ>/dist と <フォルダ>/<id>-<版>.zip。
 * Node 22.18 以上が要る。Cargo.toml があれば、cargo と wasm32-wasip2 も要る。
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import zlib from 'node:zlib'
import { checkManifest, type Manifest } from './manifest.ts'

/** plugin.json を読み、入れるときに確かめられることを先に確かめる。 */
function readManifest(dir: string): Manifest {
  const file = path.join(dir, 'plugin.json')
  const m: Partial<Manifest> = JSON.parse(fs.readFileSync(file, 'utf8'))
  const { id, name, version } = m
  const missing = (k: string) => new Error(`${file}: 「${k}」が指定されていません`)
  if (!id) throw missing('id')
  if (!name) throw missing('name')
  if (!version) throw missing('version')
  const manifest = { ...m, types: m.types ?? {}, id, name, version }
  const { errors, warnings } = checkManifest(manifest)
  for (const w of warnings) console.warn(`${file}: ${w}`)
  if (errors.length) throw new Error(errors.map((e) => `${file}: ${e}`).join('\n'))
  return manifest
}

/** cargo で WASM のコンポーネントを作り、そのパスを返す。 */
function cargo(dir: string): Promise<string> {
  const manifest = path.join(dir, 'Cargo.toml')
  // rustflags は Cargo.toml に書けないので、SIMD を使う指定はここで足す
  const args = [
    '--config',
    "target.wasm32-wasip2.rustflags=['-C','target-feature=+simd128']",
    'build',
    '--release',
    '--target',
    'wasm32-wasip2',
    '--message-format=json-render-diagnostics',
  ]
  return new Promise((resolve, reject) => {
    // .cargo/config.toml を効かせるため、プラグインのフォルダで動かす
    const p = spawn('cargo', [...args, '--manifest-path', manifest], {
      cwd: dir,
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    let out = ''
    p.stdout.on('data', (d) => (out += d))
    p.on('error', (e) => reject(new Error(`cargo の起動に失敗しました：${e.message}`)))
    p.on('close', (code) => {
      if (code !== 0) return reject(new Error(`cargo のビルドに失敗しました（終了コード ${code}）`))
      const wasm = out
        .split('\n')
        .flatMap((line) => {
          if (!line.startsWith('{')) return []
          const msg: { reason?: string; manifest_path?: string; filenames?: string[] } = JSON.parse(line)
          if (msg.reason !== 'compiler-artifact' || path.resolve(msg.manifest_path ?? '') !== path.resolve(manifest))
            return []
          return (msg.filenames ?? []).filter((f) => f.endsWith('.wasm'))
        })
        .at(-1)
      if (wasm) resolve(wasm)
      else reject(new Error(`${manifest}: .wasm ファイルが出力されませんでした`))
    })
  })
}

export interface BuildOptions {
  /** 並べる先。中は消してから作る。 */
  out?: string
  /** WASM を作らない（コア機能は、アプリのビルドがまとめて作る）。 */
  wasm?: boolean
}

const ICON_MAX = 16 * 1024

/** ルートの要素が <svg> で、viewBox が正方形か。アプリ本体も読み込むときに同じことを確かめる。 */
function squareSvg(text: string) {
  let rest = text.replace(/^\uFEFF/, '')
  for (;;) {
    rest = rest.trimStart()
    const skip = /^(?:<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<![^>]*>)/.exec(rest)
    if (!skip) break
    rest = rest.slice(skip[0].length)
  }
  const head = /^<svg(?=[\s>/])([^>]*)>/.exec(rest)?.[1] ?? ''
  const box = /(?:^|\s)viewBox\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(head)
  const v = (box?.[1] ?? box?.[2] ?? '')
    .split(/[\s,]+/)
    .filter(Boolean)
    .map(Number)
  return v.length === 4 && v.every(Number.isFinite) && v[2] > 0 && v[2] === v[3]
}

/** アプリ本体のアイコン名。scripts/plugin-sdk.ts がプラグインに写すときに書き出すので、本体のリポジトリでは空になる。 */
function hostIcons(): string[] {
  const file = path.join(import.meta.dirname, 'icons.json')
  const names: unknown = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : []
  return Array.isArray(names) ? names.filter((n): n is string => typeof n === 'string') : []
}

/** icons の SVG を確かめて out に写す。 */
function copyIcons(dir: string, m: Manifest, out: string) {
  const host = new Set(hostIcons())
  const errors: string[] = []
  for (const [name, file] of Object.entries(m.icons ?? {})) {
    const from = path.join(dir, file)
    const body = fs.existsSync(from) ? fs.readFileSync(from) : undefined
    if (host.has(name)) errors.push(`icons の「${name}」はアプリ本体のアイコン名と重複しています`)
    else if (!body) errors.push(`icons の「${name}」の ${file} が見つかりません`)
    else if (body.length > ICON_MAX) errors.push(`icons の「${name}」の ${file} が 16 KB を超えています`)
    else if (!squareSvg(body.toString('utf8')))
      errors.push(`icons の「${name}」（${file}）のルート要素が、正方形の viewBox を持つ <svg> ではありません`)
    else {
      const to = path.join(out, file)
      fs.mkdirSync(path.dirname(to), { recursive: true })
      fs.writeFileSync(to, body)
    }
  }
  const at = path.join(dir, 'plugin.json')
  if (m.icon && host.size && !host.has(m.icon) && !m.icons?.[m.icon])
    console.warn(`${at}: icon の「${m.icon}」は icons にもアプリ本体のアイコン名にもありません`)
  if (errors.length) throw new Error(errors.map((e) => `${at}: ${e}`).join('\n'))
}

/** dir のプラグインをビルドし、入れられる形を out に並べる。 */
export async function build(dir: string, opts: BuildOptions = {}) {
  const m = readManifest(dir)
  const out = path.resolve(opts.out ?? path.join(dir, 'dist'))
  fs.rmSync(out, { recursive: true, force: true })
  fs.mkdirSync(out, { recursive: true })
  copyIcons(dir, m, out)
  if (opts.wasm !== false && fs.existsSync(path.join(dir, 'Cargo.toml')))
    fs.copyFileSync(await cargo(dir), path.join(out, 'plugin.wasm'))
  fs.copyFileSync(path.join(dir, 'plugin.json'), path.join(out, 'plugin.json'))
  return { manifest: m, out }
}

/** dir の中身を zip にする。Node は zip を書けないので、ここで組む。作り直しても同じものになるよう、日時は 1980/1/1 にする。 */
export function zipDir(dir: string, out: string) {
  const files = fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/'))
    .toSorted()
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const name of files) {
    const data = fs.readFileSync(path.join(dir, name))
    const body = zlib.deflateRawSync(data)
    const n = Buffer.from(name)
    // 版 2.0・名前は UTF-8・deflate・日時・CRC・大きさ・名前の長さ・拡張なし
    const common = (b: Buffer, at: number) => {
      b.writeUInt16LE(20, at)
      b.writeUInt16LE(0x0800, at + 2)
      b.writeUInt16LE(8, at + 4)
      b.writeUInt16LE(0, at + 6)
      b.writeUInt16LE(0x21, at + 8)
      b.writeUInt32LE(zlib.crc32(data), at + 10)
      b.writeUInt32LE(body.length, at + 14)
      b.writeUInt32LE(data.length, at + 18)
      b.writeUInt16LE(n.length, at + 22)
    }
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    common(local, 4)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    common(central, 6)
    central.writeUInt32LE(offset, 42)
    locals.push(local, n, body)
    centrals.push(central, n)
    offset += local.length + n.length + body.length
  }
  const cd = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(cd.length, 12)
  end.writeUInt32LE(offset, 16)
  fs.mkdirSync(path.dirname(out), { recursive: true })
  fs.writeFileSync(out, Buffer.concat([...locals, cd, end]))
}

/** dir のプラグインをビルドし、アプリの「インストール」で選べる zip にする。 */
export async function zip(dir: string, opts: { out?: string } = {}) {
  const { manifest: m, out: dist } = await build(dir)
  const out = path.resolve(opts.out ?? path.join(dir, `${m.id}-${m.version}.zip`))
  zipDir(dist, out)
  return { manifest: m, out }
}

const rel = (p: string) => path.relative(process.cwd(), p) || '.'

async function main(argv: string[]) {
  const [cmd, ...rest] = argv
  let dir = '.'
  let out: string | undefined
  let wasm = true
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]
    if (a === '--out') out = rest[++i]
    else if (a === '--no-wasm') wasm = false
    else if (a?.startsWith('-')) throw new Error(`不明なオプションです：${a}`)
    else if (a) dir = a
  }
  dir = path.resolve(dir)
  if (cmd === 'build') {
    const r = await build(dir, { out, wasm })
    console.log(`${r.manifest.id} ${r.manifest.version} を ${rel(r.out)} に出力しました`)
  } else if (cmd === 'zip') {
    const r = await zip(dir, { out })
    console.log(`${r.manifest.id} ${r.manifest.version} を ${rel(r.out)} に出力しました`)
  } else {
    throw new Error(
      '使い方: patchouli-plugin build [フォルダ] [--out <dir>] [--no-wasm] / patchouli-plugin zip [フォルダ] [--out <file>]',
    )
  }
}

// bin から node_modules のリンクを通して呼ばれたときも、リンク先の実体と比べる
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url))
  await main(process.argv.slice(2)).catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e)
    process.exit(1)
  })
