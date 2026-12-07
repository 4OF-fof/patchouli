import { Show, createEffect, createSignal, onCleanup, onSettled } from 'solid-js'
import { type JSX, Portal } from '@solidjs/web'
import type { Window as TauriWindow } from '@tauri-apps/api/window'
import { type Host, HostProvider, ScrollbarHost, TooltipHost, addHost, isHTMLElement } from '@patchouli/ui'
import { Frame } from '../Frame/Frame'
import { Stage } from '../split/Stage'
import { createPopoutControls } from './controls'

/** 窓が閉じられたか、中身が作り直されたかを見る間隔（ms）。 */
const POLL = 250

/**
 * 本体の窓の見た目（style と link、html の属性）を、別のウィンドウに写し続ける。
 * 写し直した link は読み込み終わるまで効かず、見た目が一瞬崩れるので、変わったものだけを写す。
 */
export function mirror(doc: Document) {
  for (const el of doc.head.querySelectorAll('[data-mirror]')) el.remove()
  const copies = new Map<Element, HTMLElement>()
  const copy = () => {
    const from = new Set(document.head.querySelectorAll('style, link[rel="stylesheet"]'))
    for (const [el, c] of copies) {
      if (from.has(el)) continue
      c.remove()
      copies.delete(el)
    }
    let prev: HTMLElement | undefined
    for (const el of from) {
      let c = copies.get(el)
      if (!c) {
        const made = el.cloneNode(true)
        if (!isHTMLElement(made)) continue
        c = made
        c.dataset.mirror = ''
        copies.set(el, c)
        if (prev) prev.after(c)
        else doc.head.prepend(c)
      } else if (c.textContent !== el.textContent) c.textContent = el.textContent
      prev = c
    }
  }
  const attrs = () => {
    const from = document.documentElement
    const to = doc.documentElement
    for (const name of to.getAttributeNames()) if (!from.hasAttribute(name)) to.removeAttribute(name)
    for (const a of from.attributes) to.setAttribute(a.name, a.value)
  }
  copy()
  attrs()
  const head = new MutationObserver(copy)
  head.observe(document.head, { childList: true, subtree: true, characterData: true })
  const html = new MutationObserver(attrs)
  html.observe(document.documentElement, { attributes: true })
  return () => {
    head.disconnect()
    html.disconnect()
  }
}

/** WebView の標準のメニューは出さない。 */
const noMenu = (e: MouseEvent) => e.preventDefault()

export interface PopoutProps {
  /** window.open で開いた窓。中身は本体の窓の JS が描く。 */
  win: Window
  /** デスクトップでの、その窓。窓のボタンと、帯の空きでのドラッグに使う。 */
  frame?: Promise<TauriWindow | null>
  title: string
  /** 左上の角に置くもの。 */
  start?: JSX.Element
  /** タブの画面を置く面ができたとき。窓の中身が作り直されたら、また呼ぶ。 */
  onStage: (el: HTMLElement | undefined) => void
  onFocus: () => void
  onClosed: () => void
  /** タブの画面に重ねるもの（ペインの境目など）。 */
  children?: JSX.Element
}

/** タブを出す別のウィンドウ。閉じたら onClosed を呼び、この部品がなくなったら窓も閉じる。 */
export function Popout(props: PopoutProps) {
  const [host, setHost] = createSignal<Host>()
  const frame = props.frame && createPopoutControls(props.frame)
  /** 窓の登録。部品は登録した窓から、窓が閉じたことや入れ替わったことを知る */
  let added: { doc: Document; off: () => void } | undefined
  const drop = () => {
    added?.off()
    added = undefined
  }
  // 窓が閉じても入れ替わっても知らせは来ないので、ここだけで見に行く
  const check = () => {
    const w = props.win
    if (w.closed) {
      drop()
      props.onClosed()
      return
    }
    // 開いた直後の空のページは、WebView によっては読み込み直されて入れ替わる
    const doc = w.document
    if (doc === added?.doc || doc.readyState !== 'complete' || !doc.body) return
    drop()
    const h: Host = { win: w, doc, main: false }
    added = { doc, off: addHost(h) }
    setHost(h)
  }
  // デスクトップでは、開いた側からの window.close は中の WebView だけを消し、窓を白いまま残すので、Tauri の窓として閉じる
  const close = () => {
    if (props.frame) void props.frame.then((w) => (w ? w.close() : props.win.close()))
    else props.win.close()
  }
  const focus = () => props.onFocus()
  onSettled(() => {
    const t = setInterval(check, POLL)
    window.addEventListener('pagehide', close)
    check()
    return () => {
      clearInterval(t)
      window.removeEventListener('pagehide', close)
      drop()
      if (!props.win.closed) close()
    }
  })
  createEffect(
    () => host(),
    (h) => {
      if (!h) return undefined
      const stopMirror = mirror(h.doc)
      h.win.addEventListener('focus', focus)
      h.doc.addEventListener('contextmenu', noMenu)
      // Tauri が窓に入れる仕組みがあれば、ドラッグで窓を動かすのはそれに任せる
      const drag = frame && !('__TAURI_INTERNALS__' in h.win) ? frame.onDragRegion : undefined
      if (drag) h.doc.addEventListener('mousedown', drag)
      return () => {
        if (drag) h.doc.removeEventListener('mousedown', drag)
        stopMirror()
        h.doc.removeEventListener('contextmenu', noMenu)
        h.win.removeEventListener('focus', focus)
      }
    },
  )
  createEffect(
    () => ({ h: host(), title: props.title }),
    ({ h, title }) => {
      if (h) h.doc.title = title
    },
  )
  return (
    <Show when={host()} keyed>
      {(h) => {
        onCleanup(() => props.onStage(undefined))
        // 窓の body に置いた部品のイベントも、Portal が受け持つ
        return (
          <Portal mount={h.doc.body}>
            <HostProvider value={() => h}>
              <Frame window={frame?.controls} start={props.start}>
                <Stage ref={(el) => props.onStage(el)}>{props.children}</Stage>
              </Frame>
              <TooltipHost />
              <ScrollbarHost />
            </HostProvider>
          </Portal>
        )
      }}
    </Show>
  )
}
