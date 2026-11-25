import { For, Show, createEffect, onSettled } from 'solid-js'
import { type JSX, Portal } from '@solidjs/web'
import { coverPage } from '../../media/WebPage/layer'
import { useHost } from '../../window/host'
import { Chip } from '../../ui/Chip/Chip'
import { Icon } from '../../ui/Icon/Icon'
import { Kbd } from '../../ui/Kbd/Kbd'
import { InLayer } from '../../ui/Popover/Popover'
import { useLeaving } from '../../ui/Presence/Presence'
import styles from './Palette.module.css'

/** 下の案内。キーと、そのキーでできること */
export type Hint = [keys: string, label: string]

export interface PaletteChip {
  label: string
  kind: 'tag' | 'project' | 'state'
}

export interface PaletteProps {
  label: string
  /** 検索のほかのモードのとき、入力欄の前に出す名前 */
  badge?: string
  placeholder: string
  chips?: PaletteChip[]
  onRemoveChip?: (i: number) => void
  query: string
  /** 結果の一覧の ID と、選択中の項目の ID */
  listId: string
  activeId?: string
  /** サムネイルを大きく並べるとき */
  wide?: boolean
  hints: Hint[]
  /** 右下に出す、検索の書き方の案内 */
  syntax?: string
  results?: JSX.Element
  /** 結果の終わり近くまでスクロールしたときに呼ぶ */
  onMore?: () => void
  /** composing は、日本語入力で変換を確定する前か。確定したときにも呼ぶ */
  onQueryInput: (query: string, composing: boolean) => void
  onKeyDown: (e: KeyboardEvent) => void
  onClose: () => void
}

/** 画面の中央に重ねる検索の枠。 */
export function Palette(props: PaletteProps) {
  const host = useHost()
  let el!: HTMLDialogElement
  let input!: HTMLInputElement
  createEffect(useLeaving(), (leaving) => {
    if (leaving && el.open) el.close()
  })
  onSettled(() => {
    const doc = host().doc
    const before = doc.activeElement
    el.showModal()
    input.focus()
    return () => {
      if (el.open) el.close()
      // 呼び出し側が閉じる処理の中で戻そうとしても、そのときはまだモーダルが開いていて移せない
      const lost = !doc.activeElement || doc.activeElement === doc.body
      if (lost && doc.defaultView && before instanceof doc.defaultView.HTMLElement) before.focus()
    }
  })
  return (
    <Portal mount={host().doc.body}>
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- 背景を押して閉じる。キーボードでは Esc で閉じる */}
      <dialog
        ref={(e) => {
          el = e
          if (host().main) coverPage(e)
        }}
        class={styles.root}
        aria-label={props.label}
        onCancel={(e) => {
          e.preventDefault()
          props.onClose()
        }}
        onKeyDown={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}
      >
        <div class={[styles.panel, { [styles.wide]: !!props.wide }]}>
          <InLayer value={true}>
            <div class={styles.top}>
              <Icon name="search" size={16} class={styles.glass} />
              <Show when={props.badge}>
                <span class={styles.badge}>{props.badge}</span>
              </Show>
              <For each={props.chips}>
                {(c, i) => (
                  <Chip
                    kind={c.kind}
                    removeLabel={`「${c.label}」を解除`}
                    onRemove={() => {
                      props.onRemoveChip?.(i())
                      input.focus()
                    }}
                  >
                    {c.label}
                  </Chip>
                )}
              </For>
              <input
                ref={input}
                type="text"
                role="combobox"
                autocomplete="off"
                aria-label={props.placeholder}
                aria-expanded={props.results ? 'true' : 'false'}
                aria-controls={props.listId}
                aria-activedescendant={props.activeId}
                aria-autocomplete="list"
                placeholder={props.placeholder}
                class={styles.input}
                value={props.query}
                onInput={(e) => props.onQueryInput(e.currentTarget.value, e.isComposing)}
                onCompositionEnd={(e) => props.onQueryInput(e.currentTarget.value, false)}
                onKeyDown={(e) => props.onKeyDown(e)}
              />
              <Kbd keys="Esc" />
            </div>
            <Show when={props.results}>
              <div
                class={styles.results}
                onScroll={(e) => {
                  const s = e.currentTarget
                  if (s.scrollHeight - s.scrollTop - s.clientHeight < 160) props.onMore?.()
                }}
              >
                {props.results}
              </div>
            </Show>
            <div class={styles.foot}>
              <For each={props.hints}>
                {([keys, label]) => (
                  <span class={styles.hint}>
                    <Kbd keys={keys} />
                    {label}
                  </span>
                )}
              </For>
              <span class={styles.grow} />
              <Show when={props.syntax}>
                <span class={styles.syntax}>{props.syntax}</span>
              </Show>
            </div>
          </InLayer>
        </div>
      </dialog>
    </Portal>
  )
}
