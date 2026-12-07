/*
 * YouTube の動画の URL の表示。埋め込みのプレーヤーを使う。サムネイルと詳細は WASM が作る。
 */

import { type LinkApi, definePlugin } from '@patchouli/plugin'

const PLAYER = 'https://www.youtube-nocookie.com'

function videoOf(url: string) {
  const u = new URL(url)
  if (u.hostname === 'youtu.be') return u.pathname.split('/')[1] || undefined
  const v = u.searchParams.get('v')
  if (v) return v
  return /^\/(?:shorts|embed|live)\/([\w-]+)/.exec(u.pathname)?.[1]
}

type Info = { playerState?: number; muted?: boolean; volume?: number }

function player(el: HTMLElement, api: LinkApi, fill: boolean) {
  const id = videoOf(api.url)
  if (!id) {
    el.textContent = '動画の URL ではありません'
    return undefined
  }
  // 裏のタブで開くと大きさのないまま読み込まれ、プレーヤーが粗い画質を選ぶので、見えてから作る
  let stop: (() => void) | undefined
  const go = () => {
    off()
    stop ??= start(el, api, id, fill)
  }
  const off = api.onShownChange((on) => on && go())
  if (api.shown()) go()
  return () => {
    off()
    stop?.()
  }
}

function start(el: HTMLElement, api: LinkApi, id: string, fill: boolean) {
  const frame = document.createElement('iframe')
  frame.src = `${PLAYER}/embed/${encodeURIComponent(id)}?enablejsapi=1&origin=${encodeURIComponent(location.origin)}`
  frame.title = 'YouTube'
  frame.allow = 'autoplay; encrypted-media; fullscreen; picture-in-picture'
  frame.referrerPolicy = 'strict-origin-when-cross-origin'
  frame.allowFullscreen = true
  Object.assign(frame.style, { display: 'block', width: '100%', aspectRatio: '16 / 9', border: '0' })
  if (fill) {
    // 詳細では枠に収まる最大の 16:9 にし、上下左右の中央に置く
    frame.style.width = 'min(100cqw, 100cqh * 16 / 9)'
    const box = document.createElement('div')
    Object.assign(box.style, { display: 'grid', placeItems: 'center', height: '100%', containerType: 'size' })
    box.append(frame)
    el.replaceChildren(box)
  } else el.replaceChildren(frame)

  // 再生の状態はプレーヤーの IFrame API の知らせで受け取る。listening を送ると知らせが届き始めるので、届くまで送り直す
  let timer = 0
  let win: Window = window
  // 知らせは iframe のある窓に届く。タブを別のウィンドウに移すと iframe は読み込み直されるので、そのたびに受ける窓を合わせる
  const listen = () => {
    win.removeEventListener('message', onMessage)
    win = frame.ownerDocument.defaultView ?? window
    win.addEventListener('message', onMessage)
    let left = 12
    clearInterval(timer)
    timer = window.setInterval(() => {
      frame.contentWindow?.postMessage(JSON.stringify({ event: 'listening', id: 1, channel: 'widget' }), PLAYER)
      if (--left <= 0) clearInterval(timer)
    }, 250)
  }
  const now: Required<Info> = { playerState: -1, muted: false, volume: 100 }
  let playing = false
  const onMessage = (e: MessageEvent) => {
    if (e.source !== frame.contentWindow || e.origin !== PLAYER || typeof e.data !== 'string') return
    let m: { event?: string; info?: Info }
    try {
      m = JSON.parse(e.data)
    } catch {
      return
    }
    clearInterval(timer)
    if ((m.event !== 'infoDelivery' && m.event !== 'initialDelivery') || !m.info) return
    if (typeof m.info.playerState === 'number') now.playerState = m.info.playerState
    if (typeof m.info.muted === 'boolean') now.muted = m.info.muted
    if (typeof m.info.volume === 'number') now.volume = m.info.volume
    // 3 は読み込み中。再生の途中でも挟まるので、直前の状態を保つ
    if (now.playerState !== 3) playing = now.playerState === 1
    api.setPlaying(playing && !now.muted && now.volume > 0)
  }
  frame.addEventListener('load', listen)
  return () => {
    win.removeEventListener('message', onMessage)
    clearInterval(timer)
    api.setPlaying(false)
    el.replaceChildren()
  }
}

export default definePlugin({
  links: {
    mount: (el, api) => player(el, api, true),
    embed: (el, api) => player(el, api, false),
  },
})
