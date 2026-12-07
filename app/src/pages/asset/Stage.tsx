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
import { Button, Chip, Spinner, useDelayed, useSeen } from '@patchouli/ui'
import { AudioPlayer } from '../../media/AudioPlayer/AudioPlayer'
import { useWaveform } from '../../media/AudioPlayer/waveform'
import { ImageZoom } from '../../media/ImageZoom/ImageZoom'
import { PluginView } from '../../media/PluginView/PluginView'
import { Thumb } from '../../media/Thumb/Thumb'
import { Unsupported } from '../../media/Unsupported/Unsupported'
import { VideoPlayer } from '../../media/VideoPlayer/VideoPlayer'
import { WebPage } from '../../media/WebPage/WebPage'
import { NoteEditor } from '../../editor/NoteEditor'
import { isNoteEntry } from '../../model/archive'
import { isFolderItem } from '../../model/folder'
import { type Item, jacketOf, placeOf, thumbOf } from '../../model/library'
import type { Band } from '../../../plugins/sdk'
import { createBand } from '../../plugins/band'
import { pluginIcon } from '../../plugins/icons'
import { type SideHost, createSide } from '../../plugins/side'
import type { Blocker, ItemView } from '../../plugins/types'
import { type UiApi, type UiItem, uiItemOf } from '../../plugins/ui'
import { usePage } from '../../shell/page'
import { type Motion, animate, timing } from '@patchouli/motion'
import { kindOf, updatedOf } from '../item/fields'
import styles from './Stage.module.css'
import { createViews } from './views'
import { FolderFiles } from './FolderFiles'

export type ViewHost = NonNullable<Services['plugins']['viewHost']>

export interface StageProps {
  item: Item
  /** この秒から再生する */
  start?: number
  /** アーカイブの中のファイルなど、ライブラリの外のものを表示するとき。編集とライブラリの操作は出さない */
  outside?: { host?: ViewHost; openDefault?: () => Promise<void> }
  /** 次に出しそうな前後の素材。先に読んでおく */
  near?: Item[]
  /** 前後のどちらへ移ったか。素材が替わるときはこの向きに流す。なければそのまま差し替える */
  heading?: () => -1 | 1
  /** いま出している素材のスクリプトが帯と右の列に置くものの入れ物。スクリプトで描かないときは undefined */
  onSlots?: (slots: PageSlots | undefined) => void
}

/** スクリプトが帯と右の列に置くものの入れ物。 */
export interface PageSlots {
  band: Band
  side: SideHost
}

/** 表示するもの。同じ素材でも、これが変わったら読み直す。 */
type Look =
  | { id: string; kind: 'image' | 'video' | 'audio'; src: string }
  | { id: string; kind: 'ui'; src: string; item: UiItem; slots: PageSlots; api: () => UiApi }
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
  // 表示方法はプラグインが決めるので、プラグインを読み直したら読み直す
  const views = createMemo(() => {
    plugins.plugged()
    if (!host) return undefined
    const v = createViews(host.view)
    onCleanup(() => v.clear())
    return v
  })
  const viewOf = createMemo(() => (host && !unsupported() ? it().id : undefined))
  const view = createMemo<ItemView | null | undefined>((prev) => {
    const id = viewOf()
    const vs = views()
    return id && vs ? vs.view(id) : prev
  })
  const viewReady = createMemo(() => (isPending(() => view()) ? undefined : latest(view)))
  // 前後の素材は、いまの素材の表示方法が届いてから読み、いまの素材を待たせない
  createEffect(
    () => props.near,
    (near) => {
      const id = viewOf()
      const vs = views()
      if (!vs || !near?.length || props.outside) return
      void (id ? vs.view(id) : Promise.resolve()).then(() => vs.warm(near.filter(supported)))
    },
  )
  /** スクリプトの mount が扱わなかった素材と、代わりに出すもの。 */
  const [declined, setDeclined] = createSignal<{ id: string; view: ItemView | null }>()
  let disposed = false
  createEffect(
    () => declined()?.view,
    (v, prev) => {
      if (prev !== v) revokeView(prev)
    },
  )
  onCleanup(() => {
    disposed = true
    revokeView(declined()?.view)
  })
  const decline = (id: string) => {
    const v = viewReady()
    if (v?.kind !== 'ui') return
    if (!v.fallback) {
      setDeclined({ id, view: null })
      return
    }
    const settle = (x: ItemView | null) => {
      if (disposed || it().id !== id) revokeView(x)
      else setDeclined({ id, view: x })
    }
    v.fallback().then(settle, () => settle(null))
  }
  const shownWave = useWaveform(it, host?.waveform)
  /** いまの素材について決まったもの。決まるまでは、前の素材のものもサムネイルも出さない。 */
  const settled = () => !host || viewReady() !== undefined
  /** サムネイルを出す素材。次の素材の表示方法が決まるまでは、前の素材のものを出しておく。 */
  const thumbItem = createMemo<Item | undefined>((prev) => (settled() ? it() : prev))
  const lookOf = (a: Item): Look | undefined => {
    const d = declined()
    const v = d && d.id === a.id ? d.view : viewReady()
    if (!v) return undefined
    if (v.kind === 'ui') {
      const make = host?.ui
      const item = uiItemOf(a)
      const slots = { band: createBand(), side: createSide((name) => pluginIcon(v.plugin, name)) }
      return (
        make && {
          id: a.id,
          kind: 'ui',
          src: v.url,
          item,
          slots,
          api: () => make(item, v.plugin, slots.band, slots.side.side),
        }
      )
    }
    if (v.kind === 'link') return { id: a.id, kind: 'link', src: v.url, shown: host?.linkOf?.(v.url, 'view') }
    if (v.kind === 'note') return { id: a.id, kind: 'note', src: '', text: v.text }
    const src = (v.kind === 'image' && v.url) || a.src
    return src ? { id: a.id, kind: v.kind, src } : undefined
  }
  /** 表示するものごとの素材。押し出している前の素材は自分の素材で表示する */
  const owners = new WeakMap<Look, Item>()
  const ownerOf = (l: Look) => () => (it().id === l.id ? it() : (owners.get(l) ?? it()))
  const look = createMemo<Look | undefined>(
    () => {
      const a = it()
      const l = lookOf(a)
      if (l) owners.set(l, a)
      return l
    },
    { equals: sameLook },
  )
  /**
   * 先頭が出しているもの、2 つ目が裏で読んでいるもの。表示方法が決まるまでと、次の画像を読めるまでは、前の素材のものを出しておく。
   * 画像以外は前のものを鳴らし続けないよう、決まったらすぐに替える。
   */
  const [looks, setLooks] = createSignal<Look[]>([])
  /** 押し出している前の素材。流し終えたら外す */
  const [gone, setGone] = createSignal<Look[]>([])
  /** 帯に並べる位置。いまの素材を 0 に置き、次の素材を進む向きの隣に置いて帯ごと流す */
  const [slots, setSlots] = createSignal(new Map<Look, number>())
  const panels = new WeakMap<Look, HTMLElement>()
  let strip: HTMLDivElement | undefined
  let flow: Motion | undefined
  const settle = (now: Look | undefined) => {
    flow?.stop()
    flow = undefined
    setGone([])
    setSlots(new Map(now ? [[now, 0]] : []))
  }
  /** 帯のいまのずれ（幅に対する %） */
  const offset = () => {
    if (!strip || !flow) return 0
    const r = strip.getBoundingClientRect()
    return r.width ? ((r.left - root.getBoundingClientRect().left) / r.width) * 100 : 0
  }
  /** 出している素材を was から now に替えるときは帯を進む向きに流す。流している途中ならいまのずれから続ける */
  const move = (was: Look | undefined, now: Look | undefined) => {
    const d = props.heading?.()
    if (!was || !now || was.id === now.id || !d || !strip) return settle(now)
    const at = offset()
    const to = (slots().get(was) ?? 0) + d
    const end = -to * 100
    const lo = Math.min(at, end)
    const hi = Math.max(at, end)
    // 流し終えるまでに一度も見えないものと、次の素材を置く位置にあるものは外す
    const kept = [...gone(), was].filter((l) => {
      const s = (slots().get(l) ?? 0) * 100
      return s !== to * 100 && s + lo < 100 && s + hi > -100
    })
    for (const m of panels.get(was)?.querySelectorAll<HTMLMediaElement>('video, audio') ?? []) m.pause()
    setGone(kept)
    setSlots(new Map([...kept.map((l) => [l, slots().get(l) ?? 0] as const), [now, to]]))
    flow?.stop()
    const m = animate(strip, { translate: [`${at}% 0`, `${end}% 0`] }, timing(root))
    flow = m
    void m.finished.then((done) => {
      if (done && flow === m) settle(looks()[0])
    })
  }
  const put = (list: Look[]) => {
    const [was] = looks()
    if (list[0] !== was) move(was, list[0])
    setLooks(list)
  }
  createEffect(look, (next) => {
    const [now] = looks()
    if (!next) {
      if (!now || settled()) put([])
      return
    }
    const swap = !now || sameLook(now, next) || (now.id !== next.id && next.kind !== 'image')
    put(swap ? [next] : [now, next])
  })
  const ready = (l: Look) => {
    if (looks()[1] === l) put([l])
  }
  createEffect(
    () => {
      const [l] = looks()
      return l?.kind === 'ui' ? l.slots : undefined
    },
    (page) => {
      props.onSlots?.(page)
    },
  )
  // 裏で読んでいるものが手間取るときだけ、待っていることを示す
  const slow = useDelayed(() => looks().length > 1, '--delay-busy')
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

  // 裏のタブで開いた素材は鳴らさず、初めて表に出したときに鳴らす
  const seen = useSeen()
  createEffect(
    seen,
    (on) => {
      if (!on) return
      const [l] = looks()
      for (const m of (l && panels.get(l)?.querySelectorAll<HTMLMediaElement>('video, audio')) || [])
        if (m.readyState >= HTMLMediaElement.HAVE_METADATA) void m.play().catch(() => undefined)
    },
    { defer: true },
  )

  const lookView = (l: Look) => {
    const a = ownerOf(l)
    const onReady = () => ready(l)
    const onUnsupported = () => setBroken(l.src)
    // 裏で読み直しているものは鳴らさない。looks はプレーヤーが読むときに調べる。ここで読むと替えるたびにビューが作り直される
    const autoplay = () => looks()[0] === l && seen()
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
          autoplay={autoplay()}
          autoHide={false}
          stage
          fullscreen={() => root}
          onReady={onReady}
          onUnsupported={onUnsupported}
        />
      )
    // 波形はいまの素材の分だけを持つ。押し出しているあいだは届いていた波形を出し続ける
    let heard: Uint8Array | null = null
    const wave = () => {
      const w = shownWave()
      if (w?.id === l.id) heard = w.wave
      return heard
    }
    return (
      <AudioPlayer
        src={l.src}
        wave={wave()}
        name={a().name}
        look="stage"
        jacket={jacketOf(a())}
        class={styles.audio}
        start={props.start}
        autoplay={autoplay()}
        onReady={onReady}
        onUnsupported={onUnsupported}
      >
        <AudioHead item={a()} outside={!!props.outside} />
      </AudioPlayer>
    )
  }
  // フォルダの素材は、種類のプラグインがないか表示しないときに中のファイルを並べる
  const inside = () => isFolderItem(it().ext) && !props.outside && (unsupported() || (settled() && !look()))
  const unreadable = () => {
    if (undecoded()) return 'decoder' as const
    if (settled() && !look() && it().thumbFailed) return 'file' as const
    return undefined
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
        <Match when={inside()}>
          <FolderFiles item={it()} missing={unsupported()} />
        </Match>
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
        <Match when={unreadable()}>
          {(why) => (
            <Unsupported
              name={it().name}
              ext={it().ext}
              label={lib().formatLabel(it())}
              unreadable={why()}
              onReveal={reveal()}
              onOpenDefault={openDefault()}
              openDefaultDisabled={backend.sealed}
            />
          )}
        </Match>
        <Match when={looks().length}>
          <div ref={strip} class={styles.strip}>
            <For each={[...gone(), ...looks()]}>
              {(l) => (
                <div
                  ref={(el) => panels.set(l, el)}
                  class={styles.look}
                  data-next={looks()[1] === l || undefined}
                  inert={gone().includes(l)}
                  style={{ translate: `${(slots().get(l) ?? 0) * 100}% 0` }}
                >
                  {lookView(l)}
                </div>
              )}
            </For>
          </div>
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

/** 音声の右の列の上に出す、種類と更新日・名前・フォルダとタグ */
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
          <Show when={lib().placeName(placeOf(props.item))}>{(p) => <Chip kind="folder">{p()}</Chip>}</Show>
          <For each={props.item.tags}>{(t) => <Chip kind="tag"># {t}</Chip>}</For>
        </span>
      </Show>
    </div>
  )
}
