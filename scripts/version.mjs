// Patchouli 全体の版。core/Cargo.toml の [workspace.package] の version を読む。
// CI の Node でもそのまま動くよう、型の注釈のない JS で書く。
// 使い方: node scripts/version.mjs [<git の ref>]
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(import.meta.dirname, '..')
const manifest = 'core/Cargo.toml'

/**
 * @param {string} [ref] 省くと手元のファイルを読む
 * @returns {string}
 */
export function readVersion(ref) {
  const toml = ref
    ? execFileSync('git', ['show', `${ref}:${manifest}`], { cwd: root, encoding: 'utf8' })
    : fs.readFileSync(path.join(root, manifest), 'utf8')
  const version = /^\[workspace\.package\]\r?\n(?:(?!\[).*\r?\n)*?version\s*=\s*"([^"]+)"/m.exec(toml)?.[1]
  if (!version) throw new Error(`${manifest} の [workspace.package] に version がない`)
  return version
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  console.log(readVersion(process.argv[2]))
