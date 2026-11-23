import { For, Show, createMemo, createSignal } from 'solid-js'
import type { JSX } from '@solidjs/web'
import type {
  CommandStatus,
  Deps,
  CapPart,
  PluginActions,
  PluginReport,
  PluginStatus,
  Prepared,
  SettingValue,
} from '../../../plugins/types'
import { CONFLICT_TYPE, ON, PERMISSION, SCRIPT_ACCESS, handleLabel, sourceLabel } from '../../../plugins/labels'
import { Icon } from '../../../ui/Icon/Icon'
import { Kbd } from '../../base/Kbd/Kbd'
import { ScrollArea } from '../../base/ScrollArea/ScrollArea'
import { Button } from '../../controls/Button/Button'
import { SettingField } from '../../controls/SettingField/SettingField'
import { ConfirmDialog } from '../ConfirmDialog/ConfirmDialog'
import { DialogFrame } from '../DialogFrame/DialogFrame'
import { PluginAddDialog } from '../PluginAddDialog/PluginAddDialog'
import { PluginInstallDialog } from '../PluginInstallDialog/PluginInstallDialog'
import styles from './PluginsDialog.module.css'
import { IconButton } from '../../controls/IconButton/IconButton'
import { createBusy, message } from '../../../model/busy'

export interface PluginsDialogProps {
  report?: PluginReport
  pick?: { id: string; dev: boolean }
  actions?: PluginActions
  /** quiet は、読み込み直すあいだの表示を出さなくてよい変更（有効・無効の切り替え）。 */
  onChanged?: (quiet?: boolean) => void | Promise<void>
  onRefresh?: () => unknown
  /** 外部ツールの名前 → 自分で指定した場所。 */
  commandPaths?: Record<string, string>
  /** 外部ツールの場所を選ぶ。選ばなかったときは undefined。 */
  onPickCommand?: (name: string) => Promise<string | undefined>
  /** 外部ツールの場所を変える。path がなければ、PATH から探すのに戻す。 */
  onCommandPathChange?: (name: string, path?: string) => Promise<void>
  onClose?: () => void
}

const PART: Record<CapPart, string> = {
  thumbnail: 'サムネイル',
  view: '詳細表示',
  hover: 'ホバー表示',
  details: 'ファイルの詳細',
  embed: '埋め込み表示',
  menu: '右クリックメニュー',
  excerpt: '内容の読み取り',
  waveform: '音声の波形',
  archive: 'アーカイブの内容表示',
  'link-thumbnail': 'URL のサムネイル',
  'link-details': 'URL の詳細',
  'link-excerpt': 'URL の内容の読み取り',
}

const added = (p: PluginStatus) => !p.dev && !p.builtin

const targets = (t: NonNullable<PluginStatus['actions']>) =>
  t === 'all' ? ['すべての項目'] : t === 'files' ? ['ノート以外のファイル'] : t.map((x) => `.${x}`)

const GROUPS: { label: string; has: (p: PluginStatus) => boolean }[] = [
  { label: 'コア機能', has: (p) => p.builtin },
  { label: 'ファイル形式', has: (p) => added(p) && p.formats.length > 0 },
  { label: 'URL', has: (p) => added(p) && p.formats.length === 0 && !!p.links?.length },
  { label: 'その他', has: (p) => added(p) && p.formats.length === 0 && !p.links?.length },
  { label: '開発版', has: (p) => p.dev },
]

const TOOLS = '外部ツール'

const CMD = ':command:'

const DEV = ':dev:'

const keyOf = (p: PluginStatus) => (p.dev ? DEV : '') + p.id

const STATE_LABEL: Partial<Record<PluginStatus['state'], string>> = {
  missing: '未導入',
  broken: '読み込み不可',
  blocked: '使用不可',
  disabled: '無効',
}

/** 入れ直すまで使えないもの。 */
const absent = (p: PluginStatus) => p.state === 'missing' || p.state === 'broken'

const fromGithub = (p: PluginStatus) => !!p.source && 'github' in p.source

/** 確かめてもらわずに入れてよいか。 */
const quiet = (r: Prepared) =>
  !r.first && !r.added.full && !r.added.permissions.length && !r.added.commands.length && !r.added.fetch.length

const errors = (p: PluginStatus) => p.problems.filter((x) => x.level === 'error').length

const describe = (d: object) => ('description' in d && typeof d.description === 'string' ? d.description : undefined)

type Need = { name: string; need: string; min?: string; from?: string; description?: string }

const needs = (p: PluginStatus, k: keyof Deps): Need[] => [
  ...Object.entries(p.dependencies[k] ?? {}).map(([name, d]) => ({
    name,
    need: d.optional ? '任意' : '必須',
    min: d.min,
    description: describe(d),
  })),
  ...(k === 'commands' ? p.via.map((v) => ({ name: v.name, need: v.required ? '必須' : '任意', from: v.plugin })) : []),
]

const need = (d: { need: string; min?: string; from?: string }) =>
  [d.need, d.min && `${d.min} 以上`, d.from && `${d.from} から使用`].filter(Boolean).join(' · ')

// スクリプトはほかの権限を含むので、それと並べるのは外部ツールの実行だけにする
const perms = (p: PluginStatus) => {
  const full = p.script || p.caps.some((c) => c.by === 'script')
  return [
    ...(full ? [{ label: SCRIPT_ACCESS.label, text: SCRIPT_ACCESS.can.join('、'), full: true }] : []),
    ...(!full && p.formats.length
      ? [{ label: 'ファイルの読み取り', text: '対応形式のファイルのみ', full: false }]
      : []),
    ...(needs(p, 'commands').length
      ? [
          {
            label: '外部ツールの実行',
            text: [...new Set(needs(p, 'commands').map((n) => n.name))].join(', '),
            full: false,
          },
        ]
      : []),
  ]
}

const latest = <T,>(f: () => T | undefined) => createMemo<T>((prev) => f() ?? prev!)

export function PluginsDialog(props: PluginsDialogProps) {
  const { busy, error, setError, run: start } = createBusy()
  const [picked, setPicked] = createSignal(props.pick && (props.pick.dev ? DEV : '') + props.pick.id)
  const [closed, setClosed] = createSignal<string[]>([])
  const [query, setQuery] = createSignal('')

  /** 操作を終えたときの知らせ。次の操作で消える。 */
  const [info, setInfo] = createSignal<string>()
  const run = (label: string, job: () => Promise<boolean | void>, changed: boolean | 'quiet' = true) =>
    start(label, async () => {
      setInfo(undefined)
      if ((await job()) === false) return
      if (changed) await props.onChanged?.(changed === 'quiet')
      else props.onRefresh?.()
    })
  const a = () => props.actions ?? {}
  const plugins = () => props.report?.plugins ?? []
  const commands = () => props.report?.commands ?? []
  const byId = (id: string) =>
    plugins().find((p) => p.id === id && p.state === 'active') ?? plugins().find((p) => p.id === id)
  const byName = (name: string) => commands().find((c) => c.name === name)
  const conflictsOf = (p: PluginStatus) => (props.report?.conflicts ?? []).filter((c) => c.plugins.includes(p.id))
  const current = createMemo(() => {
    const k = picked()
    if (k?.startsWith(CMD)) return byName(k.slice(CMD.length)) ?? plugins()[0]
    return (k && plugins().find((p) => keyOf(p) === k)) || plugins()[0] || commands()[0]
  })
  const hit = (...texts: string[]) => {
    const t = texts.join(' ').toLowerCase()
    return query()
      .toLowerCase()
      .split(/\s+/)
      .every((w) => t.includes(w))
  }
  const shown = (g: (typeof GROUPS)[number]) =>
    plugins().filter((p) => g.has(p) && hit(p.name, p.id, ...p.formats.map((f) => `.${f}`)))
  const shownCommands = () => commands().filter((c) => hit(c.name))
  const pickedPlugin = () => {
    const v = current()
    return v && 'formats' in v ? v : undefined
  }
  const pickedCommand = () => {
    const v = current()
    return v && !('formats' in v) ? v : undefined
  }
  /** 選んでいるものの印。一覧を読み直しても、これが変わらないあいだは詳細を描き直さない。 */
  const key = createMemo(() => {
    const p = pickedPlugin()
    return p ? keyOf(p) : pickedCommand() && CMD + pickedCommand()!.name
  })
  const users = (name: string) =>
    plugins().flatMap((p) =>
      needs(p, 'commands').flatMap((n) => (n.name === name ? [{ p, need: n.need, description: n.description }] : [])),
    )

  /** 設定を保存する。入力中の欄を止めないよう、ほかの操作は止めない。 */
  const keep = async (job: () => Promise<void>) => {
    setError(undefined)
    try {
      await job()
      await props.onRefresh?.()
    } catch (e) {
      setError(message(e))
    }
  }
  const save = (id: string, name: string, v: SettingValue) => keep(() => a().setSetting!(id, name, v))

  const [adding, setAdding] = createSignal(false)
  const [prepared, setPrepared] = createSignal<Prepared>()
  const [choosing, setChoosing] = createSignal<{ p: PluginStatus; latest: string }>()

  /** 取ってきて、権限などが増えていなければそのまま入れ、増えていれば確かめてもらう。 */
  const stage = async (job: () => Promise<Prepared>) => {
    const r = await job()
    if (!quiet(r)) {
      setPrepared(r)
      return false
    }
    await a().commit!(r.token)
    return true
  }
  const offer = (label: string, job: () => Promise<Prepared>) => void run(label, () => stage(job))
  const commit = () => {
    const r = prepared()
    if (!r) return
    setPrepared(undefined)
    void run(`${r.plugin.name} を${r.first ? 'インストール' : '更新'}しています`, () => a().commit!(r.token))
  }
  const cancel = () => {
    const r = prepared()
    setPrepared(undefined)
    if (r) void a().cancel?.(r.token)
  }
  const fromUrl = (url: string) => {
    setAdding(false)
    offer('プラグインを取得しています', () => a().prepare!({ github: url }))
  }
  const fromZip = async () => {
    setAdding(false)
    const local = await a().pickZip!()
    if (local) offer('プラグインを読み込んでいます', () => a().prepare!({ local }))
  }
  const update = (p: PluginStatus, tag?: string) =>
    offer(`${p.name} を取得しています`, () => a().prepareUpdate!(p.id, tag))
  /** 記録した版と最新の版が違えば、どちらを入れるか選んでもらう。 */
  const reinstall = (p: PluginStatus) => {
    if (!fromGithub(p) || !p.tag || !a().latest) {
      update(p, p.tag)
      return
    }
    void run(`${p.name} を取得しています`, async () => {
      const tag = await a().latest!(p.id)
      if (tag === p.tag) return stage(() => a().prepareUpdate!(p.id, p.tag))
      setChoosing({ p, latest: tag })
      return false
    })
  }
  const choose = (tag: string) => {
    const c = choosing()
    setChoosing(undefined)
    if (c) update(c.p, tag)
  }
  /** 最新のリリースを調べる。新しいものがあれば、一覧を読み直して更新のボタンを出す。 */
  const checkUpdate = (p: PluginStatus) =>
    void run(
      `${p.name} の更新を確認しています`,
      async () => {
        const tag = await a().latest!(p.id)
        if (tag === p.tag) setInfo(`「${p.name}」は最新のバージョンです（${tag}）`)
      },
      false,
    )

  const group = (label: string, count: number, body: () => JSX.Element) => {
    const open = () => !closed().includes(label)
    return (
      <section class={styles.group}>
        <button
          type="button"
          class={styles.groupHead}
          aria-expanded={open() ? 'true' : 'false'}
          onClick={() => setClosed(open() ? [...closed(), label] : closed().filter((k) => k !== label))}
        >
          <Icon name="chevron" class={styles.chev} withText />
          <span>{label}</span>
          <em>{count}</em>
        </button>
        <Show when={open()}>{body()}</Show>
      </section>
    )
  }

  const detail = (p: () => PluginStatus) => {
    const outdated = () => p().state === 'active' && !!p().recorded && p().recorded !== p().version
    return (
      <>
        <header class={styles.head}>
          <div>
            <h3>{p().name}</h3>
            <Show when={p().version}>
              <span class={styles.mono}>{p().version}</span>
            </Show>
            <Show when={p().dev}>
              <span class={styles.badge}>開発版</span>
            </Show>
            <Show when={STATE_LABEL[p().state]}>
              {(label) => (
                <span class={styles.badge} data-tone={p().state === 'disabled' ? undefined : 'danger'}>
                  {label()}
                </span>
              )}
            </Show>
          </div>
          <div class={styles.actions}>
            <Show when={!absent(p()) && a().setEnabled}>
              <Button
                size="sm"
                variant={p().enabled ? undefined : 'primary'}
                disabled={busy() !== undefined}
                onClick={() => void run('', () => a().setEnabled!(p().id, p().dev, !p().enabled), 'quiet')}
              >
                {p().enabled ? '無効化' : '有効化'}
              </Button>
            </Show>
            <Show when={outdated() && a().prepareUpdate && p().source}>
              <Button size="sm" variant="primary" disabled={busy() !== undefined} onClick={() => update(p(), p().tag)}>
                {p().recorded} に更新
              </Button>
            </Show>
            <Show when={!outdated() && !absent(p()) && p().latest && a().prepareUpdate}>
              <Button
                size="sm"
                variant="primary"
                disabled={busy() !== undefined}
                onClick={() => update(p(), p().latest)}
              >
                {p().latest} に更新
              </Button>
            </Show>
            <Show when={!outdated() && !absent(p()) && !p().latest && fromGithub(p()) && a().latest}>
              <Button size="sm" disabled={busy() !== undefined} onClick={() => checkUpdate(p())}>
                更新を確認
              </Button>
            </Show>
            <Show when={absent(p()) && a().prepareUpdate && p().source}>
              <Button size="sm" variant="primary" disabled={busy() !== undefined} onClick={() => reinstall(p())}>
                インストール
              </Button>
            </Show>
            <Show when={!p().builtin && !p().dev && a().remove}>
              <Button
                size="sm"
                variant="danger"
                disabled={busy() !== undefined}
                onClick={() => void run(`${p().name} をアンインストールしています`, () => a().remove!(p().id))}
              >
                アンインストール
              </Button>
            </Show>
          </div>
        </header>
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
            <section>
              <h4>対応形式</h4>
              <span class={styles.chips}>
                <For each={p().formats}>{(f) => <span class={styles.ext}>.{f}</span>}</For>
              </span>
            </section>
          </Show>
          <Show when={p().caps.length}>
            <section>
              <h4>対応機能</h4>
              <span class={styles.chips}>
                <For each={p().caps}>{(c) => <span class={styles.cap}>{PART[c.part]}</span>}</For>
              </span>
            </section>
          </Show>
          <Show when={p().links.length}>
            <section>
              <h4>対応 URL</h4>
              <span class={styles.chips}>
                <For each={p().links}>{(h) => <span class={styles.ext}>{h}</span>}</For>
              </span>
            </section>
          </Show>
          <Show when={p().actions}>
            {(t) => (
              <section>
                <h4>右クリックメニューとフック</h4>
                <span class={styles.chips}>
                  <For each={targets(t())}>{(x) => <span class={styles.ext}>{x}</span>}</For>
                  <For each={p().on}>{(o) => <span class={styles.cap}>{ON[o]}</span>}</For>
                </span>
              </section>
            )}
          </Show>
          <Show when={p().code?.length}>
            <section>
              <h4>コードブロック</h4>
              <span class={styles.chips}>
                <For each={p().code}>{(l) => <span class={styles.ext}>{l}</span>}</For>
              </span>
            </section>
          </Show>
          <Show when={p().permissions?.length}>
            <section>
              <h4>権限</h4>
              <span class={styles.chips}>
                <For each={p().permissions}>{(x) => <span class={styles.cap}>{PERMISSION[x]}</span>}</For>
              </span>
            </section>
          </Show>
          <Show when={p().fetch?.length}>
            <section>
              <h4>接続先</h4>
              <span class={styles.chips}>
                <For each={p().fetch}>{(h) => <span class={styles.cap}>{h}</span>}</For>
              </span>
            </section>
          </Show>
          <Show when={needs(p(), 'plugins').length}>
            <section>
              <h4>依存プラグイン</h4>
              <For each={needs(p(), 'plugins')}>
                {(d) => {
                  const q = () => byId(d.name)
                  const ok = () => q()?.state === 'active'
                  return (
                    <div class={styles.row}>
                      <div class={styles.what}>
                        <Show when={q()} fallback={<span class={styles.name}>{d.name}</span>}>
                          {(dep) => (
                            <button type="button" class={styles.link} onClick={() => setPicked(keyOf(dep()))}>
                              {dep().name}
                            </button>
                          )}
                        </Show>
                        <span class={styles.hint}>{need(d)}</span>
                      </div>
                      <span class={styles.state} data-ok={ok() ? 'true' : 'false'}>
                        {ok() ? '有効' : ((q() && STATE_LABEL[q()!.state]) ?? '未導入')}
                      </span>
                    </div>
                  )
                }}
              </For>
            </section>
          </Show>
          <Show when={needs(p(), 'commands').length}>
            <section>
              <h4>{TOOLS}</h4>
              <For each={needs(p(), 'commands')}>
                {(d) => {
                  const c = () => byName(d.name)
                  return (
                    <div class={styles.row}>
                      <div class={styles.what}>
                        <Show when={c()} fallback={<span class={styles.name}>{d.name}</span>}>
                          <button type="button" class={styles.link} onClick={() => setPicked(CMD + d.name)}>
                            {d.name}
                          </button>
                        </Show>
                        <Show when={d.description}>
                          <span class={styles.use}>{d.description}</span>
                        </Show>
                        <span class={styles.hint}>{need(d)}</span>
                        <Show when={c()?.path}>
                          {(path) => (
                            <span class={styles.path} data-tip={path()}>
                              {path()}
                            </span>
                          )}
                        </Show>
                      </div>
                      <Show when={props.report?.commands} fallback={<span class={styles.state}>未確認</span>}>
                        <span class={styles.state} data-ok={c()?.path ? 'true' : 'false'}>
                          {c()?.path ? (c()?.version ?? '検出') : '未検出'}
                        </span>
                      </Show>
                    </div>
                  )
                }}
              </For>
            </section>
          </Show>
          <Show when={perms(p()).length}>
            <section>
              <h4>権限</h4>
              <For each={perms(p())}>
                {(x) => (
                  <div class={styles.row} data-full={x.full}>
                    <div class={styles.what}>
                      <span class={styles.name}>{x.label}</span>
                      <span class={styles.hint}>{x.text}</span>
                    </div>
                  </div>
                )}
              </For>
            </section>
          </Show>
        </Show>
        <Show when={p().source}>
          {(s) => (
            <section>
              <h4>取得先</h4>
              <div class={styles.row}>
                <span class={styles.path} data-tip={sourceLabel(s())}>
                  {sourceLabel(s())}
                </span>
                <Show when={p().tag}>
                  <span class={styles.mono}>{p().tag}</span>
                </Show>
              </div>
            </section>
          )}
        </Show>
        <Show when={fromGithub(p()) && !absent(p()) && a().setPrerelease}>
          <section>
            <h4>更新</h4>
            <div class={styles.field}>
              <SettingField
                setting={{
                  key: 'prerelease',
                  label: 'プレリリースを含める',
                  help: '更新を確認するときに、プレリリースも対象にします',
                  kind: 'toggle',
                  default: false,
                  value: !!p().prerelease,
                }}
                onChange={(v) => keep(() => a().setPrerelease!(p().id, v === true))}
              />
            </div>
          </section>
        </Show>
        <Show when={conflictsOf(p()).length}>
          <section>
            <h4>競合</h4>
            <For keyed={false} each={conflictsOf(p())}>
              {(c) => (
                <div class={styles.field}>
                  <SettingField
                    setting={{
                      key: `${c().type}:${c().value}`,
                      label: handleLabel(c().type, c().value),
                      help: CONFLICT_TYPE[c().type],
                      kind: 'choice',
                      default: '',
                      value: c().picked ? c().chosen : '',
                      choices: [
                        { value: '', label: `自動（${byId(c().plugins[0] ?? '')?.name ?? c().plugins[0]}）` },
                        ...c().plugins.map((id) => ({ value: id, label: byId(id)?.name ?? id })),
                      ],
                    }}
                    disabled={!a().setChoice}
                    onChange={(v) =>
                      void run('', () => a().setChoice!(c().type, c().value, v === '' ? undefined : String(v)), 'quiet')
                    }
                  />
                </div>
              )}
            </For>
          </section>
        </Show>
        <Show when={p().state === 'active' && p().settings.length}>
          <section>
            <h4>設定</h4>
            <For keyed={false} each={p().settings}>
              {(s) => (
                <div class={styles.field}>
                  <SettingField setting={s()} disabled={!a().setSetting} onChange={(v) => save(p().id, s().key, v)} />
                </div>
              )}
            </For>
          </section>
        </Show>
      </>
    )
  }

  const pickCommand = async (name: string) => {
    setError(undefined)
    try {
      const path = await props.onPickCommand!(name)
      if (path) await run(`${name} の場所を変更しています`, () => props.onCommandPathChange!(name, path))
    } catch (e) {
      setError(message(e))
    }
  }

  const command = (c: () => CommandStatus) => {
    const fixed = () => props.commandPaths?.[c().name]
    return (
      <>
        <header class={styles.head}>
          <div>
            <h3>{c().name}</h3>
            <Show when={c().version}>
              <span class={styles.mono}>{c().version}</span>
            </Show>
            <span class={styles.badge}>{TOOLS}</span>
          </div>
        </header>
        <div class={`${styles.row} ${styles.where}`}>
          <div class={styles.what}>
            <span class={styles.name}>場所</span>
            <span class={styles.path} data-ok={c().path ? 'true' : 'false'} data-tip={c().path ?? fixed()}>
              {c().path
                ? `${fixed() ? '指定' : '自動'}：${c().path}`
                : fixed()
                  ? `見つかりません：${fixed()}`
                  : '未検出（PATH から検索）'}
            </span>
          </div>
          <Show when={props.onPickCommand && props.onCommandPathChange}>
            <Show when={fixed()}>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy() !== undefined}
                onClick={() =>
                  void run(`${c().name} の場所を自動に戻しています`, () => props.onCommandPathChange!(c().name))
                }
              >
                自動に戻す
              </Button>
            </Show>
            <Button size="sm" disabled={busy() !== undefined} onClick={() => void pickCommand(c().name)}>
              場所を指定
            </Button>
          </Show>
        </div>
        <For
          each={[
            { label: '必須としているプラグイン', need: '必須' },
            { label: '任意で使用するプラグイン', need: '任意' },
          ]}
        >
          {(g) => {
            const ps = () => users(c().name).filter((u) => u.need === g.need)
            return (
              <section>
                <h4>{g.label}</h4>
                <For each={ps()} fallback={<p class={styles.none}>なし</p>}>
                  {(u) => (
                    <div class={styles.row}>
                      <div class={styles.what}>
                        <button
                          type="button"
                          class={styles.link}
                          data-tip={u.p.id}
                          onClick={() => setPicked(keyOf(u.p))}
                        >
                          {u.p.name}
                        </button>
                        <Show when={u.description}>
                          <span class={styles.use}>{u.description}</span>
                        </Show>
                      </div>
                    </div>
                  )}
                </For>
              </section>
            )
          }}
        </For>
      </>
    )
  }

  return (
    <DialogFrame label="プラグイン" overlayClass={styles.ov} class={styles.root} onClose={props.onClose}>
      <Show when={props.onClose}>
        <IconButton class={styles.x} label="閉じる" onClick={() => props.onClose?.()}>
          <Icon name="close" />
        </IconButton>
      </Show>
      <nav class={styles.side}>
        <h2>プラグイン</h2>
        <label class={styles.search}>
          <Icon name="search" size={14} withText />
          <input
            type="search"
            placeholder="検索"
            aria-label="プラグインと外部ツールを検索"
            value={query()}
            onInput={(e) => setQuery(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Escape' || !query()) return
              e.preventDefault()
              setQuery('')
            }}
          />
        </label>
        <ScrollArea class={styles.list} viewClass={styles.listView}>
          <Show when={props.report} fallback={<p class={styles.none}>読み込み中…</p>}>
            <For each={GROUPS}>
              {(g) => (
                <Show when={shown(g).length}>
                  {(n) =>
                    group(g.label, n(), () => (
                      <For each={shown(g)}>
                        {(p) => (
                          <button
                            type="button"
                            class={styles.item}
                            aria-current={current() === p ? 'true' : 'false'}
                            data-missing={p.state !== 'active'}
                            onClick={() => setPicked(keyOf(p))}
                          >
                            <span>{p.name}</span>
                            <Show when={p.problems.length}>
                              <i data-level={errors(p) ? 'error' : 'warning'}>{p.problems.length}</i>
                            </Show>
                          </button>
                        )}
                      </For>
                    ))
                  }
                </Show>
              )}
            </For>
            <Show when={shownCommands().length}>
              {group(TOOLS, shownCommands().length, () => (
                <For each={shownCommands()}>
                  {(c) => (
                    <button
                      type="button"
                      class={styles.item}
                      aria-current={current() === c ? 'true' : 'false'}
                      data-missing={!c.path}
                      onClick={() => setPicked(CMD + c.name)}
                    >
                      <span>{c.name}</span>
                      <Show when={!c.path}>
                        <i data-level={users(c.name).some((u) => u.need === '必須') ? 'error' : 'warning'}>未検出</i>
                      </Show>
                    </button>
                  )}
                </For>
              ))}
            </Show>
            <Show when={!GROUPS.some((g) => shown(g).length) && !shownCommands().length}>
              <p class={styles.none}>一致する項目がありません</p>
            </Show>
          </Show>
        </ScrollArea>
        <Show when={a().prepare}>
          <div class={styles.foot}>
            <Button
              class={styles.addButton}
              variant="primary"
              disabled={busy() !== undefined}
              onClick={() => setAdding(true)}
            >
              <Icon name="plus" size={14} withText />
              プラグインを追加
            </Button>
          </div>
        </Show>
      </nav>
      <ScrollArea class={styles.main} viewClass={styles.mainView}>
        <div class={styles.page}>
          <Show when={busy() || error() || info()}>
            <p class={styles.status} data-error={!!error()} role="status">
              {error() ?? (busy() ? `${busy()}…` : info())}
            </p>
          </Show>
          <Show when={props.report}>
            <Show when={key()} keyed>
              {(k) => (k.startsWith(CMD) ? command(latest(pickedCommand)) : detail(latest(pickedPlugin)))}
            </Show>
          </Show>
        </div>
      </ScrollArea>
      <Show when={adding()}>
        <PluginAddDialog
          onGithub={fromUrl}
          onZip={a().pickZip && (() => void fromZip())}
          onClose={() => setAdding(false)}
        />
      </Show>
      <Show when={prepared()} keyed>
        {(r) => <PluginInstallDialog prepared={r} onInstall={commit} onClose={cancel} />}
      </Show>
      <Show when={choosing()} keyed>
        {(c) => {
          const [tag, setTag] = createSignal(c.latest)
          return (
            <ConfirmDialog
              label="インストールするバージョン"
              title="インストールするバージョンを選択"
              onClose={() => setChoosing(undefined)}
              onEnter={() => choose(tag())}
              footer={
                <>
                  <Button variant="ghost" onClick={() => setChoosing(undefined)}>
                    キャンセル <Kbd>Esc</Kbd>
                  </Button>
                  <Button variant="primary" onClick={() => choose(tag())}>
                    インストール <Kbd>Enter</Kbd>
                  </Button>
                </>
              }
            >
              <p>ライブラリに記録されたバージョンと、最新のリリースが異なります。</p>
              <fieldset class={styles.versions}>
                <legend>インストールするバージョン</legend>
                <For
                  each={[
                    { value: c.latest, label: `最新のリリース（${c.latest}）` },
                    { value: c.p.tag!, label: `ライブラリに記録されたバージョン（${c.p.tag}）` },
                  ]}
                >
                  {(o) => (
                    <label>
                      <input type="radio" name="version" checked={tag() === o.value} onChange={() => setTag(o.value)} />
                      {o.label}
                    </label>
                  )}
                </For>
              </fieldset>
            </ConfirmDialog>
          )
        }}
      </Show>
    </DialogFrame>
  )
}
