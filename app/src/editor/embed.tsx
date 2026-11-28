import { createSignal, onSettled } from 'solid-js'
import { type JSX, render } from '@solidjs/web'
import type { Embed, EmbedDraw } from './NoteEditor'
import { HostProvider, Icon, type IconName } from '@patchouli/ui'
import { AudioPlayer } from '../media/AudioPlayer/AudioPlayer'
import { PluginView } from '../media/PluginView/PluginView'
import { VideoPlayer } from '../media/VideoPlayer/VideoPlayer'
import { type Item, jacketOf } from '../model/library'
import type { LinkShown } from '../backend/types'
import { hostOf } from '../plugins/links'
import type { FormatInfo, ItemView, Part, UiRef } from '../plugins/types'
import { type UiApi, type UiItem, loadUi } from '../plugins/ui'

export interface EmbedHost {
  format: (ext: string) => FormatInfo | undefined
  view?: (id: string) => Promise<ItemView | null>
  waveform?: (id: string) => Promise<Uint8Array | null>
  ui?: (item: UiItem, part: Part, plugin: string) => UiApi
  uiUrl?: (ui: UiRef) => string
  linkOf?: (url: string, part: Part) => LinkShown
}

/** 埋め込みは本文の外の render で描くので、エディタの窓を部品に届ける。 */
const drawOf =
  (view: () => JSX.Element): EmbedDraw =>
  (el, host) =>
    render(() => <HostProvider value={host}>{view()}</HostProvider>, el)

/** URL の埋め込み。links のプラグインが受け持たなければ、ページの OGP からカードを作る。name はカードに出す名前。 */
async function linkEmbed(url: string, host: EmbedHost, name?: string, thumb?: string): Promise<Embed> {
  const shown = host.linkOf?.(url, 'embed')
  const ui = shown?.ui
  if (ui)
    return {
      kind: 'mount',
      key: `link:${ui.url}:${url}`,
      mount: drawOf(() => <PluginView url={ui.url} api={ui.api} link draw="embed" />),
    }
  const page = await shown?.page().catch(() => undefined)
  return {
    kind: 'page',
    image: thumb ?? page?.image,
    title: name ?? page?.title ?? hostOf(url) ?? url,
    site: url,
  }
}

/** ノートに URL を埋め込んだときの表示。links のプラグインが受け持たないものは、画像として読めなかったときだけカードにする。 */
export async function urlEmbedOf(url: string, host: EmbedHost, image: boolean): Promise<Embed | undefined> {
  if (!/^https?:\/\//i.test(url)) return undefined
  if (image && !host.linkOf?.(url, 'embed').ui) return undefined
  return linkEmbed(url, host)
}

function AudioEmbed(props: { it: Item; waveform?: (id: string) => Promise<Uint8Array | null> }) {
  // Loading で待つとプレーヤーが作り直されて再生が止まるので、波形は届いたら差し替える
  const [wave, setWave] = createSignal<Uint8Array | null>(null)
  onSettled(() => {
    let live = true
    void props.waveform?.(props.it.id).then(
      (w) => {
        if (live) setWave(w ?? null)
      },
      () => undefined,
    )
    return () => {
      live = false
    }
  })
  return (
    <AudioPlayer
      src={props.it.src ?? ''}
      wave={wave()}
      name={props.it.name}
      look="row"
      jacket={jacketOf(props.it)}
      local
    />
  )
}

const captionOf = (icon: IconName, name: string, label: string) => (el: HTMLElement) =>
  render(
    () => (
      <>
        <Icon name={icon} size={13} />
        <b>{name}</b> | {label}
      </>
    ),
    el,
  )

/**
 * ノートに埋め込んだときの表示。スクリプトの embed、詳細の表示の順に見る。
 * 詳細を組み込み UI で描く形式は、埋め込みには描かない。
 */
export async function embedOf(it: Item, host: EmbedHost): Promise<Embed> {
  const f = host.format(it.ext)
  const label = f?.name ?? it.ext.toUpperCase()
  const card: Embed = { kind: 'card', thumb: it.thumb, label }
  const make = host.ui
  const plugin = f?.plugin
  if (f?.module && plugin && make && host.uiUrl) {
    const url = host.uiUrl({ plugin, module: f.module })
    const mod = await loadUi(url).catch(() => undefined)
    const item = { id: it.id, name: it.name, ext: it.ext, url: it.src }
    if (mod?.embed)
      return {
        kind: 'mount',
        key: `ui:${url}:${it.id}:${it.name}:${it.src}`,
        mount: drawOf(() => <PluginView url={url} api={make(item, 'embed', plugin)} draw="embed" />),
      }
  }
  const v = await host.view?.(it.id).catch(() => null)
  if (v?.kind === 'image' && v.url?.startsWith('blob:')) URL.revokeObjectURL(v.url)
  if (v?.kind === 'ui') return { ...card, error: '埋め込みに対応していません' }
  if (v?.kind === 'link') return linkEmbed(v.url, host, it.name, it.thumb)
  // 読み解いた画像の URL は、捨てる時を決められないので本文では使わず、サムネイルを使う
  const image = captionOf('image', it.name, label)
  if (v?.kind === 'image' && !v.url && it.src) return { kind: 'image', src: it.src, caption: image }
  if (v?.kind === 'image' && it.thumb) return { kind: 'image', src: it.thumb, caption: image }
  const src = it.src
  if (v?.kind === 'video' && src)
    return {
      kind: 'mount',
      key: `video:${src}:${it.thumb}`,
      mount: drawOf(() => (
        <VideoPlayer src={src} poster={it.thumb} name={it.name} ratio={it.ratio} rate={false} local />
      )),
      caption: captionOf('video', it.name, label),
    }
  if (v?.kind === 'audio' && src)
    return {
      kind: 'mount',
      // 波形はサムネイルと一緒にできるので、サムネイルが変わったら描き直す
      key: `audio:${src}:${it.thumb}`,
      mount: drawOf(() => <AudioEmbed it={it} waveform={host.waveform} />),
      caption: captionOf('audio', it.name, label),
    }
  return card
}
