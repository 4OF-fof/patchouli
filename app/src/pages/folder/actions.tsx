import { createMemo, createSignal } from 'solid-js'
import { useEdits, useLibrary, usePins } from '../../app/services'
import { type Folder, extensionOf, folderKind } from '../../model/folder'
import type { Place } from '../../model/library'
import { folderKinds } from '../../plugins/formats'
import { RenameDialog } from '../../shell/dialogs/RenameDialog'
import { useActions } from '../../shell/actions'
import { useOverlay } from '../../shell/overlay'
import { usePage } from '../../shell/page'
import type { OpenIn } from '../../shell/tabs/newTab'
import type { MenuAction, MenuEntry } from '@patchouli/ui'
import { Presence } from '@patchouli/motion'
import { folderMenuItems } from './menu'
import { useRemoveFolder } from './remove'

/** 作るもの。type が null なら印のないフォルダ。assets なら拡張フォルダ、そうでなければフォルダの素材 */
interface Creating {
  type: string | null
  label: string
  assets?: boolean
  place: Place
}

/**
 * フォルダの右クリックメニューと作成のメニュー。名前を入れるダイアログは dialogs を画面に置いて出す。
 * notes を渡すと、作成のメニューにノートを出し、Ctrl N でもそこにノートを作る。作ったノートが並ぶ画面で渡す
 */
export function useFolderActions(opts: { notes?: () => Place } = {}) {
  const page = usePage()
  const { lib, screens } = useLibrary()
  const pins = usePins()
  const edits = useEdits()
  const overlay = useOverlay()
  const removeFolder = useRemoveFolder()
  const [renaming, setRenaming] = createSignal<Folder>()
  const [creating, setCreating] = createSignal<Creating>()

  const kinds = createMemo(() => folderKinds(lib().formats))
  /** 種類の呼び名。プラグインがない種類は種類の値をそのまま使う */
  const labelOf = (f: Folder) => {
    const type = extensionOf(f)
    return type === undefined ? 'フォルダ' : (folderKind(lib().formats, type)?.name ?? type)
  }

  const menu = (e: MouseEvent, f: Folder) => {
    e.preventDefault()
    const tools = folderMenuItems(screens(), f.id, (v) => page.open(v))
    overlay.menu({
      label: `${labelOf(f)}「${f.name}」`,
      at: { x: e.clientX, y: e.clientY },
      items: [
        { label: '開く', icon: 'newTab', onSelect: () => page.open({ s: 'folder', id: f.id }, { newTab: true }) },
        { label: 'サイドバーにピン留め', icon: 'pin', onSelect: () => pins.add({ s: 'folder', id: f.id }) },
        { label: '名前を変更', icon: 'rename', disabled: !edits.renameFolder, onSelect: () => setRenaming(f) },
        ...(tools.length ? ['separator' as const, ...tools] : []),
        'separator',
        {
          label: '削除',
          icon: 'trash',
          danger: true,
          disabled: !edits.deleteFolder,
          onSelect: () => void removeFolder(f.id),
        },
      ],
    })
  }

  const notes = opts.notes
  const addNote = (place: Place, o?: OpenIn) => void edits.createNote(undefined, o, place, page.open)
  // 全体の「新しいノートを作成」と同じ id で登録し、この画面を操作している間は置き換える
  if (notes)
    useActions(() => [
      {
        id: 'newNote',
        label: '新しいノートを作成',
        icon: 'newNote',
        keys: 'Ctrl N',
        run: (o) => addNote(notes(), o),
      },
    ])
  /** 作ったフォルダの中へ移動する。フォルダの素材は作った側が詳細表示で開く */
  const make = async (c: Creating, name: string) => {
    if (c.type !== null && !c.assets) {
      await edits.createFolderItem?.(c.type, name, c.place)
      return
    }
    const id =
      c.type === null
        ? (await edits.createFolder?.(name, c.place))?.id
        : await edits.createExtensionFolder?.(c.type, name, c.place)
    if (id) page.open({ s: 'folder', id })
  }

  /**
   * place に作るものを選ぶメニュー。作ったものがその画面に並ぶものだけを出す。
   * kinds で拡張フォルダの種類を末尾に置く。more は印のないフォルダのあとに置く
   */
  const create = (anchor: HTMLElement, place: Place, o: { kinds?: boolean; more?: MenuEntry[] } = {}) =>
    overlay.menu({
      label: '作成',
      anchor,
      items: [
        ...(notes
          ? [
              {
                label: 'ノート',
                icon: 'newNote',
                keys: 'Ctrl N',
                onSelect: () => addNote(notes()),
              } satisfies MenuAction,
              'separator' as const,
            ]
          : []),
        {
          label: 'フォルダ',
          icon: 'folder',
          disabled: !edits.createFolder,
          onSelect: () => setCreating({ type: null, label: 'フォルダ', place }),
        },
        ...(o.more ?? []),
        ...(o.kinds && edits.createExtensionFolder && kinds().length
          ? [
              'separator' as const,
              ...kinds().map((k): MenuAction => ({
                label: k.name,
                icon: k.icon ?? 'folder',
                disabled: !(k.assets ? edits.createExtensionFolder : edits.createFolderItem),
                onSelect: () => setCreating({ type: k.ext, label: k.name, assets: k.assets, place }),
              })),
            ]
          : []),
      ],
    })

  const dialogs = () => (
    <>
      <Presence when={renaming()} keyed>
        {(f) => (
          <RenameDialog
            name={f.name}
            onRename={(to) => edits.renameFolder?.(f.id, to)}
            onClose={() => setRenaming(undefined)}
          />
        )}
      </Presence>
      <Presence when={creating()} keyed>
        {(c) => (
          <RenameDialog
            name={c.type === null ? '新しいフォルダ' : c.label}
            create={`${c.label}を作成`}
            onRename={(name) => void make(c, name)}
            onClose={() => setCreating(undefined)}
          />
        )}
      </Presence>
    </>
  )

  return { menu, create, dialogs, labelOf }
}
