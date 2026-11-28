import { For, Show, createEffect, createSignal } from 'solid-js'
import type { Activity } from '../../app/background'
import { Icon, IconButton, Popover, Spinner } from '@patchouli/ui'
import { useOverlay } from '../overlay'
import styles from './SidebarFoot.module.css'

export interface SidebarFootProps {
  library: string
  onLibrary?: () => void
  activities: Activity[]
  onSettings: () => void
  onPlugins: () => void
}

/** 0〜1。件数も割合もない処理は undefined */
const progressOf = (a: Activity) => a.rate ?? (a.total ? (a.done ?? 0) / a.total : undefined)

const amountOf = (a: Activity) =>
  a.rate !== undefined ? `${Math.round(a.rate * 100)}%` : a.total ? `${a.done ?? 0} / ${a.total}` : undefined

/** value がなければ流れるバーにする */
function Bar(props: { value?: number }) {
  return (
    <span class={styles.bar} aria-hidden="true">
      <span
        class={props.value === undefined ? styles.flow : styles.fill}
        style={props.value === undefined ? undefined : { width: `${Math.min(1, Math.max(0, props.value)) * 100}%` }}
      />
    </span>
  )
}

/** 処理の説明。1 行に収め、収まらないときだけカーソルを合わせると全文を出す */
function Detail(props: { text: string }) {
  const [el, setEl] = createSignal<HTMLSpanElement>()
  const [cut, setCut] = createSignal(false)
  createEffect(
    () => ({ e: el(), text: props.text }),
    ({ e }) => {
      if (!e) return undefined
      const check = () => setCut(e.scrollWidth > e.clientWidth + 1)
      check()
      const ro = new ResizeObserver(check)
      ro.observe(e)
      return () => ro.disconnect()
    },
  )
  return (
    <span ref={setEl} class={styles.detail} data-tip={cut() ? props.text : undefined}>
      {props.text}
    </span>
  )
}

function ActivityRow(props: { activity: Activity }) {
  const a = () => props.activity
  return (
    <div class={styles.activity}>
      <div class={styles.activityHead}>
        <Icon name={a().icon} size={14} class={styles.icon} />
        <span class={styles.label}>{a().label}</span>
        <Show when={amountOf(a())}>{(t) => <span class={styles.count}>{t()}</span>}</Show>
        <Show when={a().onStop}>
          {(stop) => <IconButton icon="stop" size="sm" label="中止" onClick={() => stop()()} />}
        </Show>
      </div>
      <Show when={a().detail}>{(d) => <Detail text={d()} />}</Show>
      <Bar value={progressOf(a())} />
      <Show when={a().waiting}>{(n) => <span class={styles.waiting}>ほか {n()} 件が待機中</span>}</Show>
    </div>
  )
}

/** 処理が 1 件ならそのまま、2 件以上なら件数と全体のバーの 1 行にまとめ、押すと内訳を上に開く */
function Activities(props: { activities: Activity[] }) {
  const [open, setOpen] = createSignal(false)
  const [anchor, setAnchor] = createSignal<HTMLButtonElement>()
  const shown = () => open() && props.activities.length > 1
  const overall = () => {
    const known = props.activities.map(progressOf).filter((v) => v !== undefined)
    return known.length ? known.reduce((s, v) => s + v, 0) / known.length : undefined
  }
  return (
    <div class={styles.work}>
      <Show when={props.activities.length > 1} fallback={<ActivityRow activity={props.activities[0]} />}>
        <button
          ref={setAnchor}
          type="button"
          class={styles.summary}
          aria-expanded={shown() ? 'true' : 'false'}
          aria-haspopup="dialog"
          onClick={() => setOpen(!shown())}
        >
          <span class={styles.activityHead}>
            <Spinner size={14} />
            <span class={styles.label}>{props.activities.length} 件の処理を実行中</span>
            <Icon name={shown() ? 'chevronDown' : 'chevronUp'} size={14} class={styles.icon} />
          </span>
          <Bar value={overall()} />
        </button>
        <Popover
          open={shown()}
          onClose={() => setOpen(false)}
          anchor={anchor()}
          side="top"
          align="start"
          role="dialog"
          aria-label="実行中の処理"
          class={styles.panel}
        >
          <span class={styles.panelHead}>実行中の処理（{props.activities.length} 件）</span>
          <For each={props.activities}>{(a) => <ActivityRow activity={a} />}</For>
        </Popover>
      </Show>
    </div>
  )
}

/** サイドバーの下端。実行中の処理と、ライブラリの切り替え・プラグイン・設定を開くライブラリ名のボタンを置く。 */
export function SidebarFoot(props: SidebarFootProps) {
  const overlay = useOverlay()
  const openMenu = (e: MouseEvent & { currentTarget: HTMLElement }) =>
    overlay.menu({
      label: 'ライブラリ',
      anchor: e.currentTarget,
      items: [
        {
          label: 'ライブラリを切り替え',
          icon: 'library',
          disabled: !props.onLibrary,
          onSelect: () => props.onLibrary?.(),
        },
        'separator',
        { label: 'プラグイン', icon: 'plugin', onSelect: () => props.onPlugins() },
        { label: '設定', icon: 'settings', onSelect: () => props.onSettings() },
      ],
    })
  return (
    <>
      <Show when={props.activities.length > 0}>
        <Activities activities={props.activities} />
      </Show>
      <button type="button" class={styles.library} aria-haspopup="menu" onClick={openMenu}>
        <Icon name="library" size={14} class={styles.icon} />
        <span class={styles.label}>{props.library}</span>
        <Icon name="more" size={14} class={styles.icon} />
      </button>
    </>
  )
}
