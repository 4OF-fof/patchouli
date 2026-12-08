import { For, Show, createEffect, createSignal } from 'solid-js'
import { Presence } from '@patchouli/motion'
import { useBackend, usePlugins } from '../../app/services'
import type { AppSettings } from '../../backend/types'
import { createBusy, message } from '../../model/busy'
import { PERMISSION, SCRIPT_ACCESS, clashTarget, sourceLabel } from '../../plugins/labels'
import type { ConflictType, PluginReport, PluginStatus, Prepared, SettingValue } from '../../plugins/types'
import { Button, Dialog, Input } from '@patchouli/ui'
import { fromGithub, quiet } from './format'
import { Mark } from './Mark'
import styles from './state.module.css'

/** プラグインの一覧と詳細の page が使う、レポートと導入の流れ。 */
export function createPluginsState() {
  const backend = useBackend()
  const plugins = usePlugins()
  const a = backend.pluginActions ?? {}
  const { busy, error, setError, run: start } = createBusy()
  const [info, setInfo] = createSignal<string>()
  const [tick, setTick] = createSignal(0)
  const [report, setReport] = createSignal<PluginReport>()
  const [app, setApp] = createSignal<AppSettings>()
  const fail = (e: unknown) => setError(message(e))
  createEffect(
    () => [plugins.plugged(), tick()],
    () => {
      backend.plugins().then(setReport, fail)
      backend.appSettings?.get().then(setApp, fail)
    },
  )
  const refresh = () => setTick((n) => n + 1)

  /** changed が quiet のときは、読み込み直すあいだの表示を出さない */
  const run = (label: string, job: () => Promise<boolean | void>, changed: boolean | 'quiet' = true) =>
    start(label, async () => {
      setInfo(undefined)
      if ((await job()) === false) return
      if (changed) await plugins.reloadPlugins(changed === 'quiet')
      refresh()
    })
  /** 設定を保存する。入力中の欄を止めないよう、ほかの操作は止めない */
  const keep = async (job: () => Promise<void>) => {
    setError(undefined)
    try {
      await job()
      return true
    } catch (e) {
      fail(e)
      return false
    } finally {
      refresh()
    }
  }

  const byId = (id: string) =>
    report()?.plugins.find((p) => p.id === id && p.state === 'active') ?? report()?.plugins.find((p) => p.id === id)

  const [adding, setAdding] = createSignal(false)
  const [prepared, setPrepared] = createSignal<Prepared>()
  const [choosing, setChoosing] = createSignal<{ p: PluginStatus; latest: string }>()

  /** 取ってきて、権限などが増えていなければそのまま入れ、増えていれば確かめてもらう */
  const stage = async (job: () => Promise<Prepared>) => {
    const r = await job()
    if (!quiet(r)) {
      setPrepared(r)
      return false
    }
    await a.commit!(r.token)
    return true
  }
  const offer = (label: string, job: () => Promise<Prepared>) => void run(label, () => stage(job))
  const commit = () => {
    const r = prepared()
    if (!r) return
    setPrepared(undefined)
    void run(`${r.plugin.name} を${r.first ? 'インストール' : '更新'}しています`, () => a.commit!(r.token))
  }
  const cancel = () => {
    const r = prepared()
    setPrepared(undefined)
    if (r) void a.cancel?.(r.token)
  }
  const fromUrl = (url: string) => {
    setAdding(false)
    offer('プラグインを取得しています', () => a.prepare!({ github: url }))
  }
  const fromZip = async () => {
    setAdding(false)
    const local = await a.pickZip!()
    if (local) offer('プラグインを読み込んでいます', () => a.prepare!({ local }))
  }
  const update = (p: PluginStatus, tag?: string) =>
    offer(`${p.name} を取得しています`, () => a.prepareUpdate!(p.id, tag))
  /** 記録した版と最新の版が違えば、どちらを入れるか選んでもらう */
  const reinstall = (p: PluginStatus) => {
    if (!fromGithub(p) || !p.tag || !a.latest) return update(p, p.tag)
    return void run(`${p.name} を取得しています`, async () => {
      const tag = await a.latest!(p.id)
      if (tag === p.tag) return stage(() => a.prepareUpdate!(p.id, p.tag))
      setChoosing({ p, latest: tag })
      return false
    })
  }
  /** 最新のリリースを調べる。新しいものがあれば、レポートを読み直して更新のボタンを出す */
  const checkUpdate = (p: PluginStatus) =>
    void run(
      `${p.name} の更新を確認しています`,
      async () => {
        const tag = await a.latest!(p.id)
        if (tag === p.tag) setInfo(`「${p.name}」は最新のバージョンです（${tag}）`)
      },
      false,
    )
  const setEnabled = (p: PluginStatus, on: boolean) => void run('', () => a.setEnabled!(p.id, p.dev, on), 'quiet')
  const setSetting = (p: PluginStatus, key: string, v: SettingValue) => keep(() => a.setSetting!(p.id, key, v))
  const setChoice = (type: ConflictType, value: string, plugin?: string) =>
    void run('', () => a.setChoice!(type, value, plugin), 'quiet')
  const setCommandPath = async (name: string, path?: string) => {
    const s = backend.appSettings
    if (!s) return
    const now = app() ?? (await s.get())
    const { [name]: _, ...rest } = now.commandPaths
    await s.set({ ...now, commandPaths: path ? { ...rest, [name]: path } : rest })
  }
  const pickCommand = async (name: string) => {
    setError(undefined)
    try {
      const path = await backend.appSettings!.pickCommand(name)
      if (path) await run(`${name} の場所を変更しています`, () => setCommandPath(name, path))
    } catch (e) {
      fail(e)
    }
  }

  const dialogs = () => (
    <>
      <AddDialog
        open={adding()}
        onGithub={a.prepare && fromUrl}
        onZip={a.pickZip && (() => void fromZip())}
        onClose={() => setAdding(false)}
      />
      <Presence when={prepared()} keyed>
        {(r) => <InstallDialog prepared={r} onInstall={commit} onClose={cancel} />}
      </Presence>
      <Presence when={choosing()} keyed>
        {(c) => (
          <VersionDialog
            latest={c.latest}
            recorded={c.p.tag ?? ''}
            onChoose={(tag) => {
              setChoosing(undefined)
              update(c.p, tag)
            }}
            onClose={() => setChoosing(undefined)}
          />
        )}
      </Presence>
    </>
  )

  return {
    actions: a,
    report,
    app,
    busy,
    error,
    info,
    byId,
    run,
    canAdd: !!a.prepare,
    add: () => setAdding(true),
    update,
    reinstall,
    checkUpdate,
    setEnabled,
    setSetting,
    setChoice,
    setPrerelease: (p: PluginStatus, on: boolean) => keep(() => a.setPrerelease!(p.id, on)),
    remove: (p: PluginStatus) => void run(`${p.name} をアンインストールしています`, () => a.remove!(p.id)),
    pickCommand: backend.appSettings && pickCommand,
    resetCommand:
      backend.appSettings &&
      ((name: string) => void run(`${name} の場所を自動に戻しています`, () => setCommandPath(name))),
    dialogs,
  }
}

export type PluginsState = ReturnType<typeof createPluginsState>

function AddDialog(props: {
  open: boolean
  onGithub?: (url: string) => void
  onZip?: () => void
  onClose: () => void
}) {
  const [url, setUrl] = createSignal('')
  const go = () => {
    const u = url().trim()
    if (!u || !props.onGithub) return
    setUrl('')
    props.onGithub(u)
  }
  return (
    <Dialog
      open={props.open}
      onClose={props.onClose}
      title="プラグインを追加"
      description="GitHub リポジトリの URL を入力すると、最新リリースの ZIP ファイルを取得します"
      actions={
        <>
          <Button onClick={props.onClose}>キャンセル</Button>
          <Button variant="primary" disabled={!url().trim() || !props.onGithub} onClick={go}>
            取得
          </Button>
        </>
      }
    >
      <Input
        type="url"
        aria-label="GitHub リポジトリの URL"
        placeholder="https://github.com/owner/name"
        value={url()}
        onInput={setUrl}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.isComposing) return
          e.preventDefault()
          go()
        }}
      />
      <div class={styles.local}>
        <span>手元の ZIP ファイルからインストール</span>
        <Button size="sm" disabled={!props.onZip} onClick={() => props.onZip?.()}>
          ZIP ファイルを選択
        </Button>
      </div>
    </Dialog>
  )
}

function InstallDialog(props: { prepared: Prepared; onInstall: () => void; onClose: () => void }) {
  const p = () => props.prepared.plugin
  const added = () => props.prepared.added
  const rows = () => [
    ...added().permissions.map((x) => ({ label: PERMISSION[x] ?? x, text: '' })),
    ...added().fetch.map((h) => ({ label: `通信（${h}）`, text: '' })),
    ...(added().commands.length ? [{ label: '外部ツールの実行', text: added().commands.join('、') }] : []),
  ]
  const verb = () => (props.prepared.first ? 'インストール' : '更新')
  return (
    <Dialog
      open
      onClose={props.onClose}
      class={styles.install}
      title={
        props.prepared.first
          ? `「${p().name}」をインストールしますか？`
          : `「${p().name}」を ${p().version} に更新しますか？`
      }
      actions={
        <>
          <Button onClick={props.onClose}>キャンセル</Button>
          <Button variant="primary" onClick={props.onInstall}>
            {verb()}
          </Button>
        </>
      }
    >
      <Mark plugin={p()} class={styles.mark} size={16} />
      <dl class={styles.facts}>
        <dt>ID</dt>
        <dd>{p().id}</dd>
        <dt>バージョン</dt>
        <dd>{p().version}</dd>
        <Show when={p().source}>
          {(s) => (
            <>
              <dt>取得先</dt>
              <dd>
                {sourceLabel(s())}
                <Show when={p().tag}>{(t) => `（${t()}）`}</Show>
              </dd>
            </>
          )}
        </Show>
      </dl>
      <Show when={p().description}>
        <p class={styles.text}>{p().description}</p>
      </Show>
      <Show when={added().full}>
        <h3 class={styles.head}>
          {props.prepared.first ? SCRIPT_ACCESS.label : `新しく追加される${SCRIPT_ACCESS.label}`}
        </h3>
        <p class={styles.full}>{SCRIPT_ACCESS.text}</p>
        <ul class={styles.risks}>
          <For each={SCRIPT_ACCESS.can}>{(c) => <li data-full="true">{c}</li>}</For>
        </ul>
      </Show>
      <Show when={!added().full && !rows().length}>
        <p class={styles.text}>特別な権限は使用しません</p>
      </Show>
      <Show when={rows().length}>
        <h3 class={styles.head}>{props.prepared.first ? '使用する権限' : '新しく追加される権限'}</h3>
        <ul class={styles.risks}>
          <For each={rows()}>
            {(r) => (
              <li>
                <span>{r.label}</span>
                <Show when={r.text}>
                  <small>{r.text}</small>
                </Show>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={props.prepared.clashes.length}>
        <h3 class={styles.head}>ほかのプラグインと競合する項目</h3>
        <ul class={styles.risks}>
          <For each={props.prepared.clashes}>
            {(c) => (
              <li>
                <span>{clashTarget(c.type, c.value)}</span>
                <small>現在は「{c.with}」を使用中</small>
              </li>
            )}
          </For>
        </ul>
        <p class={styles.hint}>
          {verb()}後はこのプラグインを使用します。使用するプラグインは、詳細ページの「競合」で変更できます。
        </p>
      </Show>
    </Dialog>
  )
}

function VersionDialog(props: {
  latest: string
  recorded: string
  onChoose: (tag: string) => void
  onClose: () => void
}) {
  const [tag, setTag] = createSignal(props.latest)
  return (
    <Dialog
      open
      onClose={props.onClose}
      title="インストールするバージョンを選択"
      description="ライブラリに記録されたバージョンと最新リリースが異なります"
      actions={
        <>
          <Button onClick={props.onClose}>キャンセル</Button>
          <Button variant="primary" onClick={() => props.onChoose(tag())}>
            インストール
          </Button>
        </>
      }
    >
      <fieldset class={styles.versions}>
        <legend class={styles.legend}>インストールするバージョン</legend>
        <For
          each={[
            { value: props.latest, label: `最新リリース（${props.latest}）` },
            { value: props.recorded, label: `ライブラリに記録されたバージョン（${props.recorded}）` },
          ]}
        >
          {(o) => (
            <label class={styles.version}>
              <input type="radio" name="version" checked={tag() === o.value} onChange={() => setTag(o.value)} />
              {o.label}
            </label>
          )}
        </For>
      </fieldset>
    </Dialog>
  )
}
