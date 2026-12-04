import { Show } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { INFO_TAB, type SideHost } from '../../plugins/side'
import { Tabs } from '../collection/Tabs'
import styles from './AssetSide.module.css'

/**
 * 素材の詳細の右の列。スクリプトがタブを足していれば列を広げ、見出しにそのタブと「情報」のタブを並べて切り替える。
 * 選んでいないタブの中身も外さずに残し、入力の途中やスクロールの位置を保つ。
 */
export function AssetSide(props: { side: SideHost | undefined; info: (fill: boolean) => JSX.Element }) {
  const tabs = () => props.side?.tabs() ?? []
  return (
    <Show when={tabs().length > 0 && props.side} fallback={props.info(false)}>
      {(s) => (
        <aside class={styles.side} aria-label="右の列">
          <Tabs
            class={styles.tabs}
            label="右の列"
            tabs={[...tabs(), { key: INFO_TAB, label: '情報' }]}
            value={s().current()}
            onChange={(k) => s().pick(k)}
          />
          <div class={styles.body} hidden={s().current() === INFO_TAB}>
            {s().side.body}
          </div>
          <div class={styles.body} hidden={s().current() !== INFO_TAB}>
            {props.info(true)}
          </div>
        </aside>
      )}
    </Show>
  )
}
