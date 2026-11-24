import { Match, Show, Switch, createEffect, createSignal, onCleanup, onSettled } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Icon } from '../../ui/Icon/Icon'
import { ariaBool } from '../../ui/aria'
import { useTabActive } from '../../shell/tabs/TabPane'
import { clock } from './clock'
import { useFullscreen } from './fullscreen'
import { createMediaState } from './media'
import { nextRate, playback, setPlayback, toggleMuted } from './playback'
import styles from './PlayerBar.module.css'

export interface PlayerBarProps {
  /** 操る動画や音声。描いたあとに決まるので、関数で渡す。 */
  media: () => HTMLMediaElement | undefined
  fullscreen?: () => HTMLElement | undefined
  /** あれば、キーはこの中にフォーカスがあるときだけ受ける。なければ画面のどこにあっても受ける */
  scope?: () => HTMLElement | undefined
  /**
   * row は、再生のボタン・track・時間・音量を 1 行に並べる。再生位置は track の側で操る。
   * stack は上の段に再生位置、下の段に時間・再生のボタン・繰り返しなどのほかの操作を並べる。
   * panel は地を敷かずに、繰り返しと速度・再生のボタン・音量を並べる。再生位置は置き場所の側で操る
   */
  layout?: 'bar' | 'row' | 'stack' | 'panel'
  /** stack で、再生位置にカーソルを合わせたとき、その位置のコマを出す動画の src */
  preview?: string
  /** 再生のボタンの前に出すもの */
  lead?: JSX.Element
  track?: JSX.Element
  /** 再生速度のボタンを出すか。既定は出す */
  rate?: boolean
  class?: string
}

const SKIP = 5

/** コマのプレビューの幅の半分（CSS px）。帯の端からはみ出さないよう、中心をこの分だけ内側に寄せる */
const PEEK_HALF = 86

const pct = (v: number, max: number) => `${max > 0 ? Math.min(100, (v / max) * 100) : 0}%`

const typing = (t: EventTarget | null, within?: HTMLElement) => {
  const hit =
    t instanceof HTMLElement &&
    t.closest('input:not([type="range"]), select, textarea, [contenteditable], [role="dialog"], [role="menu"]')
  return !!hit && (!within || within.contains(hit))
}

export function PlayerBar(props: PlayerBarProps) {
  const { playing, at, length, muted, volume, rate } = createMediaState(props.media)
  const { full, toggle: toggleFull } = useFullscreen(() => props.fullscreen?.())
  const toggle = () => {
    const m = props.media()
    if (!m) return
    if (m.paused) void m.play().catch(() => undefined)
    else m.pause()
  }
  const seekTo = (t: number) => {
    const m = props.media()
    if (m) m.currentTime = Math.min(Math.max(0, t), m.duration || 0)
  }
  const skip = (d: number) => seekTo((props.media()?.currentTime ?? 0) + d)
  const hasRate = () => props.rate !== false && props.layout !== 'row'
  // 速度のボタンを出さないところでは、等速のまま再生する
  createEffect(
    () => [props.media(), playback()] as const,
    ([m, p]) => {
      if (!m) return
      m.volume = p.volume
      m.muted = p.muted
      if (hasRate()) m.playbackRate = p.rate
    },
  )
  // loop は変えても知らせが来ないので、ここで持つ
  const [loop, setLoop] = createSignal(false)
  createEffect(props.media, (m) => {
    setLoop(!!m?.loop)
  })
  const toggleLoop = () => {
    const m = props.media()
    if (!m) return
    m.loop = !m.loop
    setLoop(m.loop)
  }
  const active = useTabActive()
  const onKey = (e: KeyboardEvent) => {
    if (!active()) return
    const scope = props.scope?.()
    if (scope && !(e.target instanceof Node && scope.contains(e.target))) return
    if (e.ctrlKey || e.metaKey || e.altKey || typing(e.target, scope)) return
    if (e.key === ' ') {
      // ボタンにフォーカスがあっても、押したことにはせず再生を切り替える
      e.preventDefault()
      if (e.type === 'keydown' && !e.repeat) toggle()
    } else if (e.type !== 'keydown') return
    else if (e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault()
      skip(e.key === 'ArrowLeft' ? -SKIP : SKIP)
    } else if (!e.shiftKey && e.key.toLowerCase() === 'm') toggleMuted()
  }
  onSettled(() => {
    window.addEventListener('keydown', onKey)
    window.addEventListener('keyup', onKey)
  })
  onCleanup(() => {
    window.removeEventListener('keydown', onKey)
    window.removeEventListener('keyup', onKey)
  })
  const playButton = (
    <button
      type="button"
      class={`${styles.btn} ${styles.play}`}
      aria-label={playing() ? '一時停止' : '再生'}
      data-tip={playing() ? '一時停止（Space）' : '再生（Space）'}
      onClick={toggle}
    >
      <Icon name={playing() ? 'pause' : 'play'} />
    </button>
  )
  const skipButton = (d: -1 | 1) => (
    <button
      type="button"
      class={`${styles.btn} ${styles.skip}`}
      aria-label={d < 0 ? `${SKIP} 秒戻る` : `${SKIP} 秒進む`}
      data-tip={d < 0 ? `${SKIP} 秒戻る（Shift ←）` : `${SKIP} 秒進む（Shift →）`}
      onClick={() => skip(d * SKIP)}
    >
      <Icon name={d < 0 ? 'skipBack' : 'skipForward'} size={20} />
      <span class={styles.skipBy} aria-hidden="true">
        {SKIP}
      </span>
    </button>
  )
  const center = () => (
    <span class={styles.center}>
      {skipButton(-1)}
      {playButton}
      {skipButton(1)}
    </span>
  )
  const loopButton = () => (
    <button
      type="button"
      class={`${styles.btn} ${styles.loop}`}
      aria-label="繰り返し再生"
      aria-pressed={ariaBool(loop())}
      data-tip="繰り返し再生"
      onClick={toggleLoop}
    >
      <Icon name="repeat" />
    </button>
  )
  const volumeControl = (
    <span class={styles.vol}>
      <button
        type="button"
        class={styles.btn}
        aria-label={muted() ? '消音を解除' : '消音'}
        data-tip={muted() ? '消音を解除（M）' : '消音（M）'}
        onClick={toggleMuted}
      >
        <Icon name={muted() || volume() === 0 ? 'muted' : 'volume'} />
      </button>
      <input
        type="range"
        class={`${styles.range} ${styles.level}`}
        aria-label="音量"
        min={0}
        max={1}
        step={0.05}
        value={muted() ? 0 : volume()}
        style={{ '--p': pct(muted() ? 0 : volume(), 1) }}
        onInput={(e) => {
          const v = e.currentTarget.valueAsNumber
          setPlayback({ volume: v, muted: v === 0 })
        }}
      />
    </span>
  )
  /** カーソルを合わせた位置（0〜1）と、プレビューの中心（帯の左端からの px） */
  const [hover, setHover] = createSignal<{ r: number; x: number }>()
  const hoverAt = (e: PointerEvent & { currentTarget: HTMLElement }) => {
    const b = e.currentTarget.getBoundingClientRect()
    if (!b.width) return
    const r = Math.min(1, Math.max(0, (e.clientX - b.left) / b.width))
    const half = Math.min(PEEK_HALF, b.width / 2)
    setHover({ r, x: Math.min(b.width - half, Math.max(half, r * b.width)) })
    if (props.preview) peekTo(r * length())
  }
  const seekBar = () => (
    <input
      type="range"
      class={styles.range}
      aria-label="再生位置"
      min={0}
      max={length() || 0}
      step="any"
      value={at()}
      style={{
        '--p': pct(at(), length()),
        '--h': hover() && `${Math.max((hover()?.r ?? 0) * 100, length() > 0 ? (at() / length()) * 100 : 0)}%`,
      }}
      onInput={(e) => seekTo(e.currentTarget.valueAsNumber)}
    />
  )
  // コマは隠したもう 1 つの動画で取る。最初にカーソルを合わせたときに読み、移すのは前の移動が済んでからにする
  const [peekVideo, setPeekVideo] = createSignal<HTMLVideoElement>()
  const [peeked, setPeeked] = createSignal(false)
  let seeking = false
  let want: number | undefined
  const peekTo = (t: number) => {
    want = t
    setPeeked(true)
    const v = peekVideo()
    if (!v || seeking || v.readyState < 1) return
    seeking = true
    want = undefined
    v.currentTime = t
  }
  const peekNext = () => {
    seeking = false
    if (want !== undefined) peekTo(want)
  }
  const seekRow = () => (
    <div class={styles.seek} onPointerMove={hoverAt} onPointerLeave={() => setHover(undefined)}>
      {seekBar()}
      <span class={styles.peek} data-shown={!!hover() || undefined} style={{ left: `${hover()?.x ?? 0}px` }}>
        <Show when={props.preview && peeked() && props.preview}>
          {(src) => (
            // oxlint-disable-next-line jsx-a11y/media-has-caption -- 映像のコマを見せるだけで、音は出さない
            <video
              ref={setPeekVideo}
              class={styles.peekFrame}
              src={src()}
              muted
              preload="auto"
              aria-hidden="true"
              tabindex={-1}
              onLoadedMetadata={peekNext}
              onSeeked={peekNext}
              onError={peekNext}
            />
          )}
        </Show>
        <span class={styles.peekTime}>{clock((hover()?.r ?? 0) * length())}</span>
      </span>
    </div>
  )
  const rateButton = () => (
    <Show when={hasRate()}>
      <button type="button" class={styles.rate} aria-label="再生速度" data-tip="再生速度" onClick={nextRate}>
        {rate()}×
      </button>
    </Show>
  )
  const fullButton = () => (
    <Show when={props.fullscreen}>
      <button
        type="button"
        class={styles.btn}
        aria-label={full() ? '全画面を終了' : '全画面'}
        data-tip={full() ? '全画面を終了' : '全画面'}
        onClick={toggleFull}
      >
        <Icon name={full() ? 'unfullscreen' : 'fullscreen'} />
      </button>
    </Show>
  )
  return (
    <div class={[styles.root, props.class]} data-layout={props.layout ?? 'bar'} role="group" aria-label="再生の操作">
      <Switch
        fallback={
          <>
            {playButton}
            <span class={styles.time}>{clock(at())}</span>
            {seekBar()}
            <span class={styles.time}>{clock(length())}</span>
            {rateButton()}
            {volumeControl}
            {fullButton()}
          </>
        }
      >
        <Match when={props.layout === 'row'}>
          {props.lead}
          {playButton}
          {props.track}
          <span class={styles.time}>
            {clock(at())} / {clock(length())}
          </span>
          {volumeControl}
        </Match>
        <Match when={props.layout === 'stack'}>
          {seekRow()}
          <div class={styles.controls}>
            <span class={styles.time}>
              {clock(at())}
              <span class={styles.total}> / {clock(length())}</span>
            </span>
            {center()}
            <span class={styles.end}>
              {loopButton()}
              {rateButton()}
              {volumeControl}
              {fullButton()}
            </span>
          </div>
        </Match>
        <Match when={props.layout === 'panel'}>
          <div class={styles.controls}>
            <span class={styles.start}>
              {loopButton()}
              {rateButton()}
            </span>
            {center()}
            <span class={styles.end}>
              {volumeControl}
              {fullButton()}
            </span>
          </div>
        </Match>
      </Switch>
    </div>
  )
}
