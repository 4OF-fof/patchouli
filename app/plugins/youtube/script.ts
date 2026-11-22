/*
 * YouTube の動画の URL の表示。埋め込みのプレーヤーを使う。サムネイルと詳細は WASM が作る。
 */

import { type LinkApi, definePlugin } from '@patchouli/plugin'

function videoOf(url: string) {
  const u = new URL(url)
  if (u.hostname === 'youtu.be') return u.pathname.slice(1) || undefined
  const v = u.searchParams.get('v')
  if (v) return v
  return /^\/(?:shorts|embed|live)\/([\w-]+)/.exec(u.pathname)?.[1]
}

function player(el: HTMLElement, api: LinkApi, fill: boolean) {
  const id = videoOf(api.url)
  if (!id) {
    el.textContent = '動画の URL ではありません'
    return undefined
  }
  const frame = document.createElement('iframe')
  frame.src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(id)}`
  frame.title = 'YouTube'
  frame.allow = 'autoplay; encrypted-media; fullscreen; picture-in-picture'
  frame.referrerPolicy = 'strict-origin-when-cross-origin'
  frame.allowFullscreen = true
  Object.assign(frame.style, { display: 'block', width: '100%', aspectRatio: '16 / 9', border: '0' })
  if (fill) frame.style.maxHeight = '100%'
  el.replaceChildren(frame)
  return () => frame.remove()
}

export default definePlugin({
  links: {
    mount: (el, api) => player(el, api, true),
    embed: (el, api) => player(el, api, false),
  },
})
