import { type Accessor, createContext, createEffect, createSignal, useContext } from 'solid-js'

/** 部品を描いている窓。タブを別のウィンドウに出しても、処理は本体の窓の JS が受け持ち、DOM だけをそちらに置く。 */
export interface Host {
  win: Window
  doc: Document
  /** 本体の窓か。外のページの WebView など、本体の窓にしか置けないものがある。 */
  main: boolean
}

export const MAIN_HOST: Host = { win: window, doc: document, main: true }

type Install = (h: Host) => (() => void) | void

const installs = new Set<Install>()
/** 開いている窓と、当てた install を外す関数 */
const live = new Map<Host, Map<Install, () => void>>([[MAIN_HOST, new Map()]])
const [hosts, setHosts] = createSignal<readonly Host[]>([MAIN_HOST])

const apply = (h: Host, f: Install) => {
  const off = f(h)
  if (off) live.get(h)?.set(f, off)
}

/** 開いている窓。先頭は本体の窓。 */
export const openHosts: Accessor<readonly Host[]> = hosts

/** 窓 win の Host。開いていなければ undefined。 */
export const hostOf = (win: Window | null | undefined) => [...live.keys()].find((h) => h.win === win)

/** 別のウィンドウを加える。窓を閉じたときと中身が作り直されたときは、返す関数で外す。 */
export function addHost(h: Host) {
  live.set(h, new Map())
  for (const f of installs) apply(h, f)
  setHosts((l) => [...l, h])
  return () => {
    const offs = live.get(h)
    if (!offs) return
    live.delete(h)
    for (const off of offs.values()) off()
    setHosts((l) => l.filter((x) => x !== h))
  }
}

/** 開いているすべての窓と、これから開く窓に f を当てる。f が返す関数は、窓を外したときと、返す関数を呼んだときに呼ぶ。 */
export function eachHost(f: Install) {
  installs.add(f)
  for (const h of live.keys()) apply(h, f)
  return () => {
    installs.delete(f)
    for (const offs of live.values()) {
      offs.get(f)?.()
      offs.delete(f)
    }
  }
}

const HostContext = createContext<Accessor<Host>>(() => MAIN_HOST)

export const HostProvider = HostContext

/** タブの画面は窓のあいだを動くので、いまの窓を返す関数で受け取る。 */
export const useHost = () => useContext(HostContext)

export interface WindowEventOptions {
  capture?: boolean
  passive?: boolean
  /** false のあいだは外す */
  when?: () => boolean
  /** 置いた所の窓でなく、開いているすべての窓で受ける */
  every?: boolean
}

/** 置いた所の窓で type を受ける。タブがほかの窓に移ると付け直す。 */
export function useWindowEvent<K extends keyof WindowEventMap>(
  type: K,
  fn: (e: WindowEventMap[K]) => void,
  o: WindowEventOptions = {},
) {
  const host = useHost()
  const opts = { capture: !!o.capture, passive: o.passive }
  const bind = (w: Window) => {
    w.addEventListener(type, fn, opts)
    return () => w.removeEventListener(type, fn, opts)
  }
  createEffect(
    () => (o.when?.() ?? true) && (o.every || host().win),
    (on) => {
      if (!on) return undefined
      return on === true ? eachHost((h) => bind(h.win)) : bind(on)
    },
  )
}

/** 置いた所の窓の document で type を受ける。タブがほかの窓に移ると付け直す。 */
export function useDocumentEvent<K extends keyof DocumentEventMap>(
  type: K,
  fn: (e: DocumentEventMap[K]) => void,
  o: Omit<WindowEventOptions, 'every'> = {},
) {
  const host = useHost()
  const opts = { capture: !!o.capture, passive: o.passive }
  createEffect(
    () => (o.when?.() ?? true) && host().doc,
    (doc) => {
      if (!doc) return undefined
      doc.addEventListener(type, fn, opts)
      return () => doc.removeEventListener(type, fn, opts)
    },
  )
}

let cover: (el: HTMLElement) => void = () => {}

/**
 * ダイアログ・ポップオーバー・ツールチップ・通知など、本体の窓の top layer に出した要素を知らせる関数を登録する。
 * 画面の下に別の表示（外のページなど）を置く使う側が、その上に要素を出すために使う。
 */
export const setCover = (f: (el: HTMLElement) => void) => {
  cover = f
}

export const coverLayer = (el: HTMLElement) => cover(el)
