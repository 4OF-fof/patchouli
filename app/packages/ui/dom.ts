/*
 * 窓をまたいで使える DOM の判定と補助。
 * タブを別のウィンドウに出すと要素はその窓に移り、作った窓の HTMLElement などとは instanceof で一致しないことがある。
 * requestAnimationFrame も窓ごとに進むので、要素がいまある窓のものを使う。
 */
import { onFlush } from 'solid-js'

export const isNode = (v: unknown): v is Node =>
  typeof v === 'object' && v !== null && 'nodeType' in v && typeof v.nodeType === 'number'

export const isElement = (v: unknown): v is Element => isNode(v) && v.nodeType === Node.ELEMENT_NODE

export const isHTMLElement = (v: unknown): v is HTMLElement =>
  isElement(v) && v.namespaceURI === 'http://www.w3.org/1999/xhtml'

/** tag の HTML 要素か。tag は小文字で書く */
export const isTag = <K extends keyof HTMLElementTagNameMap>(v: unknown, tag: K): v is HTMLElementTagNameMap[K] =>
  isHTMLElement(v) && v.localName === tag

const isDocument = (n: Node): n is Document => n.nodeType === Node.DOCUMENT_NODE

/** node がいまある窓 */
export const winOf = (node: Node): Window & typeof globalThis =>
  (isDocument(node) ? node.defaultView : node.ownerDocument?.defaultView) ?? window

/**
 * el が文書に付いてから fn を呼ぶ。ref の中ではまだ付いていないので、いまの描き直しを終えてから呼ぶ。
 * 描き直しを終えても付いていなければ呼ばない
 */
export function onConnected(el: Element, fn: () => void) {
  if (el.isConnected) fn()
  else
    onFlush(() => {
      if (el.isConnected) fn()
    })
}

/** node がいまある窓の、次の描画の前に fn を呼ぶ。返す関数で取り消す */
export function requestFrame(node: Node, fn: (time: number) => void): () => void {
  const win = winOf(node)
  const id = win.requestAnimationFrame(fn)
  return () => win.cancelAnimationFrame(id)
}
