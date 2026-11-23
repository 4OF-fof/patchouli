import { For, Match, Show, Switch, createMemo, createSignal } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { type CoverPart, type Item, type Library, dueLabel, newCardId } from '../../model/library'
import type { CardHost } from '../../plugins/types'
import {
  addableCards,
  infoOf,
  movedShown,
  newPluginCard,
  shownCards,
  withValue,
} from '../../screens/Detail/pluginCards'
import { useOverlay } from '../../shell/overlay'
import { IconButton } from '../../ui/Button/IconButton'
import { Icon } from '../../ui/Icon/Icon'
import { Input } from '../../ui/Input/Input'
import { dayLabel } from './due'
import { PluginCard } from './PluginCard'
import styles from './Cover.module.css'

type Todo = Extract<CoverPart, { type: 'todo' }>
type Links = Extract<CoverPart, { type: 'links' }>

export interface CoverProps {
  lib: Library
  /** プロジェクトの名前 */
  name: string
  cover: CoverPart[]
  items: Item[]
  editing: boolean
  cards?: CardHost
  onSave: (cover: CoverPart[]) => void
}

const hostOf = (url: string) => {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

/** 見出しの下に 2 列で並べる概要のカード。説明は見出しに出すため、ここには並べない。 */
export function Cover(props: CoverProps) {
  const overlay = useOverlay()
  const shown = createMemo(() => shownCards(props.cards, props.cover).filter((c) => c.type !== 'desc'))
  const isShown = (c: CoverPart) => shown().some((x) => x === c)
  const change = (x: CoverPart) => props.onSave(props.cover.map((y) => (y.id === x.id ? x : y)))
  const addable = () => [
    ...(['todo', 'links'] as const)
      .filter((t) => !props.cover.some((c) => c.type === t))
      .map((t) => ({ type: t as string, label: t === 'todo' ? 'タスク' : 'リンク' })),
    ...addableCards(props.cards, props.cover),
  ]
  const add = (type: string) => {
    const part: CoverPart | undefined =
      type === 'todo' || type === 'links' ? { id: newCardId(), type, items: [] } : newPluginCard(props.cards, type)
    if (part) props.onSave([...props.cover, part])
  }
  const openAdd = (e: MouseEvent & { currentTarget: HTMLElement }) =>
    overlay.menu({
      label: 'セクションを追加',
      anchor: e.currentTarget,
      items: addable().map((p) => ({ label: p.label, onSelect: () => add(p.type) })),
    })

  return (
    <Show when={shown().length || (props.editing && addable().length)}>
      <div class={styles.root} data-editing={props.editing || undefined}>
        <For each={shown()}>
          {(c, i) => {
            const move = (by: number) => props.onSave(movedShown(props.cover, isShown, i(), by))
            const remove = () => props.onSave(props.cover.filter((y) => y.id !== c.id))
            const plugin = () => (c.type === 'plugin' ? infoOf(props.cards, c) : undefined)
            const title = () => (c.type === 'todo' ? 'タスク' : c.type === 'links' ? 'リンク' : (plugin()?.label ?? ''))
            return (
              <section class={styles.card} aria-label={title()}>
                <div class={styles.head}>
                  <h2 class={styles.title}>{title()}</h2>
                  <Show when={c.type === 'todo' && c}>{(t) => <TodoCount part={t()} />}</Show>
                  <Show when={plugin()}>
                    <span class={styles.badge}>プラグイン</span>
                  </Show>
                  <Show when={props.editing}>
                    <span class={styles.edit}>
                      <IconButton
                        icon="chevronUp"
                        size="sm"
                        label="上に移動"
                        disabled={i() === 0}
                        onClick={() => move(-1)}
                      />
                      <IconButton
                        icon="chevronDown"
                        size="sm"
                        label="下に移動"
                        disabled={i() === shown().length - 1}
                        onClick={() => move(1)}
                      />
                      <IconButton icon="close" size="sm" label={`「${title()}」を削除`} onClick={remove} />
                    </span>
                  </Show>
                </div>
                <Switch>
                  <Match when={c.type === 'todo' && c}>
                    {(t) => <TodoBody lib={props.lib} part={t()} editing={props.editing} onChange={change} />}
                  </Match>
                  <Match when={c.type === 'links' && c}>
                    {(l) => <LinksBody part={l()} editing={props.editing} onChange={change} />}
                  </Match>
                  <Match when={c.type === 'plugin' && props.cards && plugin() && c}>
                    {(p) => (
                      <PluginCard
                        lib={props.lib}
                        host={props.cards!}
                        info={plugin()!}
                        part={p()}
                        name={props.name}
                        items={props.items}
                        editing={props.editing}
                        onValue={(v) => props.onSave(withValue(props.cover, p().id, v))}
                      />
                    )}
                  </Match>
                </Switch>
              </section>
            )
          }}
        </For>
        <Show when={props.editing && addable().length}>
          <button type="button" class={styles.add} aria-haspopup="menu" onClick={openAdd}>
            <Icon name="plus" size={13} />
            セクションを追加
          </button>
        </Show>
      </div>
    </Show>
  )
}

function TodoCount(props: { part: Todo }) {
  const done = () => props.part.items.filter((x) => x.done).length
  return (
    <Show when={props.part.items.length}>
      <span class={styles.count}>
        {done()} / {props.part.items.length} 件完了
      </span>
    </Show>
  )
}

export function Check(props: { checked: boolean; label: string; onChange: (on: boolean) => void }) {
  return (
    <span class={styles.check}>
      <input
        type="checkbox"
        class={styles.checkInput}
        aria-label={props.label}
        checked={props.checked}
        onChange={(e) => props.onChange(e.currentTarget.checked)}
      />
      <span class={styles.box} aria-hidden="true">
        <Icon name="check" size={10} />
      </span>
    </span>
  )
}

function TodoBody(props: { lib: Library; part: Todo; editing: boolean; onChange: (p: Todo) => void }) {
  const [showDone, setShowDone] = createSignal(false)
  const [draft, setDraft] = createSignal('')
  const items = () => props.part.items.map((x, i) => ({ ...x, i }))
  const set = (i: number, x: Partial<Todo['items'][number]>) =>
    props.onChange({ ...props.part, items: props.part.items.map((y, k) => (k === i ? { ...y, ...x } : y)) })
  const remove = (i: number) => props.onChange({ ...props.part, items: props.part.items.filter((_, k) => k !== i) })
  const add = () => {
    const t = draft().trim()
    if (!t) return
    props.onChange({ ...props.part, items: [...props.part.items, { t, done: false }] })
    setDraft('')
  }
  const done = () => items().filter((x) => x.done)
  const shown = () => (props.editing || showDone() ? items() : items().filter((x) => !x.done))
  const ratio = () => (props.part.items.length ? done().length / props.part.items.length : 0)
  const due = (date: string | undefined): JSX.Element => {
    if (!date) return undefined
    const d = dueLabel(props.lib, date)
    return (
      <span class={styles.due} data-late={d.late || undefined} data-tip={d.left}>
        {dayLabel(date)}
      </span>
    )
  }
  return (
    <>
      <Show when={props.part.items.length}>
        <div class={styles.bar} aria-hidden="true">
          <div class={styles.fill} style={{ width: `${ratio() * 100}%` }} />
        </div>
      </Show>
      <Show
        when={props.part.items.length || props.editing}
        fallback={<span class={styles.none}>タスクはまだありません</span>}
      >
        <ul class={styles.list}>
          <For keyed={false} each={shown()}>
            {(x) => (
              <li class={styles.task} data-done={x().done || undefined}>
                <Check checked={x().done} label={x().t} onChange={(on) => set(x().i, { done: on })} />
                <Show when={props.editing} fallback={<span class={styles.text}>{x().t}</span>}>
                  {/* 1 文字ごとに保存しないよう、欄を離れたときに確定する */}
                  <Input
                    class={styles.grow}
                    aria-label="タスク"
                    value={x().t}
                    onInput={() => undefined}
                    onChange={(e) => {
                      const t = e.currentTarget.value.trim()
                      if (t) set(x().i, { t })
                      else e.currentTarget.value = x().t
                    }}
                  />
                  <Input
                    class={styles.date}
                    type="date"
                    aria-label={`「${x().t}」の期日`}
                    value={x().due ?? ''}
                    onInput={(v) => set(x().i, { due: v || undefined })}
                  />
                  <IconButton icon="close" size="sm" label={`「${x().t}」を削除`} onClick={() => remove(x().i)} />
                </Show>
                <Show when={!props.editing}>{due(x().due)}</Show>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={props.editing}>
        <Input
          icon="plus"
          aria-label="タスクを追加"
          placeholder="タスクを追加（Enter）"
          value={draft()}
          onInput={setDraft}
          onKeyDown={(e) => e.key === 'Enter' && !e.isComposing && add()}
        />
      </Show>
      <Show when={!props.editing && done().length}>
        <button type="button" class={styles.more} onClick={() => setShowDone(!showDone())}>
          {showDone() ? '完了したタスクを隠す' : `完了した ${done().length} 件を表示`}
        </button>
      </Show>
    </>
  )
}

function LinksBody(props: { part: Links; editing: boolean; onChange: (p: Links) => void }) {
  const [title, setTitle] = createSignal('')
  const [url, setUrl] = createSignal('')
  const add = () => {
    const u = url().trim()
    if (!u) return
    props.onChange({ ...props.part, items: [...props.part.items, { t: title().trim() || u, u }] })
    setTitle('')
    setUrl('')
  }
  const enter = (e: KeyboardEvent) => e.key === 'Enter' && !e.isComposing && add()
  return (
    <>
      <Show when={props.part.items.length} fallback={<span class={styles.none}>リンクはまだありません</span>}>
        <ul class={styles.list}>
          <For each={props.part.items}>
            {(x, i) => (
              <li class={styles.linkRow}>
                <a class={styles.link} href={x.u} target="_blank" rel="noopener">
                  <Icon name="globe" size={14} class={styles.linkIcon} />
                  <span class={styles.text}>{x.t}</span>
                  <span class={styles.host}>{hostOf(x.u)}</span>
                </a>
                <Show when={props.editing}>
                  <IconButton
                    icon="close"
                    size="sm"
                    label={`「${x.t}」を削除`}
                    onClick={() =>
                      props.onChange({ ...props.part, items: props.part.items.filter((_, k) => k !== i()) })
                    }
                  />
                </Show>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={props.editing}>
        <div class={styles.addLink}>
          <Input
            class={styles.linkTitle}
            aria-label="リンクのタイトル"
            placeholder="タイトル"
            value={title()}
            onInput={setTitle}
            onKeyDown={enter}
          />
          <Input
            class={styles.grow}
            type="url"
            aria-label="リンクの URL"
            placeholder="https://"
            value={url()}
            onInput={setUrl}
            onKeyDown={enter}
          />
          <IconButton icon="plus" size="sm" label="リンクを追加" disabled={!url().trim()} onClick={add} />
        </div>
      </Show>
    </>
  )
}
