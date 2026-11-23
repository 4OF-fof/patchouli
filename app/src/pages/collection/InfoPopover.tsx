import { For, Show, createEffect, createSignal, onCleanup } from 'solid-js'
import { useBackend, useEdits, useLibrary } from '../../app/services'
import { type Item, NOTE_LABEL, placeOf, relDay, touchedLabel } from '../../model/library'
import { onFlush } from '../../model/persist'
import { bytes } from '../../model/units'
import { useFormats } from '../../plugins/formats'
import { useOverlay } from '../../shell/overlay'
import { placeMenu } from '../../shell/selection/places'
import { IconButton } from '../../ui/Button/IconButton'
import { Chip } from '../../ui/Chip/Chip'
import { Icon } from '../../ui/Icon/Icon'
import { Popover } from '../../ui/Popover/Popover'
import { TagPicker } from '../../ui/TagPicker/TagPicker'
import type { Info } from './info'
import styles from './InfoPopover.module.css'

export interface InfoPopoverProps {
  info: Info
  /** 項目のカードを並べている所。並びが変わってカードが作り直されたら、ここから探し直す */
  scope: () => HTMLElement
  onOpen: (it: Item) => void
}

const typing = (t: EventTarget | null) => t instanceof Element && !!t.closest('input, textarea')

/** 開いているポップオーバーやメニューの中。上に重ねたメニューを操作しても閉じない */
const inLayer = (t: EventTarget | null) => t instanceof Element && !!t.closest('[popover]')

/** 項目の横に重ねる情報。名前・所属・タグ・メモを編集でき、ピン留めもここで切り替える。 */
export function InfoPopover(props: InfoPopoverProps) {
  const { lib } = useLibrary()
  let root!: HTMLDivElement
  const id = () => props.info.target()?.id
  const shown = () => {
    const i = id()
    return !!i && lib().byId.has(i)
  }

  const onDown = (e: PointerEvent) => {
    if (!inLayer(e.target)) props.info.close()
  }
  // 外側のクリックと Esc で閉じる。カーソルで開いただけのものは、一覧をスクロールしても閉じる
  createEffect(
    () => props.info.target(),
    (t) => {
      if (!t) return undefined
      const doc = t.anchor.ownerDocument
      const win = doc.defaultView ?? window
      const onKey = (e: KeyboardEvent) => {
        if (e.key !== 'Escape' || e.isComposing || inLayer(doc.activeElement)) return
        e.preventDefault()
        e.stopPropagation()
        props.info.close()
      }
      const onScroll = (e: Event) => {
        if (!inLayer(e.target) && (!t.held || !t.anchor.isConnected)) props.info.close()
      }
      const scope = props.scope()
      const rebuilt = new MutationObserver(() => {
        if (t.anchor.isConnected) return
        const el = scope.querySelector<HTMLElement>(`[data-select="${CSS.escape(t.id)}"]`)
        if (el) props.info.move(el)
        else props.info.close()
      })
      if (t.focus) queueMicrotask(() => root.focus())
      rebuilt.observe(scope, { childList: true, subtree: true })
      doc.addEventListener('pointerdown', onDown, true)
      win.addEventListener('keydown', onKey, true)
      win.addEventListener('scroll', onScroll, { capture: true, passive: true })
      return () => {
        rebuilt.disconnect()
        doc.removeEventListener('pointerdown', onDown, true)
        win.removeEventListener('keydown', onKey, true)
        win.removeEventListener('scroll', onScroll, { capture: true })
      }
    },
  )

  // 中身は閉じる前に消えるため、中にあるフォーカスは先に項目のカードへ戻す
  const closeByKey = () => {
    const t = props.info.target()
    if (t && root.contains(root.ownerDocument.activeElement))
      t.anchor.querySelector<HTMLElement>('button')?.focus({ preventScroll: true })
    props.info.close()
  }
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.isComposing) return
    const i = !typing(e.target) && !e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === 'i'
    if (e.key !== 'Escape' && !i) return
    e.preventDefault()
    closeByKey()
  }

  return (
    <Popover
      ref={(e) => (root = e)}
      open={shown()}
      onClose={props.info.close}
      anchor={props.info.target()?.anchor}
      side="right"
      align="start"
      gap={8}
      mode="manual"
      role="dialog"
      tabindex={-1}
      aria-label={`「${lib().byId.get(id() ?? '')?.name ?? ''}」の情報`}
      class={styles.root}
      onPointerEnter={() => props.info.stay()}
      onPointerLeave={(e) => props.info.leave(e.currentTarget)}
      onPointerDown={() => props.info.hold()}
      onFocusIn={() => props.info.hold()}
      onKeyDown={onKeyDown}
    >
      <Show when={id()} keyed>
        {(i) => (
          <Body
            id={i}
            onOpen={(it) => {
              props.info.close()
              props.onOpen(it)
            }}
          />
        )}
      </Show>
    </Popover>
  )
}

function Body(props: { id: string; onOpen: (it: Item) => void }) {
  const { lib } = useLibrary()
  const edits = useEdits()
  const backend = useBackend()
  const formats = useFormats()
  const overlay = useOverlay()
  const [picking, setPicking] = createSignal(false)
  const [size, setSize] = createSignal<string>()
  let add!: HTMLSpanElement
  const pinned = () => lib().pins.includes(props.id)

  createEffect(
    () => props.id,
    (id) => {
      let live = true
      void backend.itemDetails?.(id).then(
        (d) => live && !d.url && setSize(bytes(d.size)),
        () => undefined,
      )
      return () => {
        live = false
      }
    },
  )

  const facts = (it: Item) => {
    const kind = it.note ? NOTE_LABEL : [it.ext.toUpperCase(), formats().get(it.ext)?.name].filter(Boolean).join(' ')
    const when = it.mtime ? touchedLabel(lib().today, new Date(it.mtime)) : relDay(lib(), it.moved)
    return [kind, size(), when].filter(Boolean).join('・')
  }

  return (
    <Show when={lib().byId.get(props.id)}>
      {(it) => (
        <>
          <div class={styles.head}>
            <NameField value={it().name} onChange={(name) => edits.renameItem(props.id, name)} />
            <IconButton
              icon="pin"
              size="sm"
              label={pinned() ? 'ピン留めを解除' : 'ピン留め'}
              pressed={pinned()}
              onClick={() => edits.togglePin(props.id)}
            />
          </div>
          <div class={styles.fields}>
            <span class={styles.key}>所属</span>
            <button
              type="button"
              class={styles.place}
              aria-haspopup="menu"
              aria-label={`所属：${lib().placeName(placeOf(it())) ?? '所属なし'}`}
              onClick={(e) =>
                overlay.menu({
                  label: '所属を変更',
                  anchor: e.currentTarget,
                  items: placeMenu(lib(), placeOf(it()), (to) => edits.moveItem(props.id, to)),
                })
              }
            >
              <span class={styles.placeName}>{lib().placeName(placeOf(it())) ?? '所属なし'}</span>
              <Icon name="chevronDown" size={12} class={styles.chevron} />
            </button>
            <span class={styles.key}>タグ</span>
            <div class={styles.tags}>
              <For each={it().tags}>
                {(t) => (
                  <Chip kind="tag" onRemove={() => edits.tagItem(props.id, t, false)} removeLabel={`「# ${t}」を削除`}>
                    # {t}
                  </Chip>
                )}
              </For>
              <span ref={add} class={styles.add}>
                <Chip kind="candidate" onClick={() => setPicking(!picking())}>
                  追加
                </Chip>
              </span>
            </div>
            <span class={styles.key}>メモ</span>
            <MemoField value={it().memo} onChange={(memo) => edits.editItem(props.id, { memo }, { memo })} />
          </div>
          <div class={styles.foot}>
            <span class={styles.facts}>{facts(it())}</span>
            <button type="button" class={styles.open} onClick={() => props.onOpen(it())}>
              開く
            </button>
          </div>
          <TagPicker
            open={picking()}
            onClose={() => setPicking(false)}
            anchor={add}
            tags={edits.allTags()}
            recent={edits.recentTags()}
            state={(t) => (it().tags.includes(t) ? 'on' : 'off')}
            onToggle={(t, on) => edits.tagItem(props.id, t, on)}
          />
        </>
      )}
    </Show>
  )
}

/** Enter か離れたときに onChange を呼ぶ。空にしたときと Esc では元に戻す。 */
function NameField(props: { value: string; onChange: (name: string) => void }) {
  let el!: HTMLInputElement
  createEffect(
    () => props.value,
    (v) => {
      if (el.ownerDocument.activeElement !== el) el.value = v
    },
  )
  const commit = () => {
    const v = el.value.trim()
    if (v && v !== props.value) props.onChange(v)
    else el.value = props.value
  }
  return (
    <input
      ref={el}
      class={styles.name}
      type="text"
      aria-label="名前"
      spellcheck={false}
      onKeyDown={(e) => {
        if (e.isComposing) return
        if (e.key === 'Enter') {
          commit()
          el.blur()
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

/** 書いている間は、保存した値で書き換えない。手が止まったとき、離れたとき、閉じたときに onChange を呼ぶ。 */
function MemoField(props: { value: string; onChange: (memo: string) => void }) {
  let el!: HTMLTextAreaElement
  let timer = 0
  let saved = props.value
  const flush = () => {
    clearTimeout(timer)
    if (el.value === saved) return
    saved = el.value
    props.onChange(saved)
  }
  createEffect(
    () => props.value,
    (v) => {
      if (el.ownerDocument.activeElement === el) return
      el.value = saved = v
    },
  )
  onCleanup(onFlush(flush))
  onCleanup(flush)
  return (
    <textarea
      ref={el}
      class={styles.memo}
      aria-label="メモ"
      placeholder="メモを入力"
      rows={2}
      onInput={() => {
        clearTimeout(timer)
        timer = window.setTimeout(flush, 500)
      }}
      onBlur={flush}
    />
  )
}
