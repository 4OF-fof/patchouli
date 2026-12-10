import { type Accessor, For, Show, createEffect, createMemo, createSignal } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { useBackend, useLibrary } from '../../app/services'
import type { PluginLog } from '../../backend/types'
import { CONFLICT_TYPE, ON, SCRIPT_ACCESS, handleLabel, sourceLabel } from '../../plugins/labels'
import type { Conflict, PluginStatus, Setting } from '../../plugins/types'
import { useOverlay } from '../../shell/overlay'
import { allPlaces } from '../../shell/places/places'
import { usePage } from '../../shell/page'
import { Button, Chip, Input, Segmented, Select, Switch, TextArea } from '@patchouli/ui'
import { Heading, Row } from '../settings/Row'
import type { PluginView, ToolView } from '.'
import { PART, STATE_LABEL, TOOLS, absent, badges, fromGithub, markOf, needLabel, needs, targets } from './format'
import { Mark } from './Mark'
import { type PluginsState, createPluginsState } from './state'
import styles from './PluginPage.module.css'

function Frame(props: { s: PluginsState; children: JSX.Element }) {
  return (
    <div class={styles.root}>
      <div class={styles.content}>
        <Show when={props.s.busy() || props.s.error() || props.s.info()}>
          <p class={styles.status} data-error={!!props.s.error()} role="status">
            {props.s.error() ?? (props.s.busy() ? `${props.s.busy()}…` : props.s.info())}
          </p>
        </Show>
        <Show when={props.s.report()} fallback={<p class={styles.none}>読み込み中…</p>}>
          {props.children}
        </Show>
      </div>
      {props.s.dialogs()}
    </div>
  )
}

const Chips = (props: { list: string[] }) => (
  <div class={styles.chips}>
    <For each={props.list}>{(x) => <span class={styles.support}>{x}</span>}</For>
  </div>
)

/** プラグインの設定 1 つ。文字と数値は入力を終えたときに保存する */
function SettingRow(props: {
  setting: Setting
  disabled: boolean
  onChange: (v: Setting['value']) => Promise<boolean> | void
}) {
  const s = () => props.setting
  // 設定を読み直しても、値が同じなら打っている文字を残す
  const saved = createMemo(() => String(s().value))
  const [text, setText] = createSignal(() => saved())
  const save = (v: Setting['value']) => {
    const sent = String(v)
    void Promise.resolve(props.onChange(v)).then((ok) => {
      if (ok === false && text() === sent) setText(saved())
    })
  }
  const commit = () => {
    const x = s()
    if (x.kind === 'number') {
      const n = Number(text())
      if (text().trim() && Number.isFinite(n) && n !== x.value) save(n)
      else setText(String(x.value))
    } else if (text() !== x.value) save(text())
  }
  const choices = () => {
    const x = s()
    return x.kind === 'choice' ? x.choices : []
  }
  const range = () => {
    const x = s()
    return x.kind === 'number' ? x : undefined
  }
  const multiline = () => {
    const x = s()
    return x.kind === 'text' && !!x.multiline
  }
  const reset = () => {
    setText(String(s().default))
    save(s().default)
  }
  const { lib } = useLibrary()
  /** 先頭が空文字列の none。値はフォルダの ID。types があればその種類だけ。保存した ID のフォルダがなくなっていたら、そう出す */
  const folders = () => {
    const x = s()
    if (x.kind !== 'folder') return []
    const fits = (id: string) => !x.types || x.types.includes(lib().folderBy.get(id)?.type ?? null)
    const all = allPlaces(lib()).flatMap((p) =>
      p.folder && fits(p.folder) ? [{ value: p.folder, label: lib().placeName(p) ?? '' }] : [],
    )
    const v = String(x.value)
    const gone = v && !all.some((p) => p.value === v) ? [{ value: v, label: '見つからないフォルダ' }] : []
    return [{ value: '', label: x.none ?? 'フォルダなし' }, ...gone, ...all]
  }
  return (
    <Row
      name={s().label}
      help={s().help}
      below={
        multiline() ? (
          <TextArea
            class={styles.area}
            aria-label={s().label}
            spellcheck={false}
            disabled={props.disabled}
            value={text()}
            onInput={setText}
            onChange={commit}
          />
        ) : undefined
      }
    >
      <Show when={multiline()}>
        <Button size="sm" disabled={props.disabled || s().value === s().default} onClick={reset}>
          既定に戻す
        </Button>
      </Show>
      <Show when={s().kind === 'toggle'}>
        <Switch
          label={s().label}
          checked={s().value === true}
          disabled={props.disabled}
          onChange={(on) => props.onChange(on)}
        />
      </Show>
      <Show when={s().kind === 'choice'}>
        <Show
          when={choices().length <= 4}
          fallback={
            <Select
              label={s().label}
              options={choices()}
              value={String(s().value)}
              disabled={props.disabled}
              onChange={(v) => props.onChange(v)}
            />
          }
        >
          <Segmented
            label={s().label}
            options={choices()}
            value={String(s().value)}
            onChange={(v) => props.onChange(v)}
          />
        </Show>
      </Show>
      <Show when={s().kind === 'folder'}>
        <Select
          label={s().label}
          options={folders()}
          value={String(s().value)}
          disabled={props.disabled}
          onChange={(v) => props.onChange(v)}
        />
      </Show>
      <Show when={s().kind === 'number' || (s().kind === 'text' && !multiline()) || s().kind === 'secret'}>
        <Input
          class={s().kind === 'number' ? styles.number : styles.text}
          aria-label={s().label}
          type={s().kind === 'number' ? 'number' : s().kind === 'secret' ? 'password' : 'text'}
          min={range()?.min ?? undefined}
          max={range()?.max ?? undefined}
          step={range()?.step ?? undefined}
          disabled={props.disabled}
          value={text()}
          onInput={setText}
          onChange={commit}
        />
      </Show>
    </Row>
  )
}

const clock = (t: number) => new Date(t).toLocaleTimeString('ja-JP', { hour12: false })

/** 開発者モードのとき、プラグインの直近のログを出す。開いているあいだは、行が増えるたびに読み直す。 */
function Logs(props: { plugin: string }) {
  const backend = useBackend()
  const logs = backend.pluginLogs
  const [dev, setDev] = createSignal(false)
  const [lines, setLines] = createSignal<PluginLog[]>([])
  if (logs)
    void backend.developer?.get().then(
      (d) => setDev(d.enabled),
      () => {},
    )
  const load = () => void logs?.list(props.plugin).then(setLines, () => {})
  createEffect(dev, (on) => {
    if (!on || !logs) return undefined
    const off = logs.onAdded((plugins) => plugins.includes(props.plugin) && load())
    load()
    return off
  })
  const clear = async () => {
    await logs?.clear(props.plugin)
    load()
  }
  return (
    <Show when={dev()}>
      <Heading>ログ</Heading>
      <Show when={lines().length} fallback={<p class={styles.noLogs}>ログはまだありません</p>}>
        <ol class={styles.logs}>
          <For keyed={false} each={lines()}>
            {(l) => (
              <li data-level={l().level}>
                <span class={styles.logTime}>{clock(l().time)}</span>
                {l().text}
              </li>
            )}
          </For>
        </ol>
        <div class={styles.logActions}>
          <Button size="sm" onClick={() => void clear()}>
            ログを削除
          </Button>
        </div>
      </Show>
    </Show>
  )
}

/** プラグインの詳細。操作・対応・権限・依存・設定を並べる。 */
export function PluginPage(props: { view: PluginView }) {
  const page = usePage()
  const overlay = useOverlay()
  const s = createPluginsState()
  const a = s.actions
  const current = () =>
    s.report()?.plugins.find((p) => p.id === props.view.id && p.dev === props.view.dev) ??
    s.report()?.plugins.find((p) => p.id === props.view.id)
  const commands = () => s.report()?.commands
  const idle = () => s.busy() !== undefined
  const conflictsOf = (p: PluginStatus) => (s.report()?.conflicts ?? []).filter((c) => c.plugins.includes(p.id))

  const uninstall = async (p: PluginStatus) => {
    const ok = await overlay.confirm({
      title: `「${p.name}」をアンインストールしますか？`,
      description: 'ライブラリ内の記録とプラグインファイルを削除します。この操作は元に戻せません。',
      confirmLabel: 'アンインストール',
      danger: true,
    })
    if (ok) s.remove(p)
  }

  const head = (p: Accessor<PluginStatus>) => {
    const outdated = () => p().state === 'active' && !!p().recorded && p().recorded !== p().version
    return (
      <header class={styles.head}>
        <Mark plugin={p()} class={styles.mark} size={20} />
        <div class={styles.title}>
          <h1 class={styles.name}>{p().name}</h1>
          <div class={styles.meta}>
            <Show when={p().builtin}>
              <span>コア機能</span>
            </Show>
            <Show when={p().version}>
              <span class={styles.mono}>{p().version}</span>
            </Show>
            <Show when={p().dev}>
              <Chip kind="state">開発版</Chip>
            </Show>
            <Show when={STATE_LABEL[p().state]}>
              {(label) => <Chip kind={p().state === 'disabled' ? 'state' : 'error'}>{label()}</Chip>}
            </Show>
          </div>
        </div>
        <div class={styles.actions}>
          <Show when={!absent(p()) && a.setEnabled}>
            <Button
              size="sm"
              variant={p().enabled ? 'outline' : 'primary'}
              disabled={idle()}
              onClick={() => s.setEnabled(p(), !p().enabled)}
            >
              {p().enabled ? '無効化' : '有効化'}
            </Button>
          </Show>
          <Show when={outdated() && a.prepareUpdate && p().source}>
            <Button size="sm" variant="primary" disabled={idle()} onClick={() => s.update(p(), p().tag)}>
              {p().recorded} に更新
            </Button>
          </Show>
          <Show when={!outdated() && !absent(p()) && p().latest && a.prepareUpdate}>
            <Button size="sm" variant="primary" disabled={idle()} onClick={() => s.update(p(), p().latest)}>
              {p().latest} に更新
            </Button>
          </Show>
          <Show when={!outdated() && !absent(p()) && !p().latest && fromGithub(p()) && a.latest}>
            <Button size="sm" disabled={idle()} onClick={() => s.checkUpdate(p())}>
              更新を確認
            </Button>
          </Show>
          <Show when={absent(p()) && a.prepareUpdate && p().source}>
            <Button size="sm" variant="primary" disabled={idle()} onClick={() => s.reinstall(p())}>
              インストール
            </Button>
          </Show>
          <Show when={!p().builtin && !p().dev && a.remove}>
            <Button size="sm" variant="danger" disabled={idle()} onClick={() => void uninstall(p())}>
              アンインストール
            </Button>
          </Show>
        </div>
      </header>
    )
  }

  const conflict = (c: Accessor<Conflict>) => (
    <Row name={handleLabel(c().type, c().value)} help={CONFLICT_TYPE[c().type]}>
      <Select
        label={handleLabel(c().type, c().value)}
        options={[
          { value: '', label: `自動（${s.byId(c().plugins[0] ?? '')?.name ?? c().plugins[0]}）` },
          ...c().plugins.map((id) => ({ value: id, label: s.byId(id)?.name ?? id })),
        ]}
        value={c().picked ? c().chosen : ''}
        disabled={!a.setChoice}
        onChange={(v) => s.setChoice(c().type, c().value, v || undefined)}
      />
    </Row>
  )

  const body = (p: Accessor<PluginStatus>) => (
    <>
      {head(p)}
      <p class={styles.id}>{p().id}</p>
      <Show when={p().description}>
        <p class={styles.desc}>{p().description}</p>
      </Show>
      <Show when={p().problems.length}>
        <ul class={styles.problems}>
          <For each={p().problems}>{(x) => <li data-level={x.level}>{x.text}</li>}</For>
        </ul>
      </Show>
      <Show when={!absent(p())}>
        <Show when={p().formats.length}>
          <Heading>対応形式</Heading>
          <Chips list={p().formats.map((f) => `.${f}`)} />
        </Show>
        <Show when={p().caps.length}>
          <Heading>対応機能</Heading>
          <Chips list={[...new Set(p().caps.map((c) => PART[c.part]))]} />
        </Show>
        <Show when={p().inspects.length}>
          <Heading>解析対象</Heading>
          <Chips list={p().inspects.map((f) => `.${f}`)} />
        </Show>
        <Show when={p().links.length}>
          <Heading>対応 URL</Heading>
          <Chips list={p().links} />
        </Show>
        <Show when={p().menu}>
          {(t) => (
            <>
              <Heading>右クリックメニュー</Heading>
              <Chips list={targets(t())} />
            </>
          )}
        </Show>
        <Show when={p().hook}>
          {(t) => (
            <>
              <Heading>フック</Heading>
              <Chips list={[...targets(t()), ...p().on.map((o) => ON[o])]} />
            </>
          )}
        </Show>
        <Show when={p().code.length}>
          <Heading>コードブロック</Heading>
          <Chips list={p().code} />
        </Show>
        <Heading>権限</Heading>
        <For each={badges(p())} fallback={<Row name="なし" />}>
          {(b) => (
            <Row
              name={b.strong ? <span class={styles.strong}>{b.label}</span> : b.label}
              help={
                b.label === SCRIPT_ACCESS.label
                  ? SCRIPT_ACCESS.can.join('、')
                  : b.label === '外部ツールの実行'
                    ? [...new Set(needs(p(), 'commands').map((n) => n.name))].join('、')
                    : undefined
              }
            />
          )}
        </For>
        <Show when={needs(p(), 'plugins').length}>
          <Heading>依存プラグイン</Heading>
          <For each={needs(p(), 'plugins')}>
            {(d) => {
              const dep = () => s.byId(d.name)
              const ok = () => dep()?.state === 'active'
              return (
                <Row
                  name={
                    <Show when={dep()} fallback={d.name}>
                      {(x) => (
                        <button
                          type="button"
                          class={styles.link}
                          onClick={() => page.open({ s: 'plugin', id: x().id, dev: x().dev, name: x().name })}
                        >
                          {x().name}
                        </button>
                      )}
                    </Show>
                  }
                  help={needLabel(d)}
                >
                  <span class={styles.state} data-ok={ok()}>
                    {ok() ? '有効' : ((dep() && STATE_LABEL[dep()!.state]) ?? '未導入')}
                  </span>
                </Row>
              )
            }}
          </For>
        </Show>
        <Show when={needs(p(), 'commands').length}>
          <Heading>{TOOLS}</Heading>
          <For each={needs(p(), 'commands')}>
            {(d) => {
              const c = () => commands()?.find((x) => x.name === d.name)
              return (
                <Row
                  name={
                    <button type="button" class={styles.link} onClick={() => page.open({ s: 'tool', name: d.name })}>
                      {d.name}
                    </button>
                  }
                  help={[d.description, needLabel(d), c()?.path].filter(Boolean).join('・')}
                >
                  <Show when={commands()} fallback={<span class={styles.state}>未確認</span>}>
                    <span class={styles.state} data-ok={!!c()?.path}>
                      {c()?.path ? (c()?.version ?? '検出') : '未検出'}
                    </span>
                  </Show>
                </Row>
              )
            }}
          </For>
        </Show>
      </Show>
      <Show when={p().source}>
        {(src) => (
          <>
            <Heading>取得先</Heading>
            <Row name={<span class={styles.mono}>{sourceLabel(src())}</span>} help={p().tag} />
          </>
        )}
      </Show>
      <Show when={fromGithub(p()) && !absent(p()) && a.setPrerelease}>
        <Heading>更新</Heading>
        <Row name="プレリリースを含める" help="更新を確認するときに、プレリリースも対象にします">
          <Switch
            label="プレリリースを含める"
            checked={!!p().prerelease}
            onChange={(on) => void s.setPrerelease(p(), on)}
          />
        </Row>
      </Show>
      <Show when={conflictsOf(p()).length}>
        <Heading>競合</Heading>
        <For keyed={false} each={conflictsOf(p())}>
          {conflict}
        </For>
      </Show>
      <Show when={p().state === 'active' && p().settings.length}>
        <Heading>設定</Heading>
        <For keyed={false} each={p().settings}>
          {(x) => <SettingRow setting={x()} disabled={!a.setSetting} onChange={(v) => s.setSetting(p(), x().key, v)} />}
        </For>
      </Show>
      <Logs plugin={p().id} />
    </>
  )

  return (
    <Frame s={s}>
      <Show when={current()} fallback={<p class={styles.none}>プラグイン「{props.view.name}」が見つかりません</p>}>
        {(p) => body(p)}
      </Show>
    </Frame>
  )
}

/** 外部ツールの詳細。場所の指定と、使っているプラグイン。 */
export function ToolPage(props: { view: ToolView }) {
  const page = usePage()
  const s = createPluginsState()
  const current = () => s.report()?.commands?.find((c) => c.name === props.view.name)
  const fixed = () => s.app()?.commandPaths[props.view.name]
  const users = () =>
    (s.report()?.plugins ?? []).flatMap((p) =>
      needs(p, 'commands').flatMap((n) => (n.name === props.view.name ? [{ p, n }] : [])),
    )
  const idle = () => s.busy() !== undefined
  return (
    <Frame s={s}>
      <header class={styles.head}>
        <span class={styles.mark} style={{ background: 'var(--faint)' }} aria-hidden="true">
          {markOf(props.view.name)}
        </span>
        <div class={styles.title}>
          <h1 class={styles.name}>{props.view.name}</h1>
          <div class={styles.meta}>
            <span>{TOOLS}</span>
            <Show when={current()?.version}>{(v) => <span class={styles.mono}>{v()}</span>}</Show>
            <Show when={!current()?.path}>
              <Chip kind="error">未検出</Chip>
            </Show>
          </div>
        </div>
      </header>
      <Heading>場所</Heading>
      <Row
        name={
          <span class={styles.mono}>
            {current()?.path
              ? `${fixed() ? '指定' : '自動'}：${current()?.path}`
              : fixed()
                ? `見つかりません：${fixed()}`
                : '未検出（PATH から検索）'}
          </span>
        }
      >
        <Show when={s.pickCommand}>
          {(pick) => (
            <>
              <Show when={fixed() ? s.resetCommand : undefined}>
                {(reset) => (
                  <Button size="sm" variant="quiet" disabled={idle()} onClick={() => reset()(props.view.name)}>
                    自動に戻す
                  </Button>
                )}
              </Show>
              <Button size="sm" disabled={idle()} onClick={() => void pick()(props.view.name)}>
                場所を指定
              </Button>
            </>
          )}
        </Show>
      </Row>
      <For
        each={[
          { label: '必須のプラグイン', need: '必須' },
          { label: '任意で使用するプラグイン', need: '任意' },
        ]}
      >
        {(g) => (
          <>
            <Heading>{g.label}</Heading>
            <For each={users().filter((u) => u.n.need === g.need)} fallback={<Row name="なし" />}>
              {(u) => (
                <Row
                  name={
                    <button
                      type="button"
                      class={styles.link}
                      onClick={() => page.open({ s: 'plugin', id: u.p.id, dev: u.p.dev, name: u.p.name })}
                    >
                      {u.p.name}
                    </button>
                  }
                  help={u.n.description}
                />
              )}
            </For>
          </>
        )}
      </For>
    </Frame>
  )
}
