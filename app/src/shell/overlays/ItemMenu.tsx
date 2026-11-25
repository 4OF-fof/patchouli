import { For, Match, Show, Switch, createSignal, untrack } from 'solid-js'
import type { Item, Library, Place } from '../../model/library'
import { Button } from '../../ui/Button/Button'
import { Chip } from '../../ui/Chip/Chip'
import { Dialog } from '../../ui/Dialog/Dialog'
import { Icon, type IconName } from '../../ui/Icon/Icon'
import { Input, TextArea } from '../../ui/Input/Input'
import { Menu, type MenuAction, type MenuEntry } from '../../ui/Menu/Menu'
import { TagPicker } from '../../ui/TagPicker/TagPicker'
import { commonPlace, placeMenu } from '../selection/places'
import styles from './ItemMenu.module.css'

/** プラグイン 1 つが追加する項目。 */
export interface ItemMenuGroup {
  plugin: string
  items: { id: string; label: string }[]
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
  lib: Library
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
  onMemo: (memo: string) => void
  onMove: (place: Place) => void
  onTag: (tag: string, on: boolean) => void
  onPin: (on: boolean) => void
  onCopyPath?: () => void
  onCopyName: () => void
  onThumbPick?: () => void
  onThumbPaste?: () => void
  onThumbClear?: () => void
  onPlugin?: (plugin: string, entry: string) => void
  onDelete?: () => void
  onClose: () => void
}

const pick = (xs: (MenuAction | false | undefined)[]) => xs.filter((x): x is MenuAction => !!x)

type Next = 'tags' | 'rename' | 'memo'

const iconOf = (it: Item): IconName =>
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

/** 項目の右クリックメニュー。タグの追加と名前の変更は、メニューを閉じてから続きを出す。 */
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
              label: '移動',
              icon: 'move' as const,
              items: placeMenu(props.lib, commonPlace(props.items), props.onMove),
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
      ...pick([
        page &&
          it && {
            label: 'メモを編集',
            icon: 'note',
            onSelect: () => {
              next = 'memo'
            },
          },
      ]),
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
    ])
    const plugins = (props.plugins ?? []).flatMap((g) =>
      section(
        g.items.map((e): MenuEntry => ({
          label: e.label,
          icon: 'plugin',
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
  const [name, setName] = createSignal(one()?.name ?? '')
  const renamable = () => !!name().trim() && name().trim() !== one()?.name
  const rename = () => {
    if (!renamable()) return
    props.onRename(name().trim())
    props.onClose()
  }
  const [memo, setMemo] = createSignal(one()?.memo ?? '')
  const saveMemo = () => {
    if (memo() !== one()?.memo) props.onMemo(memo())
    props.onClose()
  }
  const at = () => (props.anchor ? undefined : { x: props.x, y: props.y })
  // 一覧から 1 つだけ出したときは、何の操作かを名前・種類・タグで示す
  const head = () => {
    const it = one()
    return (
      it &&
      !props.onScreen && (
        <div class={styles.head}>
          <span class={styles.icon}>
            <Icon name={iconOf(it)} size={20} />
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
        />
      </Match>
      <Match when={step() === 'memo'}>
        <Dialog
          open
          title="メモを編集"
          onClose={props.onClose}
          actions={
            <>
              <Button onClick={() => props.onClose()}>キャンセル</Button>
              <Button variant="primary" onClick={saveMemo}>
                保存
              </Button>
            </>
          }
        >
          <TextArea label="メモ" value={memo()} autofocus onInput={setMemo} />
        </Dialog>
      </Match>
      <Match when={step() === 'rename'}>
        <Dialog
          open
          title="名前を変更"
          onClose={props.onClose}
          actions={
            <>
              <Button onClick={() => props.onClose()}>キャンセル</Button>
              <Button variant="primary" disabled={!renamable()} onClick={rename}>
                変更
              </Button>
            </>
          }
        >
          <Input
            aria-label="新しい名前"
            value={name()}
            autofocus
            onInput={setName}
            onKeyDown={(e) => e.key === 'Enter' && !e.isComposing && rename()}
          />
        </Dialog>
      </Match>
    </Switch>
  )
}
