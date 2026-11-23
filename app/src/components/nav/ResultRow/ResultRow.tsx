import { createEffect } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Icon, type IconName } from '../../../ui/Icon/Icon'
import { Kbd } from '../../base/Kbd/Kbd'
import { Thumb, type ThumbProps } from '../../media/Thumb/Thumb'
import { middleClick } from '../../../shell/tabs/newTab'
import styles from './ResultRow.module.css'

export type ResultKind = 'command' | 'project' | 'group' | 'tag' | 'ext' | 'not' | 'note' | 'asset' | 'create'

export interface ResultRowProps {
  kind: ResultKind
  /** あれば、種類ごとのアイコンの代わりに出す */
  icon?: IconName
  title: JSX.Element
  sub?: JSX.Element
  kbd?: string
  aside?: string
  thumb?: ThumbProps
  selected?: boolean
  onClick?: () => void
}

const ICON: Record<Exclude<ResultKind, 'asset'>, IconName> = {
  command: 'chevron',
  project: 'project',
  group: 'group',
  tag: 'hash',
  ext: 'file',
  not: 'minus',
  note: 'note',
  create: 'plus',
}

export function ResultRow(props: ResultRowProps) {
  let el!: HTMLDivElement
  createEffect(
    () => props.selected,
    (selected) => {
      if (selected) el.scrollIntoView({ block: 'nearest' })
    },
  )
  return (
    // キー操作は検索欄の ↑↓ Enter が受け持つ（combobox）ので、行はマウスで押せるだけにする
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events
    <div
      ref={el}
      class={styles.root}
      role="option"
      tabindex={-1}
      data-kind={props.kind}
      aria-selected={props.selected ? 'true' : 'false'}
      onClick={() => props.onClick?.()}
      {...middleClick(() => {
        if (props.kind === 'note' || props.kind === 'asset' || props.kind === 'project') props.onClick?.()
      })}
    >
      <span class={styles.ic}>
        {props.kind === 'asset' ? (
          <Thumb {...props.thumb} class={styles.thumb} />
        ) : (
          <Icon name={props.icon ?? ICON[props.kind]} />
        )}
      </span>
      <span class={styles.tx}>
        <b>{props.title}</b>
        {props.sub && <span>{props.sub}</span>}
      </span>
      {props.aside && <span class={styles.aside}>{props.aside}</span>}
      {props.kbd && <Kbd>{props.kbd}</Kbd>}
    </div>
  )
}

export function ResultHeading(props: { children: JSX.Element }) {
  return <div class={styles.sec}>{props.children}</div>
}
