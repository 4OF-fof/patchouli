import { For, Show, createEffect, createSignal, flush, onCleanup } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { useBackend, useEdits, useLibrary } from '../../app/services'
import { isFolderItem } from '../../model/folder'
import { type Item, NOTE_LABEL, type Library, placeOf, relDay, touchedLabel } from '../../model/library'
import { onFlush } from '../../model/persist'
import { fold } from '../../model/search'
import { bytes } from '../../model/units'
import type { ItemDetails } from '../../plugins/types'
import { usePage } from '../../shell/page'
import { PlacePicker } from '../../shell/places/PlacePicker'
import { middleClick } from '../../shell/tabs/newTab'
import { Chip, Icon, IconButton, TagPicker, ariaBool } from '@patchouli/ui'
import styles from './fields.module.css'

/** 「JPEG 画像」のように、拡張子と受け持つプラグインの名前を並べる。ノートは「ノート」 */
export const kindOf = (lib: Library, it: Item) =>
  it.note
    ? NOTE_LABEL
    : isFolderItem(it.ext)
      ? lib.formatLabel(it)
      : [it.ext.toUpperCase(), lib.formats.get(it.ext)?.name].filter(Boolean).join(' ')

/** 前の項目の値を残す長さ。読み終えるまで空にすると、送るたびに欄が消えて点滅する */
const KEEP_MS = 200

/** 項目ごとに読む値。読み終えるまでは前の項目の値を残し、KEEP_MS を過ぎたら空にする */
export function useLoaded<T>(id: () => string | undefined, load: (id: string) => Promise<T> | undefined) {
  const [value, setValue] = createSignal<T>()
  let clear: ReturnType<typeof setTimeout> | undefined
  const settle = (v: T | undefined) => {
    clearTimeout(clear)
    clear = undefined
    setValue(() => v)
  }
  createEffect(id, (i) => {
    let live = true
    const got = i === undefined ? undefined : load(i)
    if (!got) {
      settle(undefined)
      return undefined
    }
    // 続けて送っている間は、最初に送ったときから数える
    clear ??= setTimeout(() => settle(undefined), KEEP_MS)
    void got.then(
      (v) => live && settle(v),
      () => live && settle(undefined),
    )
    return () => {
      live = false
    }
  })
  onCleanup(() => clearTimeout(clear))
  return value
}

/** ファイルの大きさと、プラグインが足す詳細。取れない環境では undefined のまま。ショートカットは取り直した行が届いたら差し替える */
export function useDetails(id: () => string | undefined) {
  const backend = useBackend()
  const [fresh, setFresh] = createSignal<{ id: string; rows: ItemDetails['rows'] }>()
  const loaded = useLoaded<ItemDetails>(id, (i) => {
    setFresh(undefined)
    return backend.itemDetails?.(i)
  })
  onCleanup(backend.onDetails?.((i, rows) => setFresh({ id: i, rows })) ?? (() => {}))
  return () => {
    const d = loaded()
    const f = fresh()
    return d && f && f.id === id() ? { ...d, rows: f.rows } : d
  }
}

/** 項目の page の右に置く情報の列。上に見出しの行、下に節を並べる */
export function InfoPane(props: { head: JSX.Element; children: JSX.Element }) {
  return (
    <aside class={styles.pane} aria-label="情報">
      <div class={styles.paneHead}>{props.head}</div>
      <div class={styles.paneBody}>{props.children}</div>
    </aside>
  )
}

/** 見出しの行の名前。編集できないとき */
export function InfoTitle(props: { children: JSX.Element }) {
  return <span class={styles.paneTitle}>{props.children}</span>
}

/** 見出しの行で編集する名前 */
export function InfoName(props: {
  value: string
  onChange: (name: string) => void
  ref?: (el: HTMLInputElement) => void
}) {
  return <NameField class={styles.paneName} value={props.value} onChange={props.onChange} ref={props.ref} />
}

const [shut, setShut] = createSignal<ReadonlySet<string>>(new Set(['リンク']))

/** 見出しを押して折りたためる節。開け閉めは項目と page をまたいで節の名前ごとに覚える */
export function InfoSection(props: { title: string; count?: number; children: JSX.Element }) {
  const open = () => !shut().has(props.title)
  const toggle = () =>
    setShut((s) => {
      const next = new Set(s)
      if (!next.delete(props.title)) next.add(props.title)
      return next
    })
  return (
    <section class={styles.section}>
      <button type="button" class={styles.sectionHead} aria-expanded={ariaBool(open())} onClick={toggle}>
        <Icon name="chevronDown" size={14} class={styles.fold} />
        {props.title}
        <Show when={props.count !== undefined}>
          <span class={styles.sectionCount}>{props.count}</span>
        </Show>
      </button>
      <Show when={open()}>
        <div class={styles.rows}>{props.children}</div>
      </Show>
    </section>
  )
}

/** 節の 1 行。ラベルを左、値を右に置く。stack は値を下に広げる（複数行の入力など） */
export function InfoRow(props: { label: JSX.Element; stack?: boolean; children: JSX.Element }) {
  return (
    <div class={styles.row} data-stack={props.stack || undefined}>
      <span class={styles.key}>{props.label}</span>
      <div class={styles.value}>{props.children}</div>
    </div>
  )
}

/** 節の行の下に置く操作 */
export function InfoActions(props: { children: JSX.Element }) {
  return <div class={styles.actions}>{props.children}</div>
}

export interface FileRow {
  label: string
  value: string
  /** 押して開ける値（素材が指す URL） */
  open?: () => void
  /** 値を下に広げて折り返す（長い文） */
  wrap?: boolean
}

/** ライブラリの項目のファイルの情報。種類・プラグインが足す詳細・URL かサイズ・更新日 */
export function itemFileRows(lib: Library, it: Item, d: ItemDetails | undefined, openLink?: (url: string) => void) {
  const url = d?.url
  return [
    { label: '種類', value: kindOf(lib, it) },
    ...(d?.rows ?? []),
    ...(url ? [{ label: 'URL', value: url, open: openLink && (() => openLink(url)) }] : []),
    ...(d && !url ? [{ label: 'サイズ', value: bytes(d.size) }] : []),
    { label: '更新日', value: updatedOf(lib, it) },
  ] satisfies FileRow[]
}

/** 更新日。ファイルの更新日時が取れないときは、ライブラリで動かした日 */
export const updatedOf = (lib: Library, it: Item) =>
  it.mtime ? touchedLabel(lib.today, new Date(it.mtime)) : relDay(lib, it.moved)

export function FileRows(props: { rows: FileRow[] }) {
  return (
    <For each={props.rows}>
      {(r) => (
        <InfoRow label={r.label} stack={r.wrap}>
          <span class={r.wrap ? styles.wrap : styles.clip} title={r.wrap ? undefined : r.value}>
            <Show when={r.open} fallback={r.value}>
              {(open) => <TextButton onClick={() => open()()}>{r.value}</TextButton>}
            </Show>
          </span>
        </InfoRow>
      )}
    </For>
  )
}

/** 文中のリンクのように見せるボタン */
export function TextButton(props: {
  onClick: (e: MouseEvent & { currentTarget: HTMLButtonElement }) => void
  disabled?: boolean
  children: JSX.Element
}) {
  return (
    <button type="button" class={styles.text} disabled={props.disabled} onClick={(e) => props.onClick(e)}>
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
      autocomplete="off"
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
        autocomplete="off"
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

/** フォルダ。押すとフォルダを変更するポップオーバーを出す */
export function PlaceField(props: { item: Item }) {
  const { lib } = useLibrary()
  const edits = useEdits()
  const [picking, setPicking] = createSignal(false)
  let button!: HTMLButtonElement
  const name = () => lib().placeName(placeOf(props.item)) ?? 'フォルダなし'
  return (
    <>
      <button
        ref={button}
        type="button"
        class={styles.place}
        aria-haspopup="dialog"
        aria-expanded={ariaBool(picking())}
        aria-label={`フォルダ：${name()}`}
        onClick={() => setPicking(!picking())}
      >
        <span class={styles.placeName}>{name()}</span>
        <Icon name="chevronDown" size={12} class={styles.chevron} />
      </button>
      <PlacePicker
        open={picking()}
        onClose={() => setPicking(false)}
        anchor={button}
        current={[placeOf(props.item)]}
        onPick={(o) => edits.moveItem(props.item.id, o.place)}
      />
    </>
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
      <For each={props.item.tags.toSorted((a, b) => a.localeCompare(b, 'ja'))}>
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
        fold={fold}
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
