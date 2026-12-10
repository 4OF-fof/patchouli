import { Show, createSignal } from 'solid-js'
import type { JSX } from '@solidjs/web'
import type { Item } from '../../model/library'
import { prefs } from '../../model/prefs'
import { useFormats } from '../../plugins/formats'
import { useItemUi } from '../../plugins/itemUi'
import type { Fit } from '../../plugins/types'
import { clock } from '../PlayerBar/clock'
import { createMediaState } from '../PlayerBar/media'
import { type ScriptOptions, useScript } from '../PluginView/script'
import styles from './HoverPreview.module.css'

export interface HoverOptions {
  clock?: boolean
}

export function useHoverPreview() {
  const formats = useFormats()
  const host = useItemUi()
  return (it: Item, opts?: HoverOptions): (() => JSX.Element) | undefined => {
    if (!prefs().hoverPreview) return undefined
    const f = it.note ? undefined : formats().get(it.ext)
    const src = it.src
    const media =
      it.media === 'video' && src
        ? () => <VideoHover src={src} fit={it.fit} clock={opts?.clock} />
        : it.media === 'audio' && src
          ? () => <AudioHover src={src} wave={it.waveThumb ? it.thumb : undefined} fit={it.fit} clock={opts?.clock} />
          : undefined
    const make = host.ui
    const ui = f?.module && f.plugin ? { plugin: f.plugin, module: f.module } : undefined
    if (ui && make)
      return () => {
        const p = make(it, ui)
        return (
          <PluginHover
            source={() => p}
            pick={(mod, _, place) => mod.hover && ((el) => mod.hover?.(el, place(p.api)))}
            fallback={media}
          />
        )
      }
    const link = host.link
    if (f?.link && link)
      return () => (
        <PluginHover
          source={() => link(it)}
          pick={({ links }, p, place) => links?.hover && ((el) => links.hover?.(el, place(p.api)))}
        />
      )
    return media
  }
}

const played = (at: number, length: number) => Math.min(100, (at / length) * 100)

/** 再生した位置と長さ。サムネイルの下に重ねる。track がなければ時間だけ出す。 */
function Progress(props: { at: number; length: number; clock?: boolean; track?: boolean }) {
  return (
    <Show when={props.length > 0}>
      <Show when={props.clock ?? true}>
        <span class={styles.time}>
          {clock(props.at)} / {clock(props.length)}
        </span>
      </Show>
      <Show when={props.track ?? true}>
        <span class={styles.track}>
          <span class={styles.done} style={{ width: `${played(props.at, props.length)}%` }} />
        </span>
      </Show>
    </Show>
  )
}

/**
 * 音声はサムネイルをそのまま見せる。波形のサムネイル（wave）なら、その絵を型にして再生したところまでの棒に色を付ける。
 * ジャケットのときは、再生した位置を下の帯で出す。
 */
export function AudioHover(props: { src: string; wave?: string; fit?: Fit; clock?: boolean }) {
  const [ready, setReady] = createSignal(false)
  const [audio, setAudio] = createSignal<HTMLAudioElement>()
  const { at, length } = createMediaState(audio)
  return (
    <span class={styles.root} data-ready={ready()}>
      {/* oxlint-disable-next-line jsx-a11y/media-has-caption -- サムネイルでの短い再生 */}
      <audio
        ref={setAudio}
        src={props.src}
        muted={!prefs().hoverSound}
        autoplay
        loop
        onPlaying={() => setReady(true)}
      />
      <Show when={ready()}>
        <Show when={props.wave && length() > 0 && props.wave}>
          {(wave) => (
            <span
              class={styles.bars}
              data-fit={props.fit ?? 'center'}
              style={{
                'mask-image': `url("${wave()}")`,
                'clip-path': `inset(0 ${100 - played(at(), length())}% 0 0)`,
              }}
            />
          )}
        </Show>
        <Progress at={at()} length={length()} clock={props.clock} track={!props.wave} />
      </Show>
    </span>
  )
}

export function VideoHover(props: { src: string; fit?: Fit; clock?: boolean }) {
  const [ready, setReady] = createSignal(false)
  const [video, setVideo] = createSignal<HTMLVideoElement>()
  const { at, length } = createMediaState(video)
  return (
    <span class={styles.root} data-ready={ready()}>
      {/* oxlint-disable-next-line jsx-a11y/media-has-caption -- サムネイルでの短い再生 */}
      <video
        ref={setVideo}
        class={styles.video}
        data-fit={props.fit ?? 'center'}
        src={props.src}
        muted={!prefs().hoverSound}
        autoplay
        loop
        playsinline
        onPlaying={() => setReady(true)}
      />
      <Show when={ready()}>
        <Progress at={at()} length={length()} clock={props.clock} />
      </Show>
    </span>
  )
}

/** スクリプトが hover を書き出していないか、描くのに失敗したら fallback を出す。 */
function PluginHover<S extends { url: string }>(
  props: Pick<ScriptOptions<S>, 'source' | 'pick'> & { fallback?: () => JSX.Element },
) {
  let el!: HTMLSpanElement
  const [fallen, setFallen] = createSignal(false)
  useScript({
    el: () => el,
    source: () => props.source(),
    pick: (mod, s, place) => props.pick(mod, s, place),
    onDecline: () => setFallen(true),
    onError: () => setFallen(true),
  })
  return (
    <Show when={!fallen()} fallback={props.fallback?.()}>
      <span ref={el} class={styles.root} data-ready="true" />
    </Show>
  )
}
