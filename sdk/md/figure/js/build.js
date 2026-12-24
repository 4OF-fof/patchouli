import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { build } from 'esbuild'

const { resolve } = createRequire(import.meta.url)
const licenseOf = (name) => {
  let dir = path.dirname(resolve(name))
  while (!fs.existsSync(path.join(dir, 'LICENSE'))) dir = path.dirname(dir)
  return fs.readFileSync(path.join(dir, 'LICENSE'), 'utf8')
}

for (const [entry, name] of [
  ['math', 'mathjax-full/js/mathjax.js'],
  ['diagram', 'pele'],
]) {
  await build({
    absWorkingDir: import.meta.dirname,
    entryPoints: [`${entry}.js`],
    outfile: `../${entry}.min.js`,
    bundle: true,
    minify: true,
    format: 'iife',
    target: 'es2017',
    platform: 'neutral',
    mainFields: ['module', 'main'],
    legalComments: 'none',
    charset: 'utf8',
  })
  fs.writeFileSync(path.join(import.meta.dirname, '..', `${entry}.LICENSE`), licenseOf(name))
}
