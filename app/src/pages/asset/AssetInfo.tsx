import { Match, Show, Switch } from 'solid-js'
import { useBackend, useEdits, useLibrary, useNav, usePlugins } from '../../app/services'
import { UrlField } from '../../components/controls/UrlField/UrlField'
import { isEntry } from '../../model/archive'
import { type Item, SHORTCUT_EXT } from '../../model/library'
import { bytes } from '../../model/units'
import { useOverlay } from '../../shell/overlay'
import { usePage } from '../../shell/page'
import { IconButton } from '../../ui/Button/IconButton'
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
import styles from './AssetInfo.module.css'

export interface AssetInfoProps {
  item: Item
  index: number
  count: number
  /** 一覧の端で止めるかどうかは設定で決まる */
  canStep: (d: -1 | 1) => boolean
  onStep: (d: -1 | 1) => void
  nameRef?: (el: HTMLInputElement) => void
  /** アーカイブの中のファイルを開くとき。省くとライブラリの項目として開く */
  onOpenDefault?: () => void
}

/** 素材の詳細の右の列。前後の移動と、名前・所属・タグ・メモ・リンク・ファイルの情報を並べる。 */
export function AssetInfo(props: AssetInfoProps) {
  const { lib } = useLibrary()
  const backend = useBackend()
  const edits = useEdits()
  const plugins = usePlugins()
  const entry = () => (isEntry(props.item) ? props.item : undefined)
  const details = useDetails(() => (entry() ? undefined : props.item.id))
  const id = () => props.item.id
  const facts = () => {
    const d = details()
    const e = entry()
    return (
      e
        ? [kindOf(lib(), e), bytes(e.size), e.path]
        : [kindOf(lib(), props.item), ...(d?.rows.map((r) => r.value) ?? []), d && !d.url ? bytes(d.size) : undefined]
    )
      .filter(Boolean)
      .join('・')
  }
  const hasUrl = () => props.item.url !== undefined || props.item.ext === SHORTCUT_EXT
  const openDefault = () =>
    entry() ? props.onOpenDefault : backend.openItemDefault && (() => void backend.openItemDefault?.(id()))

  return (
    <aside class={styles.root} aria-label="情報">
      <div class={styles.nav}>
        <IconButton
          icon="back"
          size="sm"
          label="前の項目"
          keys="←"
          disabled={!props.canStep(-1)}
          onClick={() => props.onStep(-1)}
        />
        <span class={styles.pos}>
          {props.index + 1} / {props.count}
        </span>
        <IconButton
          icon="forward"
          size="sm"
          label="次の項目"
          keys="→"
          disabled={!props.canStep(1)}
          onClick={() => props.onStep(1)}
        />
      </div>
      <Show
        when={!entry()}
        fallback={
          <p class={styles.name}>
            {props.item.name}
            {props.item.ext && `.${props.item.ext}`}
          </p>
        }
      >
        <NameField value={props.item.name} onChange={(name) => edits.renameItem(id(), name)} ref={props.nameRef} />
        <FieldGrid>
          <FieldKey>所属</FieldKey>
          <PlaceField item={props.item} />
          <FieldKey>タグ</FieldKey>
          <TagField item={props.item} />
          <FieldKey>メモ</FieldKey>
          <MemoField item={props.item} />
          <Show when={hasUrl()}>
            <FieldKey>URL</FieldKey>
            <UrlField
              aria-label="URL"
              value={props.item.url}
              required={props.item.ext === SHORTCUT_EXT}
              onChange={(url) => edits.editItem(id(), { url: url || undefined }, { url })}
              onOpen={plugins.viewHost?.openLink}
            />
          </Show>
          <FieldKey>リンク</FieldKey>
          <LinksField item={props.item} />
        </FieldGrid>
      </Show>
      <div class={styles.space} />
      <FactsRow facts={facts()}>
        <Show when={openDefault()}>
          {(open) => <TextButton onClick={() => open()()}>既定のアプリで開く</TextButton>}
        </Show>
      </FactsRow>
    </aside>
  )
}

/** この素材にリンクしているノート。1 件ならそのノートを開き、複数ならメニューから選ぶ */
function LinksField(props: { item: Item }) {
  const { lib } = useLibrary()
  const nav = useNav()
  const page = usePage()
  const overlay = useOverlay()
  const notes = () => lib().backOf(props.item)
  const open = (n: Item) => {
    const v = nav.itemView(n.id)
    if (v) page.open(v)
  }
  return (
    <Switch fallback={<span class={styles.none}>リンクはまだありません</span>}>
      <Match when={notes().length === 1 && notes()[0]}>
        {(n) => <TextButton onClick={() => open(n())}>{n().name}</TextButton>}
      </Match>
      <Match when={notes().length > 1 && notes()}>
        {(ns) => (
          <TextButton
            onClick={(e) =>
              overlay.menu({
                label: 'リンクしているノート',
                anchor: e.currentTarget,
                items: ns().map((n) => ({ label: n.name, icon: 'note' as const, onSelect: () => open(n) })),
              })
            }
          >
            {ns()[0]?.name} ほか {ns().length - 1} 件
          </TextButton>
        )}
      </Match>
    </Switch>
  )
}
