// インストーラーに入れるプログラムが使っているほかの作者の部品を集め、ライセンスの文面を 1 つのテキストにまとめる。
// core はコア・CLI・窓・標準プラグイン、voile は Voile の分。scripts/package.ts が呼ぶ。
// 使い方: node scripts/licenses.ts <core | voile> <書き出すファイル>
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const voile = path.join(root, 'client', 'voile')
const [part, out] = process.argv.slice(2)
if ((part !== 'core' && part !== 'voile') || !out) throw new Error('core か voile と、書き出すファイルを指定する')
const target = 'x86_64-pc-windows-msvc'

interface Notice {
  kind?: string
  raw: string
  copyright: string[]
  body: string
}

interface Entry {
  name: string
  version: string
  license: string
  url?: string
  notices: Notice[]
}

/**
 * ライセンスごとの、アプリに入れて配るときの義務の重さ。0 は権利表示が要らない。
 * 載っていないものは重いとみなす。
 */
const WEIGHT: Record<string, number> = {
  '0BSD': 0,
  'BSL-1.0': 0,
  'CC0-1.0': 0,
  'MIT-0': 0,
  Unlicense: 0,
  WTFPL: 0,
  Zlib: 0,
  'Apache-2.0 WITH LLVM-exception': 0,
  MIT: 1,
  ISC: 1,
  'BSD-2-Clause': 1,
  'BSD-3-Clause': 1,
  'Unicode-3.0': 1,
  'Unicode-DFS-2016': 1,
  'CDLA-Permissive-2.0': 1,
  'bzip2-1.0.6': 1,
  'Apache-2.0': 2,
  'OFL-1.1': 2,
  'MPL-2.0': 3,
}
const UNKNOWN = 9
const weightOf = (id: string) => WEIGHT[id] ?? UNKNOWN

const KIND_OF_TEXT: [string, RegExp][] = [
  ['MIT', /Permission is hereby granted, free of charge/i],
  ['Apache-2.0', /Apache License[\s\S]*Version 2\.0/i],
  ['BSD-3-Clause', /Redistribution and use in source and binary forms[\s\S]*Neither the name/i],
  ['BSD-2-Clause', /Redistribution and use in source and binary forms/i],
  [
    'ISC',
    /Permission to use, copy, modify, and(\/or)? distribute this software for any[\s/]+purpose with or without fee/i,
  ],
  ['Unicode-3.0', /UNICODE LICENSE|Unicode, Inc/i],
  ['Unicode-DFS-2016', /UNICODE LICENSE|Unicode, Inc/i],
  ['MPL-2.0', /Mozilla Public License/i],
  ['OFL-1.1', /SIL Open Font License/i],
  ['CDLA-Permissive-2.0', /Community Data License Agreement - Permissive/i],
]

/** OR で選べるものは、義務の軽いほうを選ぶ */
function choose(expr: string): string[] {
  const s = expr.replaceAll(/[()]/g, ' ').replaceAll('/', ' OR ').trim()
  return s.split(/\s+AND\s+/).map((clause) =>
    clause
      .split(/\s+OR\s+/)
      .map((o) => o.trim().replaceAll(/\s+/g, ' '))
      .reduce((a, b) => (weightOf(b) < weightOf(a) ? b : a)),
  )
}

const NOTICE_FILE = /^(licen[cs]e|copying|notice)(?!.*\.(rs|go|cmake)$)/i
const COPYRIGHT = /^(copyright\b|\(c\)|©|all rights reserved)/i
const COPYRIGHT_IN_BODY = /^(copyright\s*(\(c\)|©|\d)|\(c\)\s*\d|©\s*\d)/i
const RESERVED = /^all rights reserved\.?$/i
const TITLE = /^(the )?mit license( \(mit\))?\s*/i

const readText = (file: string) => fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n').trim()

/** 同じ文面を 1 つにまとめられるよう、権利者の行を文面から分ける */
function split(raw: string, kind?: string): Notice {
  const lines = raw.split('\n')
  const copyright: string[] = []
  let i = 0
  for (; i < lines.length; i++) {
    const l = (lines[i] ?? '').trim().replace(TITLE, '')
    if (COPYRIGHT.test(l)) copyright.push(l)
    else if (l) break
  }
  const body: string[] = []
  let after = false
  for (const line of lines.slice(i)) {
    const l = line.trim()
    after = COPYRIGHT_IN_BODY.test(l) || (after && RESERVED.test(l))
    if (after) copyright.push(l)
    else body.push(line)
  }
  return { kind, raw, copyright, body: body.join('\n').trim() }
}

const kindOf = (text: string, among?: string[]) =>
  KIND_OF_TEXT.find(([id, re]) => (!among || among.includes(id)) && re.test(text))?.[0]

const noticeFiles = (dir: string) =>
  fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((f) => f.isFile() && NOTICE_FILE.test(f.name))
    .map((f) => path.join(dir, f.name))
    .toSorted()

/** 選んだライセンスの文面と NOTICE だけにする。見分けられる文面がなければ、すべて載せる */
function noticesOf(files: string[], chosen: string[]): Notice[] {
  const read = files.map((f) => {
    const text = readText(f)
    const isNotice = /^notice/i.test(path.basename(f))
    return { text, isNotice, kind: isNotice ? undefined : kindOf(text, chosen) }
  })
  const wanted = read.filter((r) => r.kind || (r.isNotice && chosen.includes('Apache-2.0')))
  return (wanted.length ? wanted : read).map((r) => split(r.text, r.kind))
}

const run = (cmd: string, args: string[], cwd: string, env: Record<string, string> = {}) =>
  execFileSync(cmd, args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, env: { ...process.env, ...env } })

interface CargoPackage {
  id: string
  name: string
  version: string
  license: string | null
  repository: string | null
  homepage: string | null
  /** 手元のクレートは null */
  source: string | null
  manifest_path: string
  targets: { kind: string[] }[]
}
interface CargoNode {
  id: string
  deps: { pkg: string; dep_kinds: { kind: string | null }[] }[]
}

/** クレートの中に文面がなければ、git のリポジトリの中を上にたどって探す */
function crateFiles(p: CargoPackage): string[] {
  let dir = path.dirname(p.manifest_path)
  let files = noticeFiles(dir)
  while (!files.length && p.source?.startsWith('git+') && !fs.existsSync(path.join(dir, '.git'))) {
    dir = path.dirname(dir)
    files = noticeFiles(dir)
  }
  return files
}

/** llama.cpp は、クレートの中に元のリポジトリごと入っている */
function llama(dir: string): Entry[] {
  const at = path.join(dir, 'llama.cpp')
  const entry = (name: string, file: string, url: string): Entry => ({
    name,
    version: '',
    license: 'MIT',
    url,
    notices: [split(readText(path.join(at, file)), 'MIT')],
  })
  return [
    entry('llama.cpp', 'LICENSE', 'https://github.com/ggml-org/llama.cpp'),
    entry('JSON for Modern C++', 'licenses/LICENSE-jsonhpp', 'https://github.com/nlohmann/json'),
  ]
}

/** ビルドのときだけ使うクレートとマクロを除いて、実行ファイルに入るクレートを集める */
function cargo(manifest: string, platform: string): Entry[] {
  const meta: {
    packages: CargoPackage[]
    workspace_members: string[]
    resolve: { nodes: CargoNode[] }
  } = JSON.parse(
    run(
      'cargo',
      ['metadata', '--format-version', '1', '--filter-platform', platform, '--manifest-path', manifest],
      root,
    ),
  )
  const packages = new Map(meta.packages.map((p) => [p.id, p]))
  const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]))
  const seen = new Set<string>()
  const walk = (id: string) => {
    for (const d of nodes.get(id)?.deps ?? []) {
      if (seen.has(d.pkg) || !d.dep_kinds.some((k) => k.kind === null)) continue
      if (packages.get(d.pkg)?.targets.every((t) => t.kind.includes('proc-macro'))) continue
      seen.add(d.pkg)
      walk(d.pkg)
    }
  }
  meta.workspace_members.forEach(walk)
  return [...seen].flatMap((id): Entry[] => {
    const p = packages.get(id)
    if (!p?.source) return []
    const chosen = choose(p.license ?? '不明')
    const extra = p.name === 'llama-cpp-sys-2' ? llama(path.dirname(p.manifest_path)) : []
    if (chosen.every((c) => weightOf(c) === 0)) return extra
    const license = chosen.toSorted().join(' AND ')
    const url = p.repository ?? p.homepage ?? undefined
    return [{ name: p.name, version: p.version, license, url, notices: noticesOf(crateFiles(p), chosen) }, ...extra]
  })
}

interface GoPackage {
  Dir: string
  Module?: { Path: string; Version?: string; Dir: string; Main?: boolean; Replace?: object }
}

/** 使っているパッケージのフォルダからモジュールの根元までにある文面を集める。goja のように、中のフォルダに別の文面を持つものがある */
function goModules(dir: string): Entry[] {
  const env = { GOFLAGS: '-tags=release', GOOS: 'windows', GOARCH: 'amd64' }
  const list = run('go', ['list', '-deps', '-json=Dir,Module', '.'], dir, env)
  const packages: GoPackage[] = JSON.parse(`[${list.trim().replaceAll(/^}\n{/gm, '},\n{')}]`)
  const modules = new Map<string, { version: string; files: Set<string> }>()
  for (const { Dir, Module: m } of packages) {
    if (!m || m.Main || m.Replace) continue
    const of = modules.get(m.Path) ?? { version: m.Version ?? '', files: new Set<string>() }
    modules.set(m.Path, of)
    for (let at = Dir; at.startsWith(m.Dir); at = path.dirname(at)) for (const f of noticeFiles(at)) of.files.add(f)
  }
  const [goroot = '', goversion = ''] = run('go', ['env', 'GOROOT', 'GOVERSION'], dir).trim().split(/\r?\n/)
  const entry = (name: string, version: string, files: string[]): Entry => {
    const notices = files.toSorted().map((f) => {
      const text = readText(f)
      return split(text, kindOf(text))
    })
    const license = [...new Set(notices.map((n) => n.kind ?? '独自の許諾文'))].toSorted().join(' AND ')
    return { name, version, license: license || '不明', url: `https://${name}`, notices }
  }
  return [
    { ...entry('go.dev', goversion, noticeFiles(goroot)), name: 'Go の標準ライブラリ' },
    ...[...modules].map(([name, { version, files }]) => entry(name, version, [...files])),
  ]
}

/** Go のモジュールのほかに Voile に入っているもの */
function voileAssets(): Entry[] {
  const of = (name: string, license: string, url: string, file: string, copyright?: string): Entry => {
    const notice = split(readText(path.join(voile, file)), license)
    return { name, version: '', license, url, notices: [copyright ? { ...notice, copyright: [copyright] } : notice] }
  }
  return [
    of(
      'MathJax',
      'Apache-2.0',
      'https://github.com/mathjax/MathJax-src',
      '../../sdk/md/figure/math.LICENSE',
      'Copyright (c) 2009-2022 The MathJax Consortium',
    ),
    of(
      'mhchemParser',
      'Apache-2.0',
      'https://github.com/mhchem/mhchemParser',
      '../../sdk/md/figure/math.LICENSE',
      'Copyright (c) 2015-2023 Martin Hensel',
    ),
    of('pele', 'MIT', 'https://www.npmjs.com/package/pele', '../../sdk/md/figure/diagram.LICENSE'),
    { ...of('Lucide', 'ISC', 'https://lucide.dev', 'icons.LICENSE'), license: 'ISC AND MIT' },
    {
      name: 'Public Suffix List',
      version: '',
      license: 'MPL-2.0',
      url: 'https://publicsuffix.org/list/public_suffix_list.dat',
      notices: [
        split(
          [
            'This Source Code Form is subject to the terms of the Mozilla Public',
            'License, v. 2.0. If a copy of the MPL was not distributed with this',
            'file, You can obtain one at https://mozilla.org/MPL/2.0/.',
          ].join('\n'),
          'MPL-2.0',
        ),
      ],
    },
  ]
}

const idOf = (e: Entry) => `${e.name} ${e.version}`.trim()
const all = [
  ...new Map(
    (part === 'core'
      ? [
          ...cargo('core/Cargo.toml', target),
          ...cargo('core/window/Cargo.toml', target),
          ...cargo('core/plugins/Cargo.toml', 'wasm32-wasip2'),
        ]
      : [...goModules(voile), ...voileAssets()]
    ).map((e) => [idOf(e), e]),
  ).values(),
].toSorted((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version))

/** 改行や記号の違いだけの文面を同じものとみなす */
const shape = (body: string) => body.toLowerCase().replaceAll(/[^a-z0-9]/g, '')

interface Text {
  kind?: string
  body: string
  /** 同じ文面の元のファイル。1 つだけなら、権利者の行を分けずにそのまま載せる */
  raws: string[]
  users: { entry: Entry; copyright: string[] }[]
}
const texts = new Map<string, Text>()
for (const entry of all)
  for (const { kind, raw, copyright, body } of entry.notices) {
    const text = texts.get(shape(body)) ?? { kind, body, raws: [], users: [] }
    texts.set(shape(body), text)
    text.raws.push(raw)
    const user = text.users.find((u) => u.entry === entry)
    if (user) user.copyright.push(...copyright)
    else text.users.push({ entry, copyright: [...copyright] })
  }
const sorted = [...texts.values()].toSorted((a, b) => b.users.length - a.users.length)

// 文面を同梱していない部品は、同じライセンスでいちばん多く使われている文面に入れる
const bare: Entry[] = []
for (const entry of all.filter((e) => !e.notices.length))
  for (const id of entry.license.split(' AND ')) {
    const text = sorted.find((t) => t.kind === id)
    if (text) text.users.push({ entry, copyright: [] })
    else bare.push(entry)
  }
if (bare.length)
  throw new Error(`文面が見つからない部品がある：${bare.map((e) => `${idOf(e)} (${e.license})`).join('、')}`)
const unknown = all.filter((e) =>
  e.license.split(' AND ').some((id) => weightOf(id) === UNKNOWN && id !== '独自の許諾文'),
)
if (unknown.length)
  throw new Error(`扱いを決めていないライセンスがある：${unknown.map((e) => `${idOf(e)} (${e.license})`).join('、')}`)

const rule = '='.repeat(80)
function section({ kind, body, raws, users }: Text) {
  const own = raws.length === 1
  return [
    rule,
    kind ?? '許諾文',
    rule,
    '',
    ...users
      .toSorted((a, b) => a.entry.name.localeCompare(b.entry.name))
      .flatMap(({ entry, copyright }) => [
        `* ${idOf(entry)}${entry.url ? ` - ${entry.url}` : ''}`,
        ...(own ? [] : [...new Set(copyright)].map((c) => `    ${c}`)),
      ]),
    '',
    own ? raws[0] : body,
    '',
  ].join('\n')
}

const head = [
  'Patchouli のライセンスと、使っているほかの作者の部品のライセンスです。',
  '部品は同じ文面ごとにまとめ、名前と著作権の表示のあとに文面を載せています。',
  '',
  rule,
  'Patchouli',
  rule,
  '',
  readText(path.join(root, 'LICENSE')),
  '',
].join('\n')
fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true })
// メモ帳でも文字化けしないよう、BOM と CRLF で書く
fs.writeFileSync(out, `﻿${[head, ...sorted.map(section)].join('\n')}`.replaceAll('\n', '\r\n'))
console.log(`部品 ${all.length} 件、文面 ${sorted.length} 種類を ${out} に書いた`)
