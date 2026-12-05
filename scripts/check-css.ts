import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const src = path.join(root, 'app', 'src')
// 本体のトークンと、初期値を持つライブラリ（app/packages/*）のトークン
const packages = path.join(root, 'app', 'packages')
const tokens = [
  path.join(src, 'styles', 'tokens.css'),
  ...fs.readdirSync(packages).map((p) => path.join(packages, p, 'tokens.css')),
]
  .filter((f) => fs.existsSync(f))
  .map((f) => fs.readFileSync(f, 'utf8'))
  .join('\n')
const defined = new Set([...tokens.matchAll(/^\s*(--[\w-]+)\s*:/gm)].map((m) => m[1]))

const TOKEN_PREFIX = /^--(fs|fw|lh|space|pad|radius|shadow|z|h|w|dur|delay)-/
const COLOR = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb)\(|(?<![\w-])(?:white|black)(?![\w-])/i
const SPACING = /^(padding|margin|gap|row-gap|column-gap|inset)(-[a-z-]+)?$/
const SIZE = /^(min-|max-)?height$/
/** 関数の外にある px の値。calc などの式の中は、意図して組んだ値として見逃す */
const bareLengths = (value: string) => {
  let bare = value
  for (let prev = ''; prev !== bare; ) {
    prev = bare
    bare = bare.replace(/[\w-]*\([^()]*\)/g, '')
  }
  return [...bare.matchAll(/(?<![\w.-])(-?\d+(?:\.\d+)?)px\b/g)].map((m) => Number(m[1]))
}

const rules: { test: (prop: string, value: string) => string | undefined }[] = [
  { test: (prop, value) => (COLOR.test(value) ? '色はトークンを使ってください' : undefined) },
  {
    test: (prop, value) =>
      prop === 'z-index' && /^-?\d+$/.test(value) && Math.abs(Number(value)) > 9
        ? 'z-index は --z-window-buttons・--z-peek・--z-sidebar を使ってください（部品の中は -9〜9）'
        : undefined,
  },
  {
    test: (prop, value) =>
      (prop === 'font-size' || prop === 'font') && /\d(px|rem)\b/.test(value.split('/')[0])
        ? '文字サイズは --fs-* を使ってください'
        : undefined,
  },
  {
    test: (prop, value) =>
      SPACING.test(prop) && bareLengths(value).some((n) => Math.abs(n) > 1)
        ? '間隔は --space-*・--pad-page を使ってください'
        : undefined,
  },
  {
    test: (prop, value) =>
      SIZE.test(prop) && bareLengths(value).some((n) => n >= 20 && n <= 48)
        ? '高さと操作の大きさは --h-sm・--h-md・--h-lg を使ってください'
        : undefined,
  },
  {
    test: (_, value) => {
      const missing = [...value.matchAll(/var\((--[\w-]+)/g)]
        .map((m) => m[1])
        .filter((name) => TOKEN_PREFIX.test(name) && !defined.has(name))
      return missing.length ? `${missing.join('・')} は tokens.css にありません` : undefined
    },
  },
]

const files = [src, packages]
  .flatMap((dir) =>
    fs
      .readdirSync(dir, { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('.module.css'))
      .map((f) => path.relative(root, path.join(dir, f))),
  )
  .sort()

let count = 0
for (const file of files) {
  const lines = fs.readFileSync(path.join(root, file), 'utf8').split('\n')
  lines.forEach((line, i) => {
    const m = /^\s*([\w-]+)\s*:\s*(.+?);?\s*$/.exec(line.replace(/\/\*.*?\*\//g, ''))
    if (!m || m[1].startsWith('--')) return
    for (const rule of rules) {
      const message = rule.test(m[1], m[2])
      if (!message) continue
      console.log(`${file}:${i + 1}: ${message}`)
      count++
    }
  })
}

if (count) {
  console.log(`${count} 件`)
  process.exitCode = 1
}
