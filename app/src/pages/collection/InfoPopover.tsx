import { Show, createEffect } from 'solid-js'
import { useEdits, useLibrary } from '../../app/services'
import { type Item, relDay, touchedLabel } from '../../model/library'
import { bytes } from '../../model/units'
import { IconButton } from '../../ui/Button/IconButton'
import { Popover } from '../../ui/Popover/Popover'
import {
  FactsRow,
  FieldGrid,
  FieldKey,
  MemoField,
  NameField,
  PlaceField,
  TagField,
  TextButton,
  kindOf,
  useDetails,
} from '../item/fields'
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
  const details = useDetails(() => props.id)
  const pinned = () => lib().pins.includes(props.id)
  const facts = (it: Item) => {
    const d = details()
    const size = d && !d.url ? bytes(d.size) : undefined
    const when = it.mtime ? touchedLabel(lib().today, new Date(it.mtime)) : relDay(lib(), it.moved)
    return [kindOf(lib(), it), size, when].filter(Boolean).join('・')
  }
  return (
    <Show when={lib().byId.get(props.id)}>
      {(it) => (
        <>
          <div class={styles.head}>
            <NameField class={styles.name} value={it().name} onChange={(name) => edits.renameItem(props.id, name)} />
            <IconButton
              icon="pin"
              size="sm"
              label={pinned() ? 'ピン留めを解除' : 'ピン留め'}
              pressed={pinned()}
              fill
              onClick={() => edits.togglePin(props.id)}
            />
          </div>
          <FieldGrid>
            <FieldKey>所属</FieldKey>
            <PlaceField item={it()} />
            <FieldKey>タグ</FieldKey>
            <TagField item={it()} />
            <FieldKey>メモ</FieldKey>
            <MemoField item={it()} />
          </FieldGrid>
          <FactsRow facts={facts(it())}>
            <TextButton onClick={() => props.onOpen(it())}>開く</TextButton>
          </FactsRow>
        </>
      )}
    </Show>
  )
}
