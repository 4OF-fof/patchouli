import { For, Show, createEffect, createMemo, createSignal } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { NoneText } from '../../components/base/NoneText/NoneText'
import { Chip } from '../../components/controls/Chip/Chip'
import { Button } from '../../components/controls/Button/Button'
import { PinToggle } from '../../components/controls/PinToggle/PinToggle'
import { type Library, type TagCoverPart, hasTag, newCardId } from '../../model/library'
import { AddPart } from '../Detail/AddPart'
import { DetailPart } from '../Detail/DetailPart'
import { DetailScreen } from '../Detail/DetailScreen'
import { type PartKind, addable, moved } from '../Detail/parts'
import shared from '../screen.module.css'
import styles from './TagScreen.module.css'

type TagPartType = TagCoverPart['type']

export const TAG_PARTS: Record<TagPartType, PartKind> = {
  desc: { label: '説明', note: 'テキスト', multiple: false },
  kids: { label: 'サブタグ', note: '階層下のタグで絞り込み', multiple: false },
}
const TAG_PART_TYPES = ['desc', 'kids'] as const satisfies readonly TagPartType[]

const emptyTagPart = (type: TagPartType): TagCoverPart =>
  type === 'desc' ? { id: newCardId(), type, text: '' } : { id: type, type }

const isTagPartType = (t: string): t is TagPartType => TAG_PART_TYPES.some((x) => x === t)

export interface TagScreenProps {
  lib: Library
  tag: string
  pinned?: boolean
  sub?: string
  editing?: boolean
  addOpen?: boolean
  onOpenItem?: (id: string, list: string[]) => void
  onTogglePin?: (id: string) => void
  onToggleTagPin?: () => void
  onRename?: (to: string) => void
  onSaveCover?: (cover: TagCoverPart[]) => void
}

export function TagScreen(props: TagScreenProps) {
  const lib = () => props.lib
  const [pinned, setPinned] = createSignal(!!props.pinned)
  createEffect(
    () => props.pinned,
    (p) => {
      setPinned(!!p)
    },
    { defer: true },
  )
  const [editing, setEditing] = createSignal(!!props.editing)
  const [addOpen, setAddOpen] = createSignal(!!props.addOpen)
  const [sub, setSub] = createSignal(props.sub ?? '')
  const [draft, setDraft] = createSignal(props.tag)
  const toggleEdit = () => {
    if (editing()) {
      const to = draft().trim().replace(/^#\s*/, '')
      if (to && to !== props.tag) props.onRename?.(to)
    } else setDraft(props.tag)
    setEditing(!editing())
    setAddOpen(false)
  }
  const cover = () => lib().tagCovers.get(props.tag) ?? []
  const save = (next: TagCoverPart[]) => props.onSaveCover?.(next)
  const pick = (type: string) => {
    if (isTagPartType(type)) save([...cover(), emptyTagPart(type)])
    setAddOpen(false)
  }
  const all = createMemo(() => lib().items.filter((i) => hasTag(i, props.tag)))
  const shown = createMemo(() => (sub() ? all().filter((i) => hasTag(i, sub())) : all()))
  const kids = createMemo(() =>
    [...lib().tagGroups().keys()]
      .filter((t) => t.startsWith(props.tag + '/') && !t.slice(props.tag.length + 1).includes('/'))
      .map((t) => ({ tag: t, n: all().filter((i) => hasTag(i, t)).length }))
      .toSorted((a, b) => b.n - a.n || a.tag.localeCompare(b.tag, 'ja')),
  )

  const body = (c: TagCoverPart): JSX.Element => {
    if (c.type === 'desc')
      return editing() ? (
        <textarea
          aria-label="説明"
          value={c.text}
          onChange={(e) => save(cover().map((y) => (y.id === c.id ? { ...c, text: e.currentTarget.value } : y)))}
        />
      ) : (
        <span>{c.text || <NoneText>説明はまだありません</NoneText>}</span>
      )
    return (
      <Show when={kids().length} fallback={<NoneText>サブタグはありません</NoneText>}>
        <div class={styles.chips}>
          <Chip aria-pressed={!sub() ? 'true' : 'false'} onClick={() => setSub('')}>
            すべて {all().length}
          </Chip>
          <For each={kids()}>
            {(k) => (
              <Chip aria-pressed={sub() === k.tag ? 'true' : 'false'} onClick={() => setSub(k.tag)}>
                {k.tag.slice(props.tag.length + 1)} {k.n}
              </Chip>
            )}
          </For>
        </div>
      </Show>
    )
  }

  return (
    <DetailScreen
      label="タグ"
      title={
        <Show when={editing()} fallback={<h1># {props.tag}</h1>}>
          <h1 class={styles.title}>
            <span>#</span>
            <input
              class={shared.nameEdit}
              type="text"
              aria-label="タグ名"
              value={draft()}
              onInput={(e) => setDraft(e.currentTarget.value)}
              onKeyDown={(e) => e.key === 'Enter' && !e.isComposing && toggleEdit()}
            />
          </h1>
        </Show>
      }
      meta={
        editing()
          ? `タグ名を変更すると、付与されている ${all().length} 件とサブタグも更新されます`
          : `${all().length} 件`
      }
      actions={
        <>
          <PinToggle
            where="サイドバーに"
            pressed={pinned()}
            onClick={() => {
              setPinned(!pinned())
              props.onToggleTagPin?.()
            }}
          />
          <Button pressed={editing()} onClick={toggleEdit}>
            {editing() ? '編集を完了' : '概要を編集'}
          </Button>
        </>
      }
      sideLabel="概要"
      side={
        <>
          <For keyed={false} each={cover()}>
            {(c, i) => (
              <DetailPart
                label={TAG_PARTS[c().type].label}
                editing={editing()}
                onMove={(by) => save(moved(cover(), i, by))}
                onRemove={() => save(cover().filter((y) => y.id !== c().id))}
              >
                {body(c())}
              </DetailPart>
            )}
          </For>
          <Show when={editing()}>
            <AddPart
              parts={addable(TAG_PARTS, TAG_PART_TYPES, cover())}
              open={addOpen()}
              onToggle={() => setAddOpen(!addOpen())}
              onPick={pick}
            />
          </Show>
        </>
      }
      items={shown()}
      empty="このタグが付いた項目はありません。"
      pins={lib().pins}
      onTogglePin={props.onTogglePin}
      onOpenItem={props.onOpenItem}
    />
  )
}
