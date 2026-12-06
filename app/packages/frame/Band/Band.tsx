import { For, Show, createSignal } from 'solid-js'
import { IconButton, type IconRef, Menu } from '@patchouli/ui'
import { Presence } from '@patchouli/motion'
import { type DropTarget, useDropTarget } from '../carry/carry'
import styles from './Band.module.css'

/** 最後の段を押したときに出す、同じ場所の項目 */
export interface BandSibling {
  id: string
  icon: IconRef
  label: string
  current: boolean
}

/** タブの戻る・進む */
export interface BandHistory {
  canBack: boolean
  canForward: boolean
  onBack: () => void
  onForward: () => void
}

export interface BandProps {
  /** 段の名前。最後がいまの page */
  crumbs: string[]
  onCrumb: (i: number) => void
  /** i 番目の段に運んだものを落とす先。返さない段は受けない */
  crumbDrop?: (i: number) => DropTarget | undefined
  history?: BandHistory
  /** 最後の段を押したときに出す、同じ場所の項目 */
  siblings?: () => BandSibling[] | undefined
  onSibling?: (id: string) => void
  /** 見出しの横に、page が件数などを置く所 */
  metaRef?: (el: HTMLElement) => void
  /** 右端に、page が操作を置く所 */
  toolsRef?: (el: HTMLElement) => void
}

/**
 * page の上の帯。左に戻る・進むといまの場所、右に page の操作を置く。何もないところはタイトルバーとして窓を動かす。
 * 窓の角に来たときは、窓のボタンとサイドバーのボタンの分を --edge-start・--edge-end で空ける。
 */
export function Band(props: BandProps) {
  const [open, setOpen] = createSignal<{ anchor: HTMLElement; list: BandSibling[] }>()
  const openSiblings = (anchor: HTMLElement) => {
    const list = props.siblings?.()
    if (list?.length) setOpen({ anchor, list })
  }
  return (
    <div class={styles.root} data-tauri-drag-region>
      <div class={styles.place} data-tauri-drag-region>
        <Show when={props.history}>
          {(h) => (
            <span class={styles.history}>
              <IconButton icon="back" label="戻る" disabled={!h().canBack} onClick={() => h().onBack()} />
              <IconButton icon="forward" label="進む" disabled={!h().canForward} onClick={() => h().onForward()} />
            </span>
          )}
        </Show>
        <nav class={styles.crumbs} aria-label="現在の場所" data-tauri-drag-region>
          <For each={props.crumbs}>
            {(c, i) => {
              const last = () => i() === props.crumbs.length - 1
              const menu = () => last() && !!props.siblings?.()?.length
              const drop = useDropTarget(() => props.crumbDrop?.(i()))
              return (
                <>
                  <Show when={i() > 0}>
                    <span class={styles.sep} aria-hidden="true">
                      /
                    </span>
                  </Show>
                  <button
                    ref={drop.ref}
                    type="button"
                    class={styles.crumb}
                    data-over={drop.over() || undefined}
                    aria-current={last() ? 'page' : undefined}
                    aria-haspopup={menu() ? 'menu' : undefined}
                    disabled={last() && !menu()}
                    onClick={(e) => (last() ? openSiblings(e.currentTarget) : props.onCrumb(i()))}
                  >
                    {c}
                  </button>
                </>
              )
            }}
          </For>
        </nav>
        <span class={styles.meta} ref={(el) => props.metaRef?.(el)} data-tauri-drag-region />
      </div>
      <span class={styles.tools} ref={(el) => props.toolsRef?.(el)} data-tauri-drag-region />
      <Presence when={open()} keyed>
        {(m) => (
          <Menu
            open
            label="同じ階層の項目"
            anchor={m.anchor}
            items={m.list.map((s) => ({
              label: s.label,
              icon: s.icon,
              checked: s.current,
              onSelect: () => props.onSibling?.(s.id),
            }))}
            onClose={() => {
              if (open() === m) setOpen(undefined)
            }}
          />
        )}
      </Presence>
    </div>
  )
}
