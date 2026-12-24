import { render } from 'pele'

/** mermaid の図を SVG にする。大きさはピクセル。 */
globalThis.draw = (source) => {
  const { svg, width, height } = render(source, { links: false, images: false })
  return { svg, width, height, depth: 0 }
}
