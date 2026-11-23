export type Watch = (id: string, el: Element) => () => void

/** 見えている作成待ちのサムネイルの ID が変わるたびに、onChange に渡す。 */
export function watchSeen(onChange: (ids: string[]) => void): Watch {
  const ids = new Map<Element, string>()
  const seen = new Set<Element>()
  let timer = 0
  const tell = () => {
    clearTimeout(timer)
    timer = window.setTimeout(() => onChange([...new Set([...seen].flatMap((el) => ids.get(el) ?? []))]), 100)
  }
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (e.isIntersecting) seen.add(e.target)
      else seen.delete(e.target)
    }
    tell()
  })
  return (id, el) => {
    ids.set(el, id)
    io.observe(el)
    return () => {
      io.unobserve(el)
      ids.delete(el)
      if (seen.delete(el)) tell()
    }
  }
}
