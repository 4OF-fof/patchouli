import {
  type Accessor,
  Show,
  createContext,
  createEffect,
  createSignal,
  onCleanup,
  onSettled,
  untrack,
  useContext,
} from 'solid-js'
import type { MenuAt } from '../../app/plugins'
import type { Watch } from '../../app/seen'
import { isFolderItem, splitType } from '../../model/folder'
import type { Item } from '../../model/library'
import { useFormats } from '../../plugins/formats'
import { useItemUi } from '../../plugins/itemUi'
import type { Fit } from '../../plugins/types'
import { type UiApi, loadUi } from '../../plugins/ui'
import { Icon, type IconRef, Spinner, isElement, useHost } from '@patchouli/ui'
import { usePlaced } from '../PluginView/placed'
import styles from './Thumb.module.css'

const Making = createContext<(id: string) => boolean>(() => false)

export const ThumbMakingProvider = Making
/** サムネイルを作成中か。 */
export const useThumbMaking = () => useContext(Making)

const Seen = createContext<Watch | null | undefined>(null)

/** 作成待ちのサムネイルのうち、画面に見えているものを知らせる。 */
export const ThumbSeenProvider = Seen

export interface ItemMenuControl {
  open: (id: string, at: MenuAt) => void
  /** いま開いているメニューの anchor。 */
  anchor: Accessor<Element | undefined>
}

const Menu = createContext<ItemMenuControl | null>(null)

/** サムネイルを右クリックしたときに、素材のメニューを出す。 */
export const ItemMenuProvider = Menu
/** 素材のメニュー。画面の「その他」のボタンからも、右クリックと同じメニューを出す。 */
export const useItemMenu = () => useContext(Menu)

/** ボタンの下に出す位置。画面の右の端にはみ出すときは、メニューの右の端がボタンの右の端にそろう。 */
export const menuBelow = (e: MouseEvent & { currentTarget: HTMLElement }): MenuAt => {
  const r = e.currentTarget.getBoundingClientRect()
  return { x: r.right, y: r.bottom + 4, anchor: e.currentTarget }
}

export interface ThumbProps {
  note?: boolean
  src?: string
  id?: string
  fit?: Fit
  /** 対応するプラグインがなければ、未対応の印を出す */
  ext?: string
  failed?: boolean
  /** 形式によらず出す印 */
  mark?: 'lock' | 'note'
  /** src はサイトアイコン。カードいっぱいに広げない */
  icon?: boolean
  /** ショートカットのアイコンの下に出す種類名。なければ拡張子 */
  label?: string
  title?: string
  excerpt?: string
  height?: number
  selected?: boolean
  dirty?: boolean
  /** false なら、右クリックしてもメニューを出さない。 */
  menu?: boolean
  class?: string
  /** 一覧のカードの項目。形式のスクリプトが thumb を書き出していれば、画像の代わりにスクリプトが描く */
  card?: Item
  /** スクリプトの thumb が描かなかったとき */
  onDecline?: () => void
}

/** 一覧のカードの項目を形式のスクリプトの thumb が描けるなら、描くスクリプトを返す。 */
export function useCardScript() {
  const formats = useFormats()
  const itemUi = useItemUi()
  return (it: Item) => {
    const f = formats().get(it.ext)
    return f?.scriptThumb && f.plugin && f.module && itemUi.ui ? { plugin: f.plugin, module: f.module } : undefined
  }
}

/** スクリプトの thumb に描き直させる鍵。名前・中身・サムネイルが変わると変わる。 */
export const cardKey = (it: Item) => `${it.id}:${it.name}:${it.mtime ?? ''}:${it.thumb ?? ''}`

/** スクリプトの thumb が描くカードの画像。false を返したら onDecline を呼ぶ。 */
function ScriptThumb(props: { url: string; api: UiApi; onDecline: () => void }) {
  let el!: HTMLSpanElement
  let off: (() => void) | undefined
  let closed = false
  const host = useHost()
  const drawn = usePlaced()
  const decline = () => {
    if (!closed) props.onDecline()
  }
  onSettled(() => {
    loadUi(props.url)
      .then(async (mod) => (closed || !mod.thumb ? false : mod.thumb(el, drawn(props.api), host)))
      .then((r) => {
        if (r === false) decline()
        else if (closed) r?.()
        else off = r ?? undefined
      })
      .catch((e: unknown) => {
        console.warn('カードの画像を描けない', e)
        decline()
      })
  })
  onCleanup(() => {
    closed = true
    try {
      off?.()
    } catch (e) {
      console.warn('カードの画像を閉じられない', e)
    }
  })
  return <span ref={el} class={styles.drawn} />
}

interface Face {
  icon?: IconRef
  image?: string
  label?: string | undefined
}

// 読み込み済みの画像はそのまま出し、まだの画像だけ読み込めてからフェードして出す。段を並べ直して作り直したときにちらつかせない
const waitLoad = (img: HTMLImageElement) =>
  queueMicrotask(() => {
    if (!img.complete) img.dataset.pending = ''
  })
const onLoaded = (e: Event & { currentTarget: HTMLImageElement }) => {
  delete e.currentTarget.dataset.pending
}

export function Thumb(props: ThumbProps) {
  const making = useContext(Making)
  const menu = useContext(Menu)
  const onContextMenu = (e: MouseEvent) => {
    if (!menu || !props.id || props.menu === false) return
    e.preventDefault()
    e.stopPropagation()
    const list = isElement(e.currentTarget) && !!e.currentTarget.closest('[data-card]')
    menu.open(props.id, { x: e.clientX, y: e.clientY, list })
  }
  const formats = useFormats()
  const isMaking = () => !!props.id && making(props.id)
  const face = (): Face | undefined => {
    if (props.note) return undefined
    if (props.src) return props.icon ? { image: props.src, label: props.label } : undefined
    if (props.mark) return { icon: props.mark }
    const ext = props.ext
    if (ext !== undefined && isFolderItem(ext)) {
      if (isMaking()) return undefined
      const f = formats().get(ext)
      return { icon: f?.icon ?? 'folder', label: f?.name ?? splitType(ext).kind }
    }
    const label = ext?.toUpperCase() || undefined
    const f = ext === undefined ? undefined : formats().get(ext)
    if (ext !== undefined && !f) return { icon: 'unknownFile', label }
    if (f?.archive && !f.thumbnail) return { icon: 'fileArchive', label }
    if (f?.link && !isMaking()) return { icon: 'globe', label: props.label ?? label }
    return props.failed ? { icon: 'imageOff' } : undefined
  }
  const itemUi = useItemUi()
  const script = useCardScript()
  /** スクリプトが描かなかったときの鍵。素材が変わって鍵が変われば描かせ直す。 */
  const [declined, setDeclined] = createSignal<string>()
  const drawn = () => {
    const it = props.card
    const ui = it && script(it)
    if (!it || !ui) return undefined
    const key = cardKey(it)
    return key === declined() ? undefined : { key, it, ui }
  }
  const drawKey = () => drawn()?.key
  const waiting = () => !drawKey() && !props.src && !props.note && !face() && isMaking()
  const watch = useContext(Seen)
  const [el, setEl] = createSignal<HTMLElement>()
  createEffect(
    () => {
      const e = el()
      const id = props.id
      return watch && e && id ? { id, e } : undefined
    },
    (v) => (watch && v ? watch(v.id, v.e) : undefined),
  )
  return (
    <span
      ref={setEl}
      class={`${styles.root} ${props.class ?? ''}`}
      data-note={!!props.note}
      data-fit={props.src && !drawKey() ? (props.fit ?? 'center') : undefined}
      data-selected={props.selected}
      onContextMenu={onContextMenu}
      style={{
        height: props.height ? `${props.height}px` : undefined,
      }}
    >
      <Show when={drawKey()} keyed>
        {(key: string) => {
          const d = untrack(drawn)!
          const p = itemUi.ui!(d.it, d.ui)
          return (
            <ScriptThumb
              url={p.url}
              api={p.api}
              onDecline={() => {
                setDeclined(key)
                props.onDecline?.()
              }}
            />
          )
        }}
      </Show>
      {props.src && !props.note && !props.icon && !drawKey() && (
        <img
          ref={waitLoad}
          class={styles.img}
          src={props.src}
          alt=""
          loading="lazy"
          decoding="async"
          draggable="false"
          onLoad={onLoaded}
          onError={onLoaded}
        />
      )}
      {props.note && (
        <>
          {props.title && <b>{props.title}</b>}
          {props.excerpt}
        </>
      )}
      <Show when={drawKey() ? undefined : face()}>
        {(f) => (
          <span class={styles.face}>
            {f().image ? (
              <img class={styles.mark} src={f().image} alt="" loading="lazy" decoding="async" draggable="false" />
            ) : (
              <Icon name={f().icon!} size={32} class={styles.mark} />
            )}
            {f().label && <span class={styles.label}>{f().label}</span>}
          </span>
        )}
      </Show>
      {waiting() && <Spinner class={styles.making} />}
      {props.dirty && <span class={styles.dirty} role="img" aria-label="未保存" data-tip="未保存" />}
    </span>
  )
}
