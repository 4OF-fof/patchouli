import { createMemo, createSignal } from 'solid-js'
import { useBackend, useEdits, useLibrary, usePins } from '../../app/services'
import { type Folder, extensionOf, folderScreen } from '../../model/folder'
import type { Place } from '../../model/library'
import { RenameDialog } from '../../shell/dialogs/RenameDialog'
import { useOverlay } from '../../shell/overlay'
import { usePage } from '../../shell/page'
import type { IconRef, MenuAction, MenuEntry } from '@patchouli/ui'
import { Presence } from '@patchouli/motion'
import { folderMenuItems } from './menu'
import { useRemoveFolder } from './remove'

/** 作れる拡張フォルダの種類。 */
export interface FolderKind {
  type: string
  label: string
  icon: IconRef
}

/** 作るフォルダ。type が null なら印のないフォルダ。 */
interface Creating {
  type: string | null
  label: string
  place: Place
}

/** フォルダの右クリックメニューと作成のメニュー。名前を入れるダイアログは dialogs を画面に置いて出す。 */
export function useFolderActions() {
  const page = usePage()
  const backend = useBackend()
  const { screens } = useLibrary()
  const pins = usePins()
  const edits = useEdits()
  const overlay = useOverlay()
  const removeFolder = useRemoveFolder()
  const [renaming, setRenaming] = createSignal<Folder>()
  const [creating, setCreating] = createSignal<Creating>()

  // 有効なプラグインが画面を持つ種類。1 つの種類に画面が 2 つあっても 1 つだけ出す
  const kinds = createMemo(() => {
    const seen = new Set<string>()
    return screens().flatMap((s): FolderKind[] => {
      const type = s.folder && `${s.plugin}/${s.folder}`
      if (!type || seen.has(type)) return []
      seen.add(type)
      return [{ type, label: s.label, icon: s.icon }]
    })
  })
  /** 種類の呼び名。プラグインがない種類は種類の値をそのまま使う */
  const labelOf = (f: Folder) => {
    const type = extensionOf(f)
    return type === undefined ? 'フォルダ' : (folderScreen(screens(), type)?.label ?? type)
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
        { label: '名前を変更', icon: 'rename', disabled: !backend.renameFolder, onSelect: () => setRenaming(f) },
        ...(tools.length ? ['separator' as const, ...tools] : []),
        'separator',
        {
          label: '削除',
          icon: 'trash',
          danger: true,
          disabled: !backend.deleteFolder,
          onSelect: () => void removeFolder(f.id),
        },
      ],
    })
  }

  /** place に作るものを選ぶメニュー。more は印のないフォルダと拡張フォルダの種類のあいだに置く */
  const create = (anchor: HTMLElement, place: Place, more: MenuEntry[] = []) =>
    overlay.menu({
      label: '作成',
      anchor,
      items: [
        {
          label: 'フォルダ',
          icon: 'folder',
          disabled: !backend.createFolder,
          onSelect: () => setCreating({ type: null, label: 'フォルダ', place }),
        },
        ...more,
        ...(backend.folders && kinds().length
          ? [
              'separator' as const,
              ...kinds().map((k): MenuAction => ({
                label: k.label,
                icon: k.icon,
                onSelect: () => setCreating({ type: k.type, label: k.label, place }),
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
            onRename={(to) => edits.renameFolder(f.id, to)}
            onClose={() => setRenaming(undefined)}
          />
        )}
      </Presence>
      <Presence when={creating()} keyed>
        {(c) => (
          <RenameDialog
            name={c.type === null ? '新しいフォルダ' : c.label}
            create={`${c.label}を作成`}
            onRename={(name) =>
              void (c.type === null
                ? edits.createFolder(name, c.place)
                : edits.createExtensionFolder(c.type, name, c.place))
            }
            onClose={() => setCreating(undefined)}
          />
        )}
      </Presence>
    </>
  )

  return { menu, create, dialogs, labelOf }
}
