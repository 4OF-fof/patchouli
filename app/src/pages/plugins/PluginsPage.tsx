import { For, Show, type Signal, createMemo, createSignal } from 'solid-js'
import { useLibrary, usePlugins } from '../../app/services'
import { ON } from '../../plugins/labels'
import type { CommandStatus, PluginStatus } from '../../plugins/types'
import { PageBar } from '../../shell/band/PageBar'
import { usePage } from '../../shell/page'
import { middleClick } from '../../shell/tabs/newTab'
import { Button } from '../../ui/Button/Button'
import { Chip } from '../../ui/Chip/Chip'
import { Switch } from '../../ui/Choice/Switch'
import { EmptyState } from '../../ui/EmptyState/EmptyState'
import { Icon } from '../../ui/Icon/Icon'
import { Tabs } from '../collection/Tabs'
import {
  GROUPS,
  type Group,
  STATE_LABEL,
  TOOLS,
  absent,
  badges,
  markColor,
  markOf,
  missingTools,
  needs,
} from './format'
import type { PluginsView } from '.'
import { createPluginsState } from './state'
import styles from './PluginsPage.module.css'

const SHOWN = 3

const more = (list: string[], label = (x: string) => x) => [
  ...list.slice(0, SHOWN).map(label),
  ...(list.length > SHOWN ? [`ほか ${list.length - SHOWN} 件`] : []),
]

const meta = (p: PluginStatus) =>
  [
    p.builtin ? 'コア機能' : p.dev ? `開発版・${p.version ?? ''}` : p.version,
    p.state !== 'disabled' && STATE_LABEL[p.state],
  ]
    .filter(Boolean)
    .join('・')

// 開いている種類。画面を作り直しても戻らないよう、View ごとに持つ
const groups = new WeakMap<PluginsView, Signal<Group>>()
const groupOf = (v: PluginsView) => {
  const g = groups.get(v) ?? createSignal<Group>('all')
  groups.set(v, g)
  return g
}

/** プラグインと外部ツールの一覧。カードを押すと詳細の page を開く。 */
export function PluginsPage(props: { view: PluginsView }) {
  const page = usePage()
  const s = createPluginsState()
  const { screens } = useLibrary()
  const { cardHost } = usePlugins()
  const [picked, setGroup] = groupOf(props.view)
  let main: HTMLDivElement | undefined
  const plugins = () => s.report()?.plugins ?? []
  const commands = () => s.report()?.commands ?? []

  const tabs = createMemo(() => [
    ...GROUPS.map((g) => ({ key: g.key, label: g.label, count: plugins().filter(g.has).length })).filter(
      (t) => t.key === 'all' || t.count > 0,
    ),
    ...(commands().length ? [{ key: 'tools' as const, label: TOOLS, count: commands().length }] : []),
  ])
  // 読み直して選んでいた種類がなくなったら、すべてを出す
  const group = (): Group => (tabs().some((t) => t.key === picked()) ? picked() : 'all')
  const shown = () => {
    const g = GROUPS.find((x) => x.key === group())
    return g ? plugins().filter(g.has) : []
  }

  const supports = (p: PluginStatus) => {
    const pages = [
      ...(screens().some((x) => x.plugin === p.id) ? ['プラグインの画面'] : []),
      ...(cardHost().cards.some((c) => c.plugin === p.id) ? ['プロジェクトの概要欄'] : []),
    ]
    return [
      ...more(p.formats, (f) => `.${f}`),
      ...more(p.links),
      ...more(p.inspects, (f) => `.${f} の解析`),
      ...p.code.map((l) => `${l} コードブロック`),
      ...p.on.map((o) => ON[o]),
      ...pages,
    ]
  }
  const warning = (p: PluginStatus) =>
    p.problems.find((x) => x.level === 'error')?.text ??
    missingTools(p, s.report()?.commands).map((n) => `必須の外部ツール「${n}」が見つかりません`)[0] ??
    p.problems[0]?.text
  const users = (c: CommandStatus) =>
    plugins().flatMap((p) => needs(p, 'commands').flatMap((n) => (n.name === c.name ? [{ p, need: n.need }] : [])))

  const openPlugin = (p: PluginStatus, newTab?: boolean) =>
    page.open({ s: 'plugin', id: p.id, dev: p.dev, name: p.name }, { newTab })
  const openTool = (c: CommandStatus, newTab?: boolean) => page.open({ s: 'tool', name: c.name }, { newTab })

  const pluginCard = (p: PluginStatus) => (
    <li class={styles.card} data-off={p.state !== 'active'} data-warn={!!warning(p)}>
      <div class={styles.top}>
        <span class={styles.mark} style={{ background: markColor(p) }} aria-hidden="true">
          {markOf(p.name)}
        </span>
        <span class={styles.title}>
          <button
            type="button"
            class={styles.name}
            onClick={() => openPlugin(p)}
            {...middleClick(() => openPlugin(p, true))}
          >
            {p.name}
          </button>
          <span class={styles.meta}>{meta(p)}</span>
        </span>
        <Show when={!absent(p) && s.actions.setEnabled}>
          <Switch
            class={styles.switch}
            label={`${p.enabled ? '無効化' : '有効化'}：${p.name}`}
            checked={p.enabled}
            disabled={s.busy() !== undefined}
            onChange={(on) => s.setEnabled(p, on)}
          />
        </Show>
      </div>
      <span class={styles.desc}>{p.description || '説明はまだありません'}</span>
      <Show when={supports(p).length}>
        <div class={styles.chips} aria-label="対応">
          <For each={supports(p)}>{(x) => <span class={styles.support}>{x}</span>}</For>
        </div>
      </Show>
      <div class={styles.perms} aria-label="権限">
        <Icon name="lock" size={12} class={styles.lock} />
        <For each={badges(p)} fallback={<Chip kind="permission">なし</Chip>}>
          {(b) => <Chip kind={b.strong ? 'project' : 'permission'}>{b.label}</Chip>}
        </For>
      </div>
      <Show when={warning(p)}>{(w) => <span class={styles.warn}>{w()}</span>}</Show>
    </li>
  )

  const toolCard = (c: CommandStatus) => {
    const required = () => users(c).some((u) => u.need === '必須')
    return (
      <li class={styles.card} data-off={!c.path} data-warn={!c.path && required()}>
        <div class={styles.top}>
          <span class={styles.mark} style={{ background: 'var(--faint)' }} aria-hidden="true">
            {markOf(c.name)}
          </span>
          <span class={styles.title}>
            <button
              type="button"
              class={styles.name}
              onClick={() => openTool(c)}
              {...middleClick(() => openTool(c, true))}
            >
              {c.name}
            </button>
            <span class={styles.meta}>{c.path ? (c.version ?? '検出') : '未検出'}</span>
          </span>
        </div>
        <span class={styles.desc}>{c.path ?? '未検出（PATH から検索）'}</span>
        <Show when={users(c).length}>
          <div class={styles.chips} aria-label="使用しているプラグイン">
            <For each={more(users(c).map((u) => u.p.name))}>{(x) => <span class={styles.support}>{x}</span>}</For>
          </div>
        </Show>
        <Show when={!c.path && required()}>
          <span class={styles.warn}>必須としているプラグインがあります</span>
        </Show>
      </li>
    )
  }

  return (
    <div class={styles.root}>
      <PageBar meta={s.report() && `${plugins().length} 件`}>
        <Show when={s.canAdd}>
          <Button variant="quiet" icon="plus" disabled={s.busy() !== undefined} onClick={s.add}>
            プラグインを追加
          </Button>
        </Show>
      </PageBar>
      <Tabs
        class={styles.tabs}
        look="pill"
        label="プラグインの種類"
        tabs={tabs()}
        value={group()}
        onChange={(k) => {
          const t = tabs().find((x) => x.key === k)
          if (t) setGroup(t.key)
        }}
        panel={() => main}
      />
      <div ref={main} class={styles.main}>
        <Show when={s.busy() || s.error() || s.info()}>
          <p class={styles.status} data-error={!!s.error()} role="status">
            {s.error() ?? (s.busy() ? `${s.busy()}…` : s.info())}
          </p>
        </Show>
        <Show when={s.report()} fallback={<p class={styles.loading}>読み込み中…</p>}>
          <Show
            when={group() === 'tools'}
            fallback={
              <Show
                when={shown().length}
                fallback={<EmptyState class={styles.empty} icon="plugin" text="プラグインはまだありません" />}
              >
                <ul class={styles.grid} aria-label="プラグイン" data-reflow>
                  <For each={shown()}>{pluginCard}</For>
                </ul>
              </Show>
            }
          >
            <ul class={styles.grid} aria-label={TOOLS} data-reflow>
              <For each={commands()}>{toolCard}</For>
            </ul>
          </Show>
        </Show>
      </div>
      {s.dialogs()}
    </div>
  )
}
