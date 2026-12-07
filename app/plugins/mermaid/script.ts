import { definePlugin } from '@patchouli/plugin'
import { type Mounted, detectType, load, mount, registered } from 'pele/lazy'

const STYLE = `
.patchouli-mermaid {
  --pele-bg: transparent;
  --pele-fg: var(--ink);
  --pele-muted: var(--muted);
  --pele-line: var(--ink-2);
  --pele-surface: var(--side);
  --pele-surface-alt: var(--card);
  --pele-border: var(--line-strong);
  --pele-accent: var(--accent);
  --pele-font: inherit;
  --pele-radius: var(--radius-sm);
  padding: var(--space-4) 0;
  overflow-x: auto;
  line-height: normal;
}
.patchouli-mermaid:empty {
  display: none;
}
`

interface Drawn {
  box: HTMLElement
  src: string
  mounted?: Mounted
  loading: boolean
  gone: boolean
}

const drawn = new WeakMap<HTMLElement, Drawn>()

const typeOf = (src: string) => {
  try {
    return detectType(src)
  } catch {
    return null
  }
}

function draw(d: Drawn) {
  if (!d.src.trim()) {
    d.mounted?.destroy()
    d.mounted = undefined
    d.box.replaceChildren()
    return
  }
  if (d.loading || d.mounted?.source === d.src) return
  const src = d.src
  const type = typeOf(src)
  if (d.mounted && (!type || registered(type))) {
    d.mounted.update(src)
    return
  }
  d.loading = true
  // 読み込めなかった図は、pele が枠の中にエラーを出す
  void load(type)
    .catch(() => false)
    .then(() => {
      d.loading = false
      if (d.gone) return
      if (d.src !== src) draw(d)
      else if (d.mounted) d.mounted.update(src)
      else d.mounted = mount(d.box, src)
    })
}

export default definePlugin({
  code: {
    mermaid: {
      render(el, api) {
        const style = document.createElement('style')
        style.textContent = STYLE
        const box = document.createElement('div')
        box.className = 'patchouli-mermaid'
        el.replaceChildren(style, box)
        const d: Drawn = { box, src: api.source, loading: false, gone: false }
        drawn.set(el, d)
        draw(d)
        return () => {
          d.gone = true
          d.mounted?.destroy()
          drawn.delete(el)
        }
      },
      update(el, api) {
        const d = drawn.get(el)
        if (!d) return
        d.src = api.source
        draw(d)
      },
    },
  },
  slash: [{ label: '図（Mermaid）', icon: 'diagram', keys: 'mermaid diagram zu ず', insert: '```mermaid\n$0\n```' }],
})
