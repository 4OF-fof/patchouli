import { For, Match, Show, Switch, createSignal, untrack } from 'solid-js'
import type { Item, Place } from '../../model/library'
import { fold } from '../../model/search'
import { pluginIcon } from '../../plugins/icons'
import { Chip, Icon, type IconName, Menu, type MenuAction, type MenuEntry, TagPicker } from '@patchouli/ui'
import { RenameDialog } from '../dialogs/RenameDialog'
import { PlacePicker } from '../places/PlacePicker'
import { placesOf } from '../places/places'
import styles from './ItemMenu.module.css'

/** プラグイン 1 つが追加する項目。 */
export interface ItemMenuGroup {
  plugin: string
  items: { id: string; label: string; icon?: string }[]
}

export interface ItemMenuProps {
  /** 選択中の項目。2 つ以上なら、操作をすべてにかける */
  items: Item[]
  x: number
  y: number
  anchor?: Element
  /** 開いている page の「その他」から出したとき。page のボタンや情報でできる操作と、開く操作は出さない */
  onScreen?: boolean
  /** 一覧のカードから出したとき。開く・名前を変更・削除にショートカットを添える */
  keys?: boolean
  /** メニューを出さずに、名前の変更から始める */
  rename?: boolean
  /** items のうち、ピン留めしている数 */
  pinned: number
  tags: string[]
  recentTags: string[]
  plugins?: ItemMenuGroup[]
  revealLabel?: string
  onOpen: () => void
  onOpenInTab: () => void
  onPeek: () => void
  onOpenDefault?: () => void
  /** 既定のアプリで開く操作を無効にして表示する */
  openDefaultDisabled?: boolean
  onReveal?: () => void
  onRename: (name: string) => void
  onMove: (place: Place) => void
  onTag: (tag: string, on: boolean) => void
  onPin: (on: boolean) => void
  onCopyPath?: () => void
  onCopyName: () => void
  onThumbPick?: () => void
  onThumbPaste?: () => void
  onThumbClear?: () => void
  onExport?: () => void
  onPlugin?: (plugin: string, entry: string) => void
  onDelete?: () => void
  onClose: () => void
}

const pick = (xs: (MenuAction | false | undefined)[]) => xs.filter((x): x is MenuAction => !!x)

type Next = 'place' | 'tags' | 'rename'

export const itemIcon = (it: Item): IconName =>
  it.note
    ? 'note'
    : it.media === 'image'
      ? 'image'
      : it.media === 'video'
        ? 'video'
        : it.media === 'audio'
          ? 'audio'
          : 'file'

const section = (xs: MenuEntry[]): MenuEntry[] => (xs.length ? ['separator', ...xs] : [])

/** 項目の右クリックメニュー。フォルダの変更・タグの追加・名前の変更は、メニューを閉じてから続きを出す。 */
export function ItemMenu(props: ItemMenuProps) {
  const [step, setStep] = createSignal<'menu' | Next>(untrack(() => (props.rename ? 'rename' : 'menu')))
  const key = (k: string) => (props.keys ? k : undefined)
  // メニューは項目を選ぶと先に閉じるので、続きを出すかは閉じたあとに決める
  let next: Next | undefined
  const n = () => props.items.length
  const one = () => (n() === 1 ? props.items[0] : undefined)
  const allPinned = () => props.pinned === n()

  const entries = (): MenuEntry[] => {
    const it = one()
    const page = !props.onScreen
    const opens = it
      ? pick([
          page && { label: '開く', icon: it.note ? 'note' : 'file', keys: key('Enter'), onSelect: props.onOpen },
          page && { label: '新しいタブで開く', icon: 'newTab', onSelect: props.onOpenInTab },
          page && { label: '重ねて表示', icon: 'peek', onSelect: props.onPeek },
          props.onOpenDefault && {
            label: '既定のアプリで開く',
            icon: 'external',
            disabled: props.openDefaultDisabled,
            onSelect: props.onOpenDefault,
          },
          props.onReveal && { label: props.revealLabel ?? 'フォルダを開く', icon: 'folder', onSelect: props.onReveal },
        ])
      : []
    const thumb: MenuEntry | undefined =
      it && props.onThumbPick
        ? {
            label: 'サムネイルを変更',
            icon: 'image',
            disabled: it.note,
            items: pick([
              { label: 'ファイルから選択', icon: 'file', onSelect: props.onThumbPick },
              props.onThumbPaste && { label: 'クリップボードから貼り付け', icon: 'copy', onSelect: props.onThumbPaste },
              it.customThumb &&
                props.onThumbClear && { label: '標準に戻す', icon: 'undo', onSelect: props.onThumbClear },
            ]),
          }
        : undefined
    const edits: MenuEntry[] = [
      ...pick([
        page &&
          it && {
            label: '名前を変更',
            icon: 'rename',
            keys: key('F2'),
            onSelect: () => {
              next = 'rename'
            },
          },
      ]),
      ...(page
        ? [
            {
              label: 'フォルダを変更',
              icon: 'move' as const,
              onSelect: () => {
                next = 'place'
              },
            },
            {
              label: 'タグを編集',
              icon: 'tag' as const,
              onSelect: () => {
                next = 'tags'
              },
            },
          ]
        : []),
      ...(thumb ? [thumb] : []),
    ]
    const copies = pick([
      page && {
        label: allPinned() ? 'ピン留めを解除' : 'ピン留め',
        icon: 'pin',
        onSelect: () => props.onPin(!allPinned()),
      },
      props.onCopyPath && { label: 'パスをコピー', icon: 'copy', onSelect: props.onCopyPath },
      { label: '名前をコピー', icon: 'copy', onSelect: props.onCopyName },
      props.onExport && {
        label: it ? 'エクスポート' : `${n()} 件をエクスポート`,
        icon: 'export',
        onSelect: props.onExport,
      },
    ])
    const plugins = (props.plugins ?? []).flatMap((g) =>
      section(
        g.items.map((e): MenuEntry => ({
          label: e.label,
          icon: pluginIcon(g.plugin, e.icon),
          onSelect: () => props.onPlugin?.(g.plugin, e.id),
        })),
      ),
    )
    const del = props.onDelete
    return [
      ...opens,
      ...section(edits),
      ...section(copies),
      ...plugins,
      ...(del
        ? section([
            { label: it ? '削除' : `${n()} 件を削除`, icon: 'trash', keys: key('Delete'), danger: true, onSelect: del },
          ])
        : []),
    ].filter((x, i) => !(i === 0 && x === 'separator'))
  }

  const countOf = (t: string) => props.items.filter((i) => i.tags.includes(t)).length
  const at = () => (props.anchor ? undefined : { x: props.x, y: props.y })
  // 一覧から 1 つだけ出したときは、何の操作かを名前・種類・タグで示す
  const head = () => {
    const it = one()
    return (
      it &&
      !props.onScreen && (
        <div class={styles.head}>
          <span class={styles.icon}>
            <Icon name={itemIcon(it)} size={20} />
          </span>
          <span class={styles.summary}>
            <span class={styles.name}>{it.name}</span>
            <Show when={it.tags.length}>
              <span class={styles.tags}>
                <For each={it.tags}>{(t) => <Chip kind="tag">{`# ${t}`}</Chip>}</For>
              </span>
            </Show>
          </span>
        </div>
      )
    )
  }

  return (
    <Switch>
      <Match when={step() === 'menu'}>
        <Menu
          open
          label={one() ? `「${one()?.name}」の操作` : `${n()} 件の項目の操作`}
          head={head()}
          items={entries()}
          anchor={props.anchor}
          at={at()}
          side={props.anchor ? 'bottom' : undefined}
          align={props.anchor ? 'end' : undefined}
          onClose={() =>
            queueMicrotask(() => {
              if (next) setStep(next)
              else props.onClose()
            })
          }
        />
      </Match>
      <Match when={step() === 'place'}>
        <PlacePicker
          open
          anchor={props.anchor}
          at={at()}
          current={placesOf(props.items)}
          onPick={(o) => props.onMove(o.place)}
          onClose={props.onClose}
        />
      </Match>
      <Match when={step() === 'tags'}>
        <TagPicker
          open
          anchor={props.anchor}
          at={at()}
          tags={props.tags}
          recent={props.recentTags}
          state={(t) => {
            const c = countOf(t)
            return c === 0 ? 'off' : c === n() ? 'on' : 'mixed'
          }}
          onToggle={props.onTag}
          onClose={props.onClose}
          fold={fold}
        />
      </Match>
      <Match when={step() === 'rename'}>
        <RenameDialog name={one()?.name ?? ''} onRename={props.onRename} onClose={props.onClose} />
      </Match>
    </Switch>
  )
}
