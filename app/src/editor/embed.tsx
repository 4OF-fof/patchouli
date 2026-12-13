import { runWithOwner } from 'solid-js'
import { type JSX, render } from '@solidjs/web'
import type { Embed, EmbedDraw } from './NoteEditor'
import { Icon, type IconName } from '@patchouli/ui'
import { AudioPlayer } from '../media/AudioPlayer/AudioPlayer'
import { type WaveformOf, useWaveform } from '../media/AudioPlayer/waveform'
import { VideoPlayer } from '../media/VideoPlayer/VideoPlayer'
import { type Item, jacketOf } from '../model/library'
import type { FormatInfo, ItemView } from '../model/format'
import { type Page, hostOf } from '../model/link'

export interface EmbedHost {
  format: (ext: string) => FormatInfo | undefined
  view?: (id: string) => Promise<ItemView | null>
  waveform?: WaveformOf
  linkPage?: (url: string) => Promise<Page>
}

/** 埋め込みは本文の外の render で描くので、エディタを置いた所の文脈を引き継ぐ。 */
const drawOf =
  (view: () => JSX.Element): EmbedDraw =>
  (el, owner) =>
    runWithOwner(owner, () => render(view, el))

/** URL の埋め込み。ページの OGP からカードを作る。name はカードに出す名前。 */
async function linkEmbed(url: string, host: EmbedHost, name?: string, thumb?: string): Promise<Embed> {
  const page = await host.linkPage?.(url).catch(() => undefined)
  return {
    kind: 'page',
    image: thumb ?? page?.image,
    title: name ?? page?.title ?? hostOf(url) ?? url,
    site: url,
  }
}

/** ノートに URL を埋め込んだときの表示。画像として読めなかったときだけカードにする。 */
export async function urlEmbedOf(url: string, host: EmbedHost, image: boolean): Promise<Embed | undefined> {
  if (!/^https?:\/\//i.test(url) || image) return undefined
  return linkEmbed(url, host)
}

function AudioEmbed(props: { it: Item; waveform?: WaveformOf }) {
  const wave = useWaveform(() => props.it, props.waveform)
  return (
    <AudioPlayer
      src={props.it.src ?? ''}
      wave={wave()?.wave ?? null}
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

/** ノートに埋め込んだときの表示。詳細の表示に合わせる。 */
export async function embedOf(it: Item, host: EmbedHost): Promise<Embed> {
  const f = host.format(it.ext)
  const label = f?.name ?? it.ext.toUpperCase()
  const card: Embed = { kind: 'card', thumb: it.thumb, label }
  const v = await host.view?.(it.id).catch(() => null)
  if (v?.kind === 'image' && v.url?.startsWith('blob:')) URL.revokeObjectURL(v.url)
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
