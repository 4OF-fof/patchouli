import { onCleanup } from 'solid-js'

export type Watch = (id: string, el: Element) => () => void

/** 開いている項目を足す。戻り値の関数で外す。 */
export type Open = (id: string) => () => void

/** 開いている項目の ID が変わるたびに、onChange に渡す。 */
export function watchOpened(onChange: (ids: string[]) => void): Open {
  const count = new Map<string, number>()
  let timer = 0
  onCleanup(() => clearTimeout(timer))
  const tell = () => {
    clearTimeout(timer)
    timer = window.setTimeout(() => onChange([...count.keys()]), 100)
  }
  return (id) => {
    count.set(id, (count.get(id) ?? 0) + 1)
    tell()
    return () => {
      const n = (count.get(id) ?? 1) - 1
      if (n > 0) count.set(id, n)
      else count.delete(id)
      tell()
    }
  }
}

/** 見えているサムネイルの項目の ID が変わるたびに、onChange に渡す。 */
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
  onCleanup(() => {
    clearTimeout(timer)
    io.disconnect()
    ids.clear()
    seen.clear()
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
