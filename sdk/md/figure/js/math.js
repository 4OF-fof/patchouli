import { liteAdaptor } from 'mathjax-full/js/adaptors/liteAdaptor.js'
import { RegisterHTMLHandler } from 'mathjax-full/js/handlers/html.js'
import { TeX } from 'mathjax-full/js/input/tex.js'
import 'mathjax-full/js/input/tex/AllPackages.js'
import { mathjax } from 'mathjax-full/js/mathjax.js'
import { SVG } from 'mathjax-full/js/output/svg.js'

const EM = 16
const EX = EM / 2

// 日本語の文字は 0.884 em の大きさで描かれるので、送る幅もそろえる
const adaptor = liteAdaptor({ cjkCharWidth: 0.884 })
RegisterHTMLHandler(adaptor)

const input = new TeX({
  packages: [
    'base',
    'ams',
    'amscd',
    'bbox',
    'boldsymbol',
    'braket',
    'cancel',
    'cases',
    'centernot',
    'color',
    'colortbl',
    'empheq',
    'enclose',
    'extpfeil',
    'gensymb',
    'mathtools',
    'mhchem',
    'newcommand',
    'textcomp',
    'textmacros',
    'unicode',
    'upgreek',
    'verb',
  ],
  formatError(_, e) {
    throw new Error(e.message)
  },
})
const doc = mathjax.document('', { InputJax: input, OutputJax: new SVG({ fontCache: 'none' }) })

const ex = (s) => Number.parseFloat(s) * EX

/** tex を SVG にする。大きさは、まわりの文字の大きさを 1 とした割合。 */
globalThis.draw = (tex, display) => {
  // 式の中で定義した命令や番号を、ほかの式に残さない
  input.reset()
  for (const name of ['new-Command', 'new-Delimiter', 'new-Environment'])
    input.parseOptions.handlers.retrieve(name).map = new Map()
  const svg = adaptor.firstChild(doc.convert(tex, { display, em: EM, ex: EX, containerWidth: 80 * EM }))
  const height = ex(adaptor.getAttribute(svg, 'height'))
  const depth = -ex(adaptor.getStyle(svg, 'vertical-align') || '0')
  // 番号の付いた式は幅が 100% になる
  const tagged = adaptor.getAttribute(svg, 'width') === '100%'
  const width = ex(tagged ? adaptor.getStyle(svg, 'min-width') : adaptor.getAttribute(svg, 'width'))
  adaptor.setAttribute(svg, 'width', width)
  adaptor.setAttribute(svg, 'height', height)
  if (tagged) adaptor.setAttribute(svg, 'viewBox', `0 0 ${width} ${height}`)
  return { svg: adaptor.outerHTML(svg), width: width / EM, height: (height - depth) / EM, depth: depth / EM }
}
