import { Loading, Show, createEffect, createMemo, createSignal, onSettled } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Icon } from '../../ui/Icon/Icon'
import { PlayerBar } from '../PlayerBar/PlayerBar'
import { clock } from '../PlayerBar/clock'
import { createMediaState } from '../PlayerBar/media'
import { undecodable } from '../PlayerBar/undecodable'
import styles from './AudioPlayer.module.css'
import { inkOf, loadArt, paintStage, paintWave, toneOf } from './jacket'

export interface AudioPlayerProps {
  src: string
  wave?: Uint8Array | null
  name: string
  /** stage は左にジャケット、右に children・波形・時間・操作を並べる。row は再生のボタン・波形・時間・音量を 1 行に並べる */
  look?: 'stage' | 'row'
  /** stage では左に出し、ぼかして背景に敷き、波形の棒をその絵で切り抜く。row では左端に出す */
  jacket?: string
  /** stage で、波形の上に出すもの。ジャケットを敷いたときは、背景に合う文字の色を --jacket-ink と --jacket-muted で渡す */
  children?: JSX.Element
  /** キーを、この中にフォーカスがあるときだけ受ける */
  local?: boolean
  class?: string
  /** あれば、読み込めたときにこの秒から再生する */
  start?: number
  /** 読み込めたら先頭から再生する */
  autoplay?: boolean
  /** 読み込めたとき。読めなかったときも呼ぶ */
  onReady?: () => void
  /** WebView のデコーダーが形式に対応していなかったとき */
  onUnsupported?: () => void
}

/** 棒の幅と、棒と次の棒の間（CSS px）。stage は src-tauri/src/thumb.rs の WAVE_BAR・WAVE_GAP と合わせる。 */
const BARS = { stage: [5, 2], row: [3, 1] } as const

const fix = (v: number) => +v.toFixed(2)

function wavePath(wave: Uint8Array | null | undefined, w: number, h: number, [BAR, GAP]: readonly [number, number]) {
  const vals = wave ?? new Uint8Array(1)
  const n = vals.length
  const count = Math.max(1, Math.floor((w + GAP) / (BAR + GAP)))
  const levels: number[] = []
  for (let k = 0; k < count; k++) {
    const from = Math.min(n - 1, Math.floor((k * n) / count))
    const to = Math.min(n, Math.max(from + 1, Math.floor(((k + 1) * n) / count)))
    let sq = 0
    for (let i = from; i < to; i++) sq += (vals[i] ?? 0) ** 2
    levels.push(Math.sqrt(sq / (to - from)))
  }
  const top = Math.max(...levels)
  const pitch = w / count
  const r = BAR / 2
  let d = ''
  for (let k = 0; k < count; k++) {
    const len = Math.max(BAR, top > 0 ? ((levels[k] ?? 0) / top) * h : 0)
    const x = k * pitch + (pitch - BAR) / 2
    const y = (h - len) / 2
    d += `M${fix(x)} ${fix(y + r)}a${r} ${r} 0 0 1 ${BAR} 0v${fix(len - BAR)}a${r} ${r} 0 0 1 ${-BAR} 0z`
  }
  return d
}

export function AudioPlayer(props: AudioPlayerProps) {
  const [root, setRoot] = createSignal<HTMLDivElement>()
  let area!: HTMLDivElement
  const [audio, setAudio] = createSignal<HTMLAudioElement>()
  const [box, setBox] = createSignal({ w: 0, h: 0 })
  const { at, length } = createMediaState(audio)
  const look = () => props.look ?? 'stage'
  const path = createMemo(() => {
    const { w, h } = box()
    return w && h ? wavePath(props.wave, w, h, BARS[look()]) : ''
  })
  const art = createMemo(() => {
    const src = look() === 'stage' ? props.jacket : undefined
    return src ? loadArt(src).catch(() => null) : undefined
  })
  const shownArt = () => art() ?? undefined
  const [backdrop, setBackdrop] = createSignal<HTMLCanvasElement>()
  const [baseCv, setBaseCv] = createSignal<HTMLCanvasElement>()
  const [doneCv, setDoneCv] = createSignal<HTMLCanvasElement>()
  const [stage, setStage] = createSignal({ w: 0, h: 0 })
  const [theme, setTheme] = createSignal(0)
  const [ink, setInk] = createSignal<{ ink: string; muted: string; on: string }>()
  createEffect(
    () => {
      const r = root()
      return r && shownArt() ? r : undefined
    },
    (r) => {
      if (!r) return undefined
      const ro = new ResizeObserver(() => setStage({ w: r.clientWidth, h: r.clientHeight }))
      ro.observe(r)
      const mo = new MutationObserver(() => setTheme((n) => n + 1))
      mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
      return () => {
        ro.disconnect()
        mo.disconnect()
      }
    },
  )
  createEffect(
    () => {
      const a = shownArt()
      const [r, bg, base, done] = [root(), backdrop(), baseCv(), doneCv()]
      const s = stage()
      const { w, h } = box()
      const d = path()
      theme()
      return { a, r, bg, base, done, s, w, h, d }
    },
    ({ a, r, bg, base, done, s, w, h, d }) => {
      // 読み込み中の絵は root の style から読めないので、絵がないときは ink を外して style を出し分ける
      if (!a) setInk(undefined)
      if (!a || !r || !bg || !base || !done || !s.w || !s.h || !w || !h) return
      const tone = toneOf(a, getComputedStyle(r).getPropertyValue('--stage').trim())
      setInk(inkOf(tone))
      const [R, A] = [r.getBoundingClientRect(), area.getBoundingClientRect()]
      paintStage(bg, a, tone, s.w, s.h)
      paintWave({ base, done }, a, tone, s, { x: A.left - R.left, y: A.top - R.top, w, h }, d)
    },
  )
  const view = () => `0 0 ${box().w || 1} ${box().h || 1}`
  const seekAt = (clientX: number) => {
    const m = audio()
    const r = area.getBoundingClientRect()
    if (!m || !r.width || !Number.isFinite(m.duration)) return
    m.currentTime = Math.min(1, Math.max(0, (clientX - r.left) / r.width)) * m.duration
  }
  const onDown = (e: PointerEvent) => {
    if (e.button !== 0) return
    area.setPointerCapture(e.pointerId)
    seekAt(e.clientX)
    const move = (m: PointerEvent) => seekAt(m.clientX)
    const up = () => {
      area.removeEventListener('pointermove', move)
      area.removeEventListener('pointerup', up)
      area.removeEventListener('pointercancel', up)
    }
    area.addEventListener('pointermove', move)
    area.addEventListener('pointerup', up)
    area.addEventListener('pointercancel', up)
  }
  onSettled(() => {
    const ro = new ResizeObserver(([e]) => {
      if (e) setBox({ w: e.contentRect.width, h: e.contentRect.height })
    })
    ro.observe(area)
    return () => ro.disconnect()
  })
  const played = () => (length() > 0 ? Math.min(100, (at() / length()) * 100) : 0)
  const clip = () => `inset(0 ${100 - played()}% 0 0)`
  const [brokenJacket, setBrokenJacket] = createSignal<string>()
  const [hover, setHover] = createSignal<number>()
  const hoverAt = (clientX: number) => {
    const r = area.getBoundingClientRect()
    setHover(r.width ? Math.min(1, Math.max(0, (clientX - r.left) / r.width)) : undefined)
  }
  const onKeyDown = (e: KeyboardEvent) => {
    const m = audio()
    if (!m || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') || e.shiftKey) return
    e.preventDefault()
    m.currentTime = Math.min(m.duration || 0, Math.max(0, m.currentTime + (e.key === 'ArrowLeft' ? -5 : 5)))
  }
  const bars = () => (
    <>
      <svg class={styles.base} viewBox={view()} aria-hidden="true">
        <path d={path()} />
      </svg>
      <svg class={styles.done} viewBox={view()} aria-hidden="true" style={{ 'clip-path': clip() }}>
        <path d={path()} />
      </svg>
    </>
  )
  const wave = (
    <div
      ref={area}
      class={styles.wave}
      role="slider"
      tabindex={0}
      aria-label={`${props.name} の再生位置`}
      aria-valuemin={0}
      aria-valuemax={Math.floor(length())}
      aria-valuenow={Math.floor(at())}
      aria-valuetext={clock(at())}
      onPointerDown={onDown}
      onPointerMove={(e) => hoverAt(e.clientX)}
      onPointerLeave={() => setHover(undefined)}
      onKeyDown={onKeyDown}
    >
      <Loading fallback={bars()}>
        <Show when={shownArt()} fallback={bars()}>
          <canvas ref={setBaseCv} class={styles.base} aria-hidden="true" />
          <canvas ref={setDoneCv} class={styles.done} aria-hidden="true" style={{ 'clip-path': clip() }} />
        </Show>
      </Loading>
      <Show when={look() === 'stage' && hover() !== undefined && length() > 0}>
        <span class={styles.hover} style={{ left: `${(hover() ?? 0) * 100}%` }}>
          <span class={styles.hoverTime}>{clock((hover() ?? 0) * length())}</span>
        </span>
      </Show>
    </div>
  )
  const media = (
    // oxlint-disable-next-line jsx-a11y/media-has-caption -- 素材に字幕はない
    <audio
      ref={setAudio}
      src={props.src}
      preload="metadata"
      onLoadedMetadata={(e) => {
        if (props.start !== undefined) e.currentTarget.currentTime = props.start
        if (props.start !== undefined || props.autoplay) void e.currentTarget.play().catch(() => undefined)
        props.onReady?.()
      }}
      onError={(e) => {
        if (undecodable(e.currentTarget.error)) props.onUnsupported?.()
        props.onReady?.()
      }}
    />
  )
  return (
    <Show
      when={look() === 'row'}
      fallback={
        <div
          ref={setRoot}
          class={`${styles.root} ${props.class ?? ''}`}
          data-look="stage"
          style={
            ink() ? { '--jacket-ink': ink()?.ink, '--jacket-muted': ink()?.muted, '--player-on': ink()?.on } : undefined
          }
        >
          <Loading>
            <Show when={shownArt()}>
              <canvas ref={setBackdrop} class={styles.backdrop} aria-hidden="true" />
            </Show>
          </Loading>
          <div class={styles.body}>
            <div class={styles.cover}>
              <Show when={props.jacket !== brokenJacket() && props.jacket} fallback={<Icon name="audio" size={48} />}>
                {(src) => <img class={styles.art} src={src()} alt="" onError={() => setBrokenJacket(src())} />}
              </Show>
            </div>
            <div class={styles.side}>
              {props.children}
              {wave}
              <div class={styles.times}>
                <span class={styles.now}>{clock(at())}</span>
                <span>{clock(length())}</span>
              </div>
              <PlayerBar media={audio} scope={props.local ? root : undefined} layout="panel" />
              {media}
            </div>
          </div>
        </div>
      }
    >
      <div ref={setRoot} class={`${styles.root} ${props.class ?? ''}`} data-look="row">
        {media}
        <PlayerBar
          media={audio}
          scope={props.local ? root : undefined}
          layout="row"
          lead={
            <Show when={props.jacket !== brokenJacket() && props.jacket}>
              {(src) => <img class={styles.jacket} src={src()} alt="" onError={() => setBrokenJacket(src())} />}
            </Show>
          }
          track={wave}
        />
      </div>
    </Show>
  )
}
