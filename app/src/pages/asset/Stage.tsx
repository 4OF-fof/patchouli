import {
  For,
  Loading,
  Match,
  Show,
  Switch,
  createEffect,
  createMemo,
  createSignal,
  isPending,
  latest,
  onCleanup,
} from 'solid-js'
import { type Services, useBackend, useLibrary, useNav, usePlugins } from '../../app/services'
import type { LinkShown } from '../../backend/types'
import { Spinner } from '../../ui/Spinner/Spinner'
import { AudioPlayer } from '../../media/AudioPlayer/AudioPlayer'
import { ImageZoom } from '../../media/ImageZoom/ImageZoom'
import { PluginView } from '../../media/PluginView/PluginView'
import { Thumb } from '../../media/Thumb/Thumb'
import { Unsupported } from '../../media/Unsupported/Unsupported'
import { VideoPlayer } from '../../media/VideoPlayer/VideoPlayer'
import { WebPage } from '../../media/WebPage/WebPage'
import { NoteEditor } from '../../editor/NoteEditor'
import { isNoteEntry } from '../../model/archive'
import { type Item, jacketOf, placeOf, thumbOf } from '../../model/library'
import type { Blocker, ItemView } from '../../plugins/types'
import type { UiApi, UiItem } from '../../plugins/ui'
import { usePage } from '../../shell/page'
import { Button } from '../../ui/Button/Button'
import { Chip } from '../../ui/Chip/Chip'
import { delayOf } from '../../ui/tokens'
import { kindOf, updatedOf } from '../item/fields'
import styles from './Stage.module.css'
import { createViews } from './views'

export type ViewHost = NonNullable<Services['plugins']['viewHost']>

export interface StageProps {
  item: Item
  /** この秒から再生する */
  start?: number
  /** アーカイブの中のファイルなど、ライブラリの外のものを表示するとき。編集とライブラリの操作は出さない */
  outside?: { host?: ViewHost; openDefault?: () => Promise<void> }
  /** 次に出しそうな前後の素材。先に読んでおく */
  near?: Item[]
}

/** 表示するもの。同じ素材でも、これが変わったら読み直す。 */
type Look =
  | { id: string; kind: 'image' | 'video' | 'audio'; src: string }
  | { id: string; kind: 'ui'; src: string; item: UiItem; api: () => UiApi }
  | { id: string; kind: 'link'; src: string; shown?: LinkShown }
  | { id: string; kind: 'note'; src: string; text: string }

const sameLook = (x: Look | undefined, y: Look | undefined) =>
  x === y ||
  (!!x &&
    !!y &&
    x.id === y.id &&
    x.kind === y.kind &&
    x.src === y.src &&
    (x.kind !== 'ui' || (y.kind === 'ui' && x.item.name === y.item.name && x.item.url === y.item.url)) &&
    (x.kind !== 'note' || (y.kind === 'note' && x.text === y.text)))

const revokeView = (v: ItemView | null | undefined) => {
  if (v?.kind === 'image' && v.url?.startsWith('blob:')) URL.revokeObjectURL(v.url)
}

/** 再生の操作を隠すまでの、カーソルが止まってからの時間（ms） */
const HIDE_AFTER = 2000

/** 素材の詳細の中央。素材を形式に合わせて表示し、読み込めないときはサムネイルと理由を出す。 */
export function Stage(props: StageProps) {
  const { lib } = useLibrary()
  const backend = useBackend()
  const plugins = usePlugins()
  const nav = useNav()
  const page = usePage()
  const host = props.outside ? props.outside.host : plugins.viewHost
  let root!: HTMLDivElement
  const it = () => props.item

  const supported = (a: Item) => lib().formats.has(a.ext) || isNoteEntry(a)
  const unsupported = () => !supported(it())
  const blockerOf = createMemo(() => (unsupported() ? it().ext : undefined))
  const blocker = createMemo<Blocker | null | undefined>((prev) => {
    const ext = blockerOf()
    return ext
      ? plugins.blockerOf(ext).then(
          (b) => b ?? null,
          () => null,
        )
      : prev
  })
  const views = host && createViews(host.view)
  onCleanup(() => views?.clear())
  const viewOf = createMemo(() => (host && !unsupported() ? it().id : undefined))
  const view = createMemo<ItemView | null | undefined>((prev) => {
    const id = viewOf()
    return id && views ? views.view(id) : prev
  })
  const viewReady = createMemo(() => (isPending(() => view()) ? undefined : latest(view)))
  // 前後の素材は、いまの素材の表示方法が届いてから読み、いまの素材を待たせない
  createEffect(
    () => props.near,
    (near) => {
      const id = viewOf()
      if (!views || !near?.length) return
      void (id ? views.view(id) : Promise.resolve()).then(() => views.warm(near.filter(supported)))
    },
  )
  /** スクリプトの mount が扱わなかった素材と、代わりに出すもの。 */
  const [declined, setDeclined] = createSignal<{ id: string; view: ItemView | null }>()
  createEffect(
    () => declined()?.view,
    (v, prev) => {
      if (prev !== v) revokeView(prev)
    },
  )
  onCleanup(() => revokeView(declined()?.view))
  const decline = (id: string) => {
    const v = viewReady()
    if (v?.kind !== 'ui' || !v.fallback) return
    v.fallback().then(
      (x) => setDeclined({ id, view: x }),
      () => setDeclined({ id, view: null }),
    )
  }
  // 波形はサムネイルと一緒にできるので、サムネイルが変わったら読み直す
  const waveOf = createMemo(() => (host?.waveform ? { id: it().id, thumb: it().thumb } : undefined), {
    equals: (x, y) => x?.id === y?.id && x?.thumb === y?.thumb,
  })
  // 波形は作るのに時間がかかる。Loading で待つとプレーヤーが作り直されて再生が止まるので、届いたら差し替える
  const [shownWave, setShownWave] = createSignal<{ id: string; wave: Uint8Array | null }>()
  createEffect(waveOf, (w) => {
    const of = host?.waveform
    if (!w || !of) return undefined
    let live = true
    setShownWave((prev) => (prev?.id === w.id ? prev : { id: w.id, wave: null }))
    void of(w.id)
      .then(
        (x) => x ?? null,
        () => null,
      )
      .then((x) => {
        if (live) setShownWave({ id: w.id, wave: x })
      })
    return () => {
      live = false
    }
  })
  /** いまの素材について決まったもの。決まるまでは、前の素材のものもサムネイルも出さない。 */
  const settled = () => !host || viewReady() !== undefined
  /** サムネイルを出す素材。次の素材の表示方法が決まるまでは、前の素材のものを出しておく。 */
  const thumbItem = createMemo<Item | undefined>((prev) => (settled() ? it() : prev))
  const look = createMemo<Look | undefined>(
    () => {
      const a = it()
      const d = declined()
      const v = d && d.id === a.id ? d.view : viewReady()
      if (!v) return undefined
      if (v.kind === 'ui') {
        const make = host?.ui
        const item = { id: a.id, name: a.name, ext: a.ext, url: a.src }
        return make && { id: a.id, kind: 'ui', src: v.url, item, api: () => make(item, 'view', v.plugin) }
      }
      if (v.kind === 'link') return { id: a.id, kind: 'link', src: v.url, shown: host?.linkOf?.(v.url, 'view') }
      if (v.kind === 'note') return { id: a.id, kind: 'note', src: '', text: v.text }
      const src = (v.kind === 'image' && v.url) || a.src
      return src ? { id: a.id, kind: v.kind, src } : undefined
    },
    { equals: sameLook },
  )
  /**
   * 先頭が出しているもの、2 つ目が裏で読んでいるもの。表示方法が決まるまでと、次の画像を読めるまでは、前の素材のものを出しておく。
   * 画像以外は前のものを鳴らし続けないよう、決まったらすぐに替える。
   */
  const [looks, setLooks] = createSignal<Look[]>([])
  createEffect(look, (next) => {
    const [now] = looks()
    if (!next) {
      if (!now || settled()) setLooks([])
      return
    }
    const swap = !now || sameLook(now, next) || (now.id !== next.id && next.kind !== 'image')
    setLooks(swap ? [next] : [now, next])
  })
  const ready = (l: Look) => {
    if (looks()[1] === l) setLooks([l])
  }
  // 裏で読んでいるものが手間取るときだけ、待っていることを示す
  const [slow, setSlow] = createSignal(false)
  createEffect(
    () => looks().length > 1,
    (waiting) => {
      setSlow(false)
      if (!waiting) return undefined
      const t = window.setTimeout(() => setSlow(true), delayOf(root, '--delay-busy'))
      return () => clearTimeout(t)
    },
  )
  /** WebView のデコーダーで読めなかったものの src。 */
  const [broken, setBroken] = createSignal<string>()
  const undecoded = () => {
    const l = looks()[0]
    return !!l && l.kind !== 'ui' && broken() === l.src
  }

  // 再生の操作は、カーソルを動かしたときに出し、止まって 2 秒で隠す。再生中も止めている間も同じ
  const [near, setNear] = createSignal(false)
  let timer = 0
  const wake = () => {
    setNear(true)
    clearTimeout(timer)
    timer = window.setTimeout(() => {
      if (root.querySelector('[role="group"]:hover')) wake()
      else setNear(false)
    }, HIDE_AFTER)
  }
  onCleanup(() => clearTimeout(timer))

  const lookView = (l: Look, a: () => Item) => {
    const onReady = () => ready(l)
    const onUnsupported = () => setBroken(l.src)
    // 裏で読み直しているものは、出しているものと重ねて鳴らさない
    const autoplay = looks()[0] === l
    if (l.kind === 'ui')
      return (
        <PluginView url={l.src} api={l.api()} class={styles.fill} onReady={onReady} onDecline={() => decline(l.id)} />
      )
    if (l.kind === 'note') {
      queueMicrotask(onReady)
      return (
        <div class={[styles.fill, styles.note]}>
          <NoteEditor lib={lib()} noteId={a().id} place={placeOf(a())} value={l.text} readOnly class={styles.noteDoc} />
        </div>
      )
    }
    if (l.kind === 'link') {
      const ui = l.shown?.ui
      if (ui) return <PluginView url={ui.url} api={ui.api} link class={styles.fill} onReady={onReady} />
      queueMicrotask(onReady)
      return <WebPage url={l.src} browser={host?.browser} onOpenDefault={host?.openUrl} class={styles.fill} />
    }
    if (l.kind === 'image')
      return (
        <ImageZoom
          src={l.src}
          name={a().name}
          class={styles.fill}
          fullscreen={() => root}
          onReady={onReady}
          onUnsupported={onUnsupported}
        />
      )
    if (l.kind === 'video')
      return (
        <VideoPlayer
          src={l.src}
          poster={a().thumb}
          name={a().name}
          class={styles.fill}
          start={props.start}
          autoplay={autoplay}
          autoHide={false}
          stage
          fullscreen={() => root}
          onReady={onReady}
          onUnsupported={onUnsupported}
        />
      )
    return (
      <AudioPlayer
        src={l.src}
        wave={shownWave()?.wave ?? null}
        name={a().name}
        look="stage"
        jacket={jacketOf(a())}
        class={styles.audio}
        start={props.start}
        autoplay={autoplay}
        onReady={onReady}
        onUnsupported={onUnsupported}
      >
        <AudioHead item={a()} outside={!!props.outside} />
      </AudioPlayer>
    )
  }
  const reveal = () => (props.outside ? undefined : backend.revealItem && (() => backend.revealItem!(it().id)))
  const openDefault = () =>
    props.outside ? props.outside.openDefault : backend.openItemDefault && (() => backend.openItemDefault!(it().id))
  const openArchive = () => {
    const v = nav.itemView(it().id)
    if (v) page.open(v)
  }

  return (
    <div
      ref={root}
      class={styles.root}
      data-controls={near() || undefined}
      onPointerMove={wake}
      onPointerDown={wake}
      onPointerLeave={wake}
    >
      <Switch
        fallback={
          <Loading>
            <Show when={thumbItem()}>
              {(a) => (
                <>
                  <Thumb {...thumbOf(a(), 'L')} class={styles.box} menu={!props.outside} />
                  <Show when={!props.outside && lib().formats.get(a().ext)?.archive}>
                    <Button class={styles.archive} onClick={openArchive}>
                      内容を表示
                    </Button>
                  </Show>
                </>
              )}
            </Show>
          </Loading>
        }
      >
        <Match when={unsupported()}>
          <Loading>
            <Show when={!isPending(() => blocker())}>
              <Unsupported
                name={it().name}
                ext={it().ext}
                label={lib().formatLabel(it())}
                blocker={latest(blocker) ?? undefined}
                onEnable={plugins.enablePlugin}
                onOpenPlugins={plugins.openPlugins}
                onReveal={reveal()}
                onOpenDefault={openDefault()}
                openDefaultDisabled={backend.sealed}
              />
            </Show>
          </Loading>
        </Match>
        <Match when={undecoded()}>
          <Unsupported
            name={it().name}
            ext={it().ext}
            label={lib().formatLabel(it())}
            decoder
            onReveal={reveal()}
            onOpenDefault={openDefault()}
            openDefaultDisabled={backend.sealed}
          />
        </Match>
        <Match when={looks().length}>
          <For each={looks()}>
            {(l, n) => (
              <div class={styles.look} data-next={n() > 0 || undefined}>
                {lookView(l, it)}
              </div>
            )}
          </For>
          <Show when={slow()}>
            <div class={styles.veil}>
              <Spinner size={28} />
            </div>
          </Show>
        </Match>
      </Switch>
    </div>
  )
}

/** 音声の右の列の上に出す、種類と更新日・名前・所属とタグ */
function AudioHead(props: { item: Item; outside: boolean }) {
  const { lib } = useLibrary()
  const meta = () =>
    [kindOf(lib(), props.item), !props.outside && updatedOf(lib(), props.item)].filter(Boolean).join('・')
  return (
    <div class={styles.audioHead}>
      <span class={styles.audioMeta}>{meta()}</span>
      <span class={styles.audioName}>{props.item.name}</span>
      <Show when={!props.outside && (lib().placeName(placeOf(props.item)) || props.item.tags.length)}>
        <span class={styles.audioChips}>
          <Show when={lib().placeName(placeOf(props.item))}>{(p) => <Chip kind="project">{p()}</Chip>}</Show>
          <For each={props.item.tags}>{(t) => <Chip kind="tag"># {t}</Chip>}</For>
        </span>
      </Show>
    </div>
  )
}
