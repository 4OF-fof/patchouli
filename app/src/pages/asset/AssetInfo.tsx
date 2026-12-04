import { For, Show } from 'solid-js'
import type { InspectApi } from '../../../plugins/sdk'
import { useBackend, useEdits, useLibrary, useNav, usePlugins } from '../../app/services'
import type { InspectSection } from '../../backend'
import { PluginView } from '../../media/PluginView/PluginView'
import { isEntry } from '../../model/archive'
import { type Item, SHORTCUT_EXT } from '../../model/library'
import { bytes } from '../../model/units'
import { NO_OWN } from '../../plugins/ops'
import { uiItemOf } from '../../plugins/ui'
import { usePage } from '../../shell/page'
import { IconButton } from '@patchouli/ui'
import {
  type FileRow,
  FileRows,
  InfoActions,
  InfoName,
  InfoPane,
  InfoRow,
  InfoSection,
  InfoTitle,
  MemoField,
  PlaceField,
  TagField,
  TextButton,
  UrlField,
  itemFileRows,
  kindOf,
  useDetails,
  useLoaded,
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
  /** 右の列のタブの中に置く */
  fill?: boolean
}

/** 素材の詳細の右の列。見出しの行で名前の変更と前後の移動、節にフォルダ・タグ・メモ・URL・ファイル・プラグインの解析・リンクを並べる。 */
export function AssetInfo(props: AssetInfoProps) {
  const { lib } = useLibrary()
  const backend = useBackend()
  const edits = useEdits()
  const plugins = usePlugins()
  const page = usePage()
  const entry = () => (isEntry(props.item) ? props.item : undefined)
  const details = useDetails(() => (entry() ? undefined : props.item.id))
  const id = () => props.item.id
  const host = plugins.viewHost
  const openLink = host && ((url: string) => host.openLink(url, (v) => page.open(v)))
  const file = (): FileRow[] => {
    const e = entry()
    if (e)
      return [
        { label: '種類', value: kindOf(lib(), e) },
        { label: 'サイズ', value: bytes(e.size) },
        { label: 'パス', value: e.path },
      ]
    return itemFileRows(lib(), props.item, details(), openLink)
  }
  const openDefault = () =>
    entry() ? props.onOpenDefault : backend.openItemDefault && (() => void backend.openItemDefault?.(id()))

  return (
    <InfoPane
      fill={props.fill}
      head={
        <>
          <Show
            when={!entry()}
            fallback={
              <InfoTitle>
                {props.item.name}
                {props.item.ext && `.${props.item.ext}`}
              </InfoTitle>
            }
          >
            <InfoName
              value={props.item.name}
              target={id()}
              onChange={(name) => edits.renameItem(id(), name)}
              ref={props.nameRef}
            />
          </Show>
          <span class={styles.pos}>
            {props.index + 1} / {props.count}
          </span>
          <IconButton
            icon="back"
            size="sm"
            label="前の項目"
            keys="←"
            disabled={!props.canStep(-1)}
            onClick={() => props.onStep(-1)}
          />
          <IconButton
            icon="forward"
            size="sm"
            label="次の項目"
            keys="→"
            disabled={!props.canStep(1)}
            onClick={() => props.onStep(1)}
          />
        </>
      }
    >
      <Show when={!entry()}>
        <InfoSection title="基本">
          <InfoRow label="フォルダ">
            <PlaceField item={props.item} />
          </InfoRow>
          <InfoRow label="タグ">
            <TagField item={props.item} />
          </InfoRow>
          <InfoRow label="メモ" stack>
            <MemoField item={props.item} />
          </InfoRow>
          <InfoRow label="URL">
            <UrlField
              value={props.item.url}
              target={id()}
              required={props.item.ext === SHORTCUT_EXT}
              onChange={(url) => edits.editItem(id(), { url: url || undefined }, { url })}
              onOpen={openLink}
            />
          </InfoRow>
        </InfoSection>
      </Show>
      <InfoSection title="ファイル">
        <FileRows rows={file()} />
        <Show when={openDefault()}>
          {(open) => (
            <InfoActions>
              <TextButton disabled={backend.sealed} onClick={() => open()()}>
                既定のアプリで開く
              </TextButton>
            </InfoActions>
          )}
        </Show>
      </InfoSection>
      <Show when={!entry()}>
        <InspectSections item={props.item} />
        <LinksSection item={props.item} />
      </Show>
    </InfoPane>
  )
}

/** 折り返して下に広げる値の長さ */
const LONG = 40

/** プラグインの inspect が足す節。スクリプトの inspect.mount があればそれで描き、なければ rows を並べる */
function InspectSections(props: { item: Item }) {
  const backend = useBackend()
  const sections = useLoaded(
    () => props.item.id,
    (id) =>
      backend.itemInspections?.(id).then(
        (s) => s.filter((x) => x.ui || x.rows.length),
        (e: unknown): InspectSection[] => {
          console.warn('inspect の節を読めない', e)
          return []
        },
      ),
  )
  return <For each={sections() ?? []}>{(s) => <InspectPart item={props.item} section={s} />}</For>
}

function InspectPart(props: { item: Item; section: InspectSection }) {
  const backend = useBackend()
  const plugins = usePlugins()
  const s = props.section
  const url = () => s.ui && backend.uiUrl?.(s.ui)
  const api = (): InspectApi => ({
    ...(backend.ownApi?.(s.plugin) ?? NO_OWN),
    ...plugins.pageOf(s.plugin),
    target: uiItemOf(props.item),
    rows: s.rows,
    data: s.data,
  })
  return (
    <InfoSection title={s.label}>
      <Show
        when={url()}
        fallback={
          <FileRows rows={s.rows.map((r) => ({ ...r, wrap: r.value.length > LONG || r.value.includes('\n') }))} />
        }
      >
        {(u) => <PluginView url={u()} api={api()} inspect />}
      </Show>
    </InfoSection>
  )
}

/** この素材にリンクしているノートを 1 行ずつ並べる */
function LinksSection(props: { item: Item }) {
  const { lib } = useLibrary()
  const nav = useNav()
  const page = usePage()
  const notes = () => lib().backOf(props.item)
  const open = (n: Item) => {
    const v = nav.itemView(n.id)
    if (v) page.open(v)
  }
  return (
    <InfoSection title="リンク" count={notes().length}>
      <Show when={notes().length} fallback={<span class={styles.none}>リンクはまだありません</span>}>
        <div class={styles.links}>
          <For each={notes()}>{(n) => <TextButton onClick={() => open(n)}>{n.name}</TextButton>}</For>
        </div>
      </Show>
    </InfoSection>
  )
}
