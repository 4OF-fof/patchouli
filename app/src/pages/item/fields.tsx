import { For, Show, createEffect, createSignal, flush, onCleanup } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { useBackend, useEdits, useLibrary } from '../../app/services'
import { type Item, NOTE_LABEL, type Library, placeOf } from '../../model/library'
import { onFlush } from '../../model/persist'
import type { ItemDetails } from '../../plugins/types'
import { useOverlay } from '../../shell/overlay'
import { usePage } from '../../shell/page'
import { placeMenu } from '../../shell/selection/places'
import { middleClick } from '../../shell/tabs/newTab'
import { IconButton } from '../../ui/Button/IconButton'
import { Chip } from '../../ui/Chip/Chip'
import { Icon } from '../../ui/Icon/Icon'
import { TagPicker } from '../../ui/TagPicker/TagPicker'
import styles from './fields.module.css'

/** 「JPEG 画像」のように、拡張子と受け持つプラグインの名前を並べる。ノートは「ノート」 */
export const kindOf = (lib: Library, it: Item) =>
  it.note ? NOTE_LABEL : [it.ext.toUpperCase(), lib.formats.get(it.ext)?.name].filter(Boolean).join(' ')

/** ファイルの大きさと、プラグインが足す詳細。取れない環境では undefined のまま */
export function useDetails(id: () => string | undefined) {
  const backend = useBackend()
  const [details, setDetails] = createSignal<ItemDetails>()
  createEffect(id, (i) => {
    let live = true
    setDetails(undefined)
    if (i === undefined) return undefined
    void backend.itemDetails?.(i).then(
      (d) => live && setDetails(d),
      () => undefined,
    )
    return () => {
      live = false
    }
  })
  return details
}

/** ラベルと欄を 2 列に並べる。子は FieldKey と欄を交互に置く */
export function FieldGrid(props: { children: JSX.Element }) {
  return <div class={styles.fields}>{props.children}</div>
}

export function FieldKey(props: { children: JSX.Element }) {
  return <span class={styles.key}>{props.children}</span>
}

/** 下の区切り線の下に、ファイルの情報と操作を 1 行で並べる */
export function FactsRow(props: { facts: string; children?: JSX.Element }) {
  return (
    <div class={styles.foot}>
      <span class={styles.facts}>{props.facts}</span>
      {props.children}
    </div>
  )
}

/** 文中のリンクのように見せるボタン */
export function TextButton(props: {
  onClick: (e: MouseEvent & { currentTarget: HTMLButtonElement }) => void
  children: JSX.Element
}) {
  return (
    <button type="button" class={styles.text} onClick={(e) => props.onClick(e)}>
      {props.children}
    </button>
  )
}

/** Enter か離れたときに onChange を呼ぶ。空にしたときと Esc では元に戻す。 */
export function NameField(props: {
  value: string
  onChange: (name: string) => void
  /** 確定する前に名前を整える */
  clean?: (name: string) => string
  /** Enter で確定したあと。なければフォーカスを外す */
  onEnter?: () => void
  ref?: (el: HTMLInputElement) => void
  class?: string
}) {
  let el!: HTMLInputElement
  // Enter で確定したあとに離れても、名前が届くまでは同じ名前を送り直さない
  let sent: string | undefined
  createEffect(
    () => props.value,
    (v) => {
      sent = undefined
      if (el.ownerDocument.activeElement !== el) el.value = v
    },
  )
  const commit = () => {
    const raw = el.value.trim()
    const v = props.clean ? props.clean(raw) : raw
    el.value = v || props.value
    if (!v || v === props.value || v === sent) return
    sent = v
    props.onChange(v)
  }
  return (
    <input
      ref={(e) => {
        el = e
        props.ref?.(e)
      }}
      class={[styles.name, props.class]}
      type="text"
      aria-label="名前"
      spellcheck={false}
      onKeyDown={(e) => {
        if (e.isComposing) return
        if (e.key === 'Enter') {
          e.preventDefault()
          commit()
          if (props.onEnter) props.onEnter()
          else el.blur()
        } else if (e.key === 'Escape') {
          e.stopPropagation()
          el.value = props.value
          el.blur()
        }
      }}
      onBlur={commit}
    />
  )
}

const isWeb = (s: string) => /^https?:\/\//i.test(s)

/** 項目の URL。Enter か離れたときに確定し、Esc では元に戻す。空にしたときは '' を渡す */
export function UrlField(props: {
  value?: string
  onChange: (url: string) => void
  onOpen?: (url: string) => void
  /** 空にできないもの（ショートカットのリンク先など）。空にしたら元に戻す */
  required?: boolean
}) {
  let el!: HTMLInputElement
  const [text, setText] = createSignal(props.value ?? '')
  createEffect(
    () => props.value ?? '',
    (v) => {
      if (el.ownerDocument.activeElement !== el) {
        el.value = v
        setText(v)
      }
    },
  )
  const reset = () => {
    el.value = props.value ?? ''
    setText(el.value)
  }
  const commit = () => {
    const v = el.value.trim()
    if (v === (props.value ?? '') || (!v && props.required)) return reset()
    el.value = v
    props.onChange(v)
  }
  return (
    <div class={styles.url}>
      <input
        ref={el}
        class={styles.urlInput}
        type="text"
        inputmode="url"
        spellcheck={false}
        placeholder="URL を入力"
        aria-label="URL"
        onInput={(e) => setText(e.currentTarget.value.trim())}
        onKeyDown={(e) => {
          if (e.isComposing) return
          if (e.key === 'Enter') {
            e.preventDefault()
            commit()
            flush()
            el.blur()
          } else if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            reset()
            el.blur()
          }
        }}
        onBlur={commit}
      />
      <Show when={props.onOpen && isWeb(text())}>
        <IconButton size="sm" icon="external" label="URL を開く" onClick={() => props.onOpen?.(text())} />
      </Show>
    </div>
  )
}

/** 所属。押すと所属を変更するメニューを出す */
export function PlaceField(props: { item: Item }) {
  const { lib } = useLibrary()
  const edits = useEdits()
  const overlay = useOverlay()
  const name = () => lib().placeName(placeOf(props.item)) ?? '所属なし'
  return (
    <button
      type="button"
      class={styles.place}
      aria-haspopup="menu"
      aria-label={`所属：${name()}`}
      onClick={(e) =>
        overlay.menu({
          label: '所属を変更',
          anchor: e.currentTarget,
          items: placeMenu(lib(), placeOf(props.item), (to) => edits.moveItem(props.item.id, to)),
        })
      }
    >
      <span class={styles.placeName}>{name()}</span>
      <Icon name="chevronDown" size={12} class={styles.chevron} />
    </button>
  )
}

/** 付いているタグと、タグを付け外しする「追加」。タグを押すとタグの page を開く */
export function TagField(props: { item: Item }) {
  const backend = useBackend()
  const edits = useEdits()
  const page = usePage()
  const [picking, setPicking] = createSignal(false)
  const [suggested, setSuggested] = createSignal<string[] | null>()
  let add!: HTMLSpanElement
  const id = () => props.item.id
  const open = (tag: string) => page.open({ s: 'tag', tag })
  const pick = () => {
    const on = !picking()
    setPicking(on)
    const suggest = backend.tagDecisions?.suggestTags
    if (!on || !suggest) return
    const of = id()
    setSuggested(null)
    void suggest(of).then(
      (s) => id() === of && setSuggested(s),
      () => id() === of && setSuggested([]),
    )
  }
  return (
    <div class={styles.tags}>
      <For each={props.item.tags}>
        {(t) => (
          <span class={styles.chip} {...middleClick(() => open(t))}>
            <Chip
              kind="tag"
              onClick={() => open(t)}
              onRemove={() => edits.tagItem(id(), t, false)}
              removeLabel={`「# ${t}」を削除`}
            >
              # {t}
            </Chip>
          </span>
        )}
      </For>
      <span ref={add} class={styles.add}>
        <Chip kind="candidate" onClick={pick}>
          追加
        </Chip>
      </span>
      <TagPicker
        open={picking()}
        onClose={() => setPicking(false)}
        anchor={add}
        tags={edits.allTags()}
        recent={edits.recentTags()}
        suggested={suggested()}
        state={(t) => (props.item.tags.includes(t) ? 'on' : 'off')}
        onToggle={(t, on) => edits.tagItem(id(), t, on)}
      />
    </div>
  )
}

/** 書いている間は、保存した値で書き換えない。手が止まったとき、離れたとき、閉じたときに保存する。 */
export function MemoField(props: { item: Item }) {
  const edits = useEdits()
  let el!: HTMLTextAreaElement
  let timer = 0
  let saved = props.item.memo
  // 書いている途中で別の項目に替わっても、書いた項目に保存する
  let of = props.item.id
  const save = () => {
    clearTimeout(timer)
    if (el.value === saved) return
    saved = el.value
    edits.editItem(of, { memo: saved }, { memo: saved })
  }
  createEffect(
    () => ({ id: props.item.id, memo: props.item.memo }),
    (v) => {
      if (v.id !== of) {
        save()
        of = v.id
      } else if (el.ownerDocument.activeElement === el) return
      el.value = saved = v.memo
    },
  )
  onCleanup(onFlush(save))
  onCleanup(save)
  return (
    <textarea
      ref={el}
      class={styles.memo}
      aria-label="メモ"
      placeholder="メモを入力"
      onInput={() => {
        clearTimeout(timer)
        timer = window.setTimeout(save, 500)
      }}
      onBlur={save}
    />
  )
}
