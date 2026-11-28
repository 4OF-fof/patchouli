import { For, Show } from 'solid-js'
import type { JSX } from '@solidjs/web'
import type { Match } from '../../model/condition'
import { Chip } from '@patchouli/ui'
import { type ChipLeaf, type ChipNode, isChipGroup } from './filter'
import styles from './ConditionChips.module.css'

export interface ConditionChipsProps {
  chips: { match: Match; nodes: ChipNode[] }
  /** 札を外せるようにする */
  removable?: boolean
  /** 保存した条件にない札か。破線で示す */
  unsaved?: (x: ChipLeaf) => boolean
}

const joined = <T extends ChipNode>(match: () => Match, xs: () => T[], node: (x: T) => JSX.Element) => (
  <For each={xs()}>
    {(x, i) => (
      <>
        <Show when={match() === 'any' && i() > 0}>
          <span class={styles.or}>または</span>
        </Show>
        {node(x)}
      </>
    )}
  </For>
)

/** 条件の札。まとまりは枠で囲み、match が any のところは「または」でつなぐ。 */
export function ConditionChips(props: ConditionChipsProps) {
  const leaf = (x: ChipLeaf) => (
    <Chip
      kind={x.excluded ? 'error' : x.kind}
      class={props.unsaved?.(x) ? styles.unsaved : undefined}
      onRemove={props.removable ? x.remove : undefined}
      removeLabel={`「${x.label}」を解除`}
    >
      {x.label}
    </Chip>
  )
  return joined(
    () => props.chips.match,
    () => props.chips.nodes,
    (x) =>
      isChipGroup(x) ? (
        <span class={styles.group}>
          {joined(
            () => x.match,
            () => x.chips,
            leaf,
          )}
        </span>
      ) : (
        leaf(x)
      ),
  )
}
