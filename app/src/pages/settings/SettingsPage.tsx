import { type Component, For, type Signal, Show, createEffect, createMemo, createSignal, onSettled } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { version } from '../../../package.json'
import { reload } from '../../app/plugins'
import { useBackend, useLibrary, usePlugins, useShell } from '../../app/services'
import type {
  AppSettings,
  AutoTag,
  AutoTagProgress,
  CacheKind,
  CacheUsage,
  Developer,
  RemoteActions,
  RemoteStatus,
  TagSuggest,
  UnusedPlugin,
} from '../../backend/types'
import { createBusy, message } from '../../model/busy'
import { schemes, setSchemes } from '../../model/colorScheme'
import { prefs, screenStart, setPrefs, themeOf } from '../../model/prefs'
import { PageBar } from '../../shell/band/PageBar'
import { Button } from '../../ui/Button/Button'
import { type ChoiceOption, Segmented } from '../../ui/Choice/Segmented'
import { Select } from '../../ui/Choice/Select'
import { Switch } from '../../ui/Choice/Switch'
import { Input } from '../../ui/Input/Input'
import { Tabs } from '../collection/Tabs'
import type { SettingsView } from '.'
import { type Notices, NoticesView } from './Notices'
import {
  AppClientSetting,
  CliAccessSetting,
  CliLibrarySetting,
  CliPathSetting,
  ExtensionSetting,
  type RemoteSettingsProps,
  SkillSetting,
} from './RemoteSettings'
import { Heading, Row } from './Row'
import { SchemeEditor } from './SchemeEditor'
import styles from './SettingsPage.module.css'

type Tab = 'general' | 'view' | 'colors' | 'note' | 'library' | 'ai' | 'connectors' | 'developer' | 'about'

const TABS: { key: Tab; label: string }[] = [
  { key: 'general', label: '一般' },
  { key: 'view', label: '表示' },
  { key: 'colors', label: '配色' },
  { key: 'note', label: 'ノート' },
  { key: 'library', label: 'ライブラリ' },
  { key: 'ai', label: 'AI 機能' },
  { key: 'connectors', label: 'コネクタ' },
  { key: 'developer', label: '開発者モード' },
  { key: 'about', label: '情報' },
]

interface Entry {
  tab: Tab
  /** タブの中の小見出し。続く項目が同じ小見出しなら、まとめて 1 つの下に並べる */
  group?: string
  /** 検索で当てる言葉。項目の名前と説明を並べる */
  words: string
  body: () => JSX.Element
}

const grouped = (group: string, list: Entry[]) => list.map((e) => ({ ...e, group }))

const bytesLabel = (n: number) => {
  const units = ['B', 'KB', 'MB', 'GB']
  let i = 0
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024
    i++
  }
  return `${i === 0 ? n : n.toFixed(1)} ${units[i]}`
}

const CACHES: { kind: CacheKind; label: string }[] = [
  { kind: 'library', label: 'インデックス' },
  { kind: 'thumbs', label: 'サムネイル' },
  { kind: 'all', label: 'すべて' },
]

const SUGGEST: { value: TagSuggest; label: string; help: string }[] = [
  {
    value: 'auto',
    label: '自動で適用',
    help: '選択済みの候補をそのまま付けます。選択済みの候補がない項目には何も付けません',
  },
  { value: 'confirm', label: '確認してから適用', help: '候補を分類の確認に表示し、承認したタグを付けます' },
  { value: 'off', label: '無効', help: 'タグの候補を作成しません' },
]

const PLACES = {
  dir: { key: 'pluginDirs', label: '開発用プラグインのフォルダ', noun: 'フォルダ' },
  repo: { key: 'repos', label: 'プラグインのリポジトリ', noun: 'リポジトリ' },
} as const

const LAST = 'last'

/** 画面まわりの設定 1 つ。どれも 2〜4 個なので並べて出す */
const choice = <T extends string>(label: string, value: T, set: (v: T) => void, options: ChoiceOption<T>[]) => (
  <Segmented label={label} options={options} value={value} onChange={set} />
)

const toggle = (key: 'hoverPreview' | 'hoverSound', label: string) => (
  <Switch label={label} checked={prefs()[key]} onChange={(on) => setPrefs({ [key]: on })} />
)

const viewEntries = (): Entry[] => [
  {
    tab: 'view',
    words: 'テーマ システムに合わせる ライト ダーク',
    body: () => (
      <Row name="テーマ">
        {choice('テーマ', prefs().theme, (theme) => setPrefs({ theme }), [
          { value: 'system', label: 'システムに合わせる' },
          { value: 'light', label: 'ライト' },
          { value: 'dark', label: 'ダーク' },
        ])}
      </Row>
    ),
  },
  {
    tab: 'view',
    words: '一覧の並び順 更新順 名前順 種類順',
    body: () => (
      <Row name="一覧の並び順">
        {choice('一覧の並び順', prefs().sort, (sort) => setPrefs({ sort }), [
          { value: 'moved', label: '更新順' },
          { value: 'name', label: '名前順' },
          { value: 'kind', label: '種類順' },
        ])}
      </Row>
    ),
  },
  {
    tab: 'view',
    words: 'ホバー再生 動画 音声 サムネイル カーソル ホバー再生の音声',
    body: () => (
      <>
        <Row name="ホバー再生" help="動画や音声のサムネイルにカーソルを合わせると再生します">
          {toggle('hoverPreview', 'ホバー再生')}
        </Row>
        <Show when={prefs().hoverPreview}>
          <Row sub name="ホバー再生の音声" help="ホバー再生時に音声を出力します">
            {toggle('hoverSound', 'ホバー再生の音声')}
          </Row>
        </Show>
      </>
    ),
  },
]

const progressLabel = (p: AutoTagProgress) => `${p.file}: ${Math.floor((p.done / p.total) * 100)}%`

// 開いているタブと検索語。画面を作り直しても戻らないよう、View ごとに持つ
const kept = new WeakMap<SettingsView, { tab: Signal<Tab>; query: Signal<string> }>()
const keptOf = (v: SettingsView) => {
  const k = kept.get(v) ?? { tab: createSignal<Tab>('general'), query: createSignal('') }
  kept.set(v, k)
  return k
}

/** 設定。カテゴリをタブで切り替え、検索するとすべてのカテゴリから当たった項目を出す。 */
export function SettingsPage(props: { view: SettingsView }) {
  const backend = useBackend()
  const shell = useShell()
  const { screens, pinnedProjects, pinnedTags } = useLibrary()
  const plugins = usePlugins()
  const { busy, error, setError, run } = createBusy()
  const [done, setDone] = createSignal<string>()
  let panel: HTMLDivElement | undefined
  const {
    tab: [tab, setTab],
    query: [query, setQuery],
  } = keptOf(props.view)

  const [app, setApp] = createSignal<AppSettings>()
  const [startup, setStartup] = createSignal<boolean>()
  const [autoTag, setAutoTag] = createSignal<AutoTag>()
  const [progress, setProgress] = createSignal<AutoTagProgress>()
  const [usage, setUsage] = createSignal<CacheUsage>()
  const [unused, setUnused] = createSignal<UnusedPlugin[]>()
  const [developer, setDeveloper] = createSignal<Developer>()
  const [remote, setRemote] = createSignal<RemoteStatus>()
  const [notices, setNotices] = createSignal<Notices>()

  const fail = (e: unknown) => setError(message(e))
  const loadApp = async () => backend.appSettings && setApp(await backend.appSettings.get())
  const loadStartup = async () => backend.startup && setStartup(await backend.startup.get())
  const loadAutoTag = async () => backend.autoTag && setAutoTag(await backend.autoTag.get())
  const loadUsage = async () => backend.tidy && setUsage(await backend.tidy.usage())
  const loadUnused = async () => backend.tidy && setUnused(await backend.tidy.unusedPlugins())
  const loadDeveloper = async () => backend.developer && setDeveloper(await backend.developer.get())
  const loadRemote = async () => backend.remote && setRemote(await backend.remote.status())
  onSettled(() => {
    for (const load of [loadApp, loadStartup, loadAutoTag, loadUsage, loadUnused, loadDeveloper, loadRemote])
      load().catch(fail)
  })
  onSettled(() => backend.autoTag?.onProgress(setProgress))
  onSettled(() => backend.remote?.onAskClosed(() => void loadRemote().catch(fail)))

  const setAppPart = (patch: Partial<AppSettings>, label: string) => {
    const a = app()
    const s = backend.appSettings
    if (!a || !s) return
    void run(label, async () => {
      await s.set({ ...a, ...patch })
      await loadApp()
      if (patch.thumbSize && patch.thumbSize !== a.thumbSize) reload()
    })
  }

  // 起動時に出す行き先。ピン留めを外した行き先は選択肢にないので、既定の行き先として出す
  const startOptions = () => [
    { value: LAST, label: '前回の状態' },
    { value: 'all', label: 'すべて（既定）' },
    { value: 'projects', label: 'プロジェクト一覧' },
    { value: 'tags', label: 'タグ一覧' },
    ...screens()
      .filter((s) => s.app)
      .map((s) => ({ value: screenStart(s.plugin, s.id), label: s.label })),
    ...pinnedProjects().map((name) => ({ value: `project:${name}`, label: `プロジェクト：${name}` })),
    ...pinnedTags().map((tag) => ({ value: `tag:${tag}`, label: `タグ：${tag}` })),
  ]
  const startKey = () => {
    const p = prefs().start
    return startOptions().some((o) => o.value === p) ? p : 'all'
  }

  const remotePart = (actions: RemoteActions, Part: Component<RemoteSettingsProps>, first?: boolean) => () => (
    <Show when={remote()} fallback={first && <p class={styles.loading}>読み込み中…</p>}>
      {(s) => (
        <Part
          status={s()}
          actions={actions}
          busy={busy() !== undefined}
          run={run}
          onChanged={async () => void (await loadRemote())}
        />
      )}
    </Show>
  )
  const connectors = (actions: RemoteActions): Entry[] => [
    ...grouped('CLI', [
      {
        tab: 'connectors',
        words: 'CLI コマンド PATH に登録 解除 ターミナル',
        body: remotePart(actions, CliPathSetting, true),
      },
      {
        tab: 'connectors',
        words: `CLI 既定のライブラリ --library ${(remote()?.libraries ?? []).map((l) => l.name).join(' ')}`,
        body: remotePart(actions, CliLibrarySetting),
      },
      {
        tab: 'connectors',
        words: 'CLI skill SKILL.md AI エージェント インストール 更新 削除 フォルダを選択',
        body: remotePart(actions, SkillSetting),
      },
      { tab: 'connectors', words: 'CLI 接続の許可 権限 拒否 削除', body: remotePart(actions, CliAccessSetting) },
    ]),
    ...grouped('外部アプリ', [
      {
        tab: 'connectors',
        words: '外部アプリ ブラウザの拡張機能 Native Messaging ID ホスト名',
        body: remotePart(actions, ExtensionSetting),
      },
      {
        tab: 'connectors',
        words: `外部アプリ 接続したアプリ 権限 許可 拒否 削除 ${(remote()?.clients ?? []).map((c) => c.name).join(' ')}`,
        body: remotePart(actions, AppClientSetting),
      },
    ]),
  ]

  const unusedBytes = () => (unused() ?? []).reduce((n, p) => n + p.bytes, 0)
  const sizeOf = (u: CacheUsage, kind: CacheKind) =>
    kind === 'library' ? u.library : kind === 'thumbs' ? u.thumbs : u.library + u.thumbs + unusedBytes()
  const cache = (c: (typeof CACHES)[number]) => (
    <Row
      name={`${c.label}のキャッシュ`}
      help={`${usage() ? bytesLabel(sizeOf(usage()!, c.kind)) : '…'}（削除すると、画面を再読み込みします）`}
    >
      <Button
        size="sm"
        variant={c.kind === 'all' ? 'danger' : 'outline'}
        disabled={busy() !== undefined}
        onClick={() =>
          void run(`${c.label}のキャッシュを削除しています`, async () => {
            await backend.tidy!.clear(c.kind)
            reload()
          })
        }
      >
        {c.kind === 'all' ? 'すべて削除' : '削除'}
      </Button>
    </Row>
  )

  const [switching, setSwitching] = createSignal(false)
  const downloading = () => switching() || !!autoTag()?.downloading
  const changeAutoTag = async (on: boolean) => {
    setSwitching(true)
    setError(undefined)
    try {
      await backend.autoTag!.set(on)
    } catch (e) {
      fail(e)
    } finally {
      setSwitching(false)
      setProgress(undefined)
      await loadAutoTag().catch(fail)
    }
  }
  const aiSettings = () => (
    <Show when={autoTag()} fallback={<p class={styles.loading}>読み込み中…</p>}>
      {(a) => (
        <>
          <Row
            name="AI 機能を有効化"
            help={
              a().installed
                ? '自動分類と AI 検索に使用します'
                : `自動分類と AI 検索に使用します。有効にすると、モデル（${bytesLabel(a().need)}）をダウンロードします`
            }
          >
            <Switch
              label="AI 機能を有効化"
              checked={a().enabled || downloading()}
              disabled={downloading()}
              onChange={(on) => void changeAutoTag(on)}
            />
          </Row>
          <Show when={a().gpus}>
            {(g) => (
              <Row sub name="実行環境" help={g().length ? `GPU: ${g().join('、')}` : 'CPU（GPU が見つからないため）'} />
            )}
          </Show>
          <Show when={downloading() && !a().installed}>
            <Row sub name="ダウンロード中" help={progress() ? progressLabel(progress()!) : '…'}>
              <Button size="sm" onClick={() => void backend.autoTag!.cancelDownload()}>
                キャンセル
              </Button>
            </Row>
          </Show>
          <Show when={a().enabled && a().installed && !downloading()}>
            <Row name="自動分類" help={SUGGEST.find((s) => s.value === a().suggest)?.help}>
              <Segmented
                label="自動分類"
                options={SUGGEST.map(({ value, label }) => ({ value, label }))}
                value={a().suggest}
                onChange={(mode) =>
                  void run('自動分類を切り替えています', async () => {
                    await backend.autoTag!.setSuggest(mode)
                    await loadAutoTag()
                  })
                }
              />
            </Row>
            <Row name="AI 検索" help="検索バーの先頭に「?」を入力すると、内容で検索できます">
              <Switch
                label="AI 検索"
                checked={a().search}
                onChange={(on) =>
                  void run('AI 検索を切り替えています', async () => {
                    await backend.autoTag!.setSearch(on)
                    await loadAutoTag()
                  })
                }
              />
            </Row>
          </Show>
        </>
      )}
    </Show>
  )

  const addPath = async (d: Developer, kind: 'dir' | 'repo') => {
    const { key, noun } = PLACES[kind]
    setError(undefined)
    try {
      const p = await backend.developer!.pick(kind)
      if (p && !d[key].includes(p))
        await run(`${noun}を追加しています`, () => changeDeveloper({ ...d, [key]: [...d[key], p] }))
    } catch (e) {
      fail(e)
    }
  }
  const changeDeveloper = async (d: Developer) => {
    await backend.developer!.set(d)
    setDeveloper(d)
    await plugins.reloadPlugins()
  }
  const developerSettings = () => (
    <Show when={developer()} fallback={<p class={styles.loading}>読み込み中…</p>}>
      {(d) => (
        <>
          <Row name="開発者モードを有効化">
            <Switch
              label="開発者モードを有効化"
              checked={d().enabled}
              disabled={busy() !== undefined}
              onChange={(on) =>
                void run(on ? '開発者モードを有効にしています' : '開発者モードを無効にしています', () =>
                  changeDeveloper({ ...d(), enabled: on }),
                )
              }
            />
          </Row>
          <Show when={d().enabled}>
            <Row name="プラグインを再読み込み">
              <Button size="sm" disabled={busy() !== undefined} onClick={() => void plugins.reloadPlugins()}>
                再読み込み
              </Button>
            </Row>
          </Show>
          <For each={['dir', 'repo'] as const}>
            {(kind) => (
              <>
                <Heading>{PLACES[kind].label}</Heading>
                <For each={d()[PLACES[kind].key]} fallback={<Row name={`${PLACES[kind].noun}が登録されていません`} />}>
                  {(p) => (
                    <Row name={<span class={styles.path}>{p}</span>}>
                      <Button
                        size="sm"
                        variant="quiet"
                        disabled={busy() !== undefined}
                        onClick={() =>
                          void run(`${PLACES[kind].noun}を削除しています`, () =>
                            changeDeveloper({
                              ...d(),
                              [PLACES[kind].key]: d()[PLACES[kind].key].filter((x) => x !== p),
                            }),
                          )
                        }
                      >
                        削除
                      </Button>
                    </Row>
                  )}
                </For>
                <div class={styles.add}>
                  <Button
                    size="sm"
                    variant="quiet"
                    icon="plus"
                    disabled={busy() !== undefined}
                    onClick={() => void addPath(d(), kind)}
                  >
                    {PLACES[kind].noun}を追加
                  </Button>
                </div>
              </>
            )}
          </For>
        </>
      )}
    </Show>
  )

  const general = (): Entry[] => [
    ...grouped('起動', [
      {
        tab: 'general',
        words: '起動時に開くアプリ 前回の状態 すべて プロジェクト一覧 タグ一覧 ピン留め',
        body: () => (
          <Row
            name="起動時に開くアプリ"
            help="サイドバーのアプリとピン留めから選択します。「前回の状態」では、前回表示していたタブ・アプリ・ピン留めのいずれかを開きます"
          >
            <Select
              label="起動時に開くアプリ"
              options={startOptions()}
              value={startKey()}
              onChange={(start) => setPrefs({ start })}
            />
          </Row>
        ),
      },
      ...(backend.appSettings
        ? [
            {
              tab: 'general' as const,
              words: 'ウィンドウを閉じたとき タスクトレイに残す 終了 常駐',
              body: () => (
                <Show when={app()}>
                  {(a) => (
                    <Row name="ウィンドウを閉じたとき">
                      <Segmented
                        label="ウィンドウを閉じたとき"
                        options={[
                          { value: 'tray', label: 'タスクトレイに残す' },
                          { value: 'quit', label: '終了' },
                        ]}
                        value={a().closeToTray ? 'tray' : 'quit'}
                        onChange={(v) =>
                          setAppPart({ closeToTray: v === 'tray' }, 'ウィンドウを閉じたときの動作を変更しています')
                        }
                      />
                    </Row>
                  )}
                </Show>
              ),
            },
          ]
        : []),
      ...(backend.startup
        ? [
            {
              tab: 'general' as const,
              words: 'スタートアップで起動 ログイン 自動起動 タスクトレイ 常駐',
              body: () => (
                <Show when={startup() !== undefined}>
                  <Row
                    name="スタートアップで起動"
                    help="ログイン時に、ウィンドウを開かずにタスクトレイに常駐して起動します"
                  >
                    <Switch
                      label="スタートアップで起動"
                      checked={startup() ?? false}
                      disabled={busy() !== undefined}
                      onChange={(on) =>
                        void run('スタートアップの設定を変更しています', async () => {
                          await backend.startup!.set(on)
                          await loadStartup()
                        })
                      }
                    />
                  </Row>
                </Show>
              ),
            },
          ]
        : []),
    ]),
    ...grouped('操作', [
      {
        tab: 'general',
        words: '前後の項目への移動 端で停止 ループ 素材の詳細',
        body: () => (
          <Row name="前後の項目への移動" help="素材の詳細で前後の項目に移動するときの、一覧の端での動作です">
            <Segmented
              label="前後の項目への移動"
              options={[
                { value: 'stop', label: '端で停止' },
                { value: 'wrap', label: 'ループ' },
              ]}
              value={prefs().wrap ? 'wrap' : 'stop'}
              onChange={(v) => setPrefs({ wrap: v === 'wrap' })}
            />
          </Row>
        ),
      },
      {
        tab: 'general',
        words: 'リンクの開き方 重ねて表示 現在のタブ 新しいタブ URL を既定のアプリで開く 内蔵ブラウザ',
        body: () => (
          <>
            <Row
              name="リンクの開き方"
              help="ノート内のリンクを Ctrl クリックしたときと、URL を開いたときの動作です。中クリックでは常に新しいタブで開きます"
            >
              {choice('リンクの開き方', prefs().openLink, (openLink) => setPrefs({ openLink }), [
                { value: 'peek', label: '重ねて表示' },
                { value: 'here', label: '現在のタブ' },
                { value: 'tab', label: '新しいタブ' },
              ])}
            </Row>
            <Show when={app()}>
              {(a) => (
                <Row sub name="URL を既定のアプリで開く" help="オフのときは内蔵ブラウザで開きます">
                  <Switch
                    label="URL を既定のアプリで開く"
                    checked={a().linkOpen === 'default'}
                    onChange={(on) =>
                      setAppPart({ linkOpen: on ? 'default' : 'builtin' }, 'URL の開き方を変更しています')
                    }
                  />
                </Row>
              )}
            </Show>
          </>
        ),
      },
    ]),
  ]

  const library = (): Entry[] => [
    ...(shell.location || shell.switchLibrary
      ? [
          {
            tab: 'library' as const,
            words: '現在のライブラリ ライブラリを切り替え 場所',
            body: () => (
              <Row name="現在のライブラリ" help={<span class={styles.path}>{shell.location ?? '未選択'}</span>}>
                <Show when={shell.switchLibrary}>
                  {(go) => (
                    <Button size="sm" onClick={() => go()()}>
                      切り替え
                    </Button>
                  )}
                </Show>
              </Row>
            ),
          },
        ]
      : []),
    ...(shell.renameLibrary && shell.libraryName
      ? [
          {
            tab: 'library' as const,
            words: 'ライブラリの名前 CLI 外部アプリ 指定',
            body: () => {
              const name = shell.libraryName!
              const [text, setText] = createSignal(name())
              const commit = () => {
                const next = text().trim()
                if (!next || next === name()) {
                  setText(name())
                  return
                }
                void run('ライブラリの名前を変更しています', () => shell.renameLibrary!(next))
              }
              return (
                <Row name="ライブラリの名前" help="CLI や外部アプリから、このライブラリを指定するときに使います">
                  <Input aria-label="ライブラリの名前" value={text()} onInput={setText} onChange={commit} />
                </Row>
              )
            },
          },
        ]
      : []),
    ...(backend.appSettings
      ? [
          {
            tab: 'library' as const,
            words: 'ファイルの取り込み方法 コピー 移動 取り込み',
            body: () => (
              <Show when={app()}>
                {(a) => (
                  <Row
                    name="ファイルの取り込み方法"
                    help={
                      a().importMode === 'move'
                        ? 'ライブラリの外からドロップしたファイルを、ライブラリへ移動します。元の場所には残りません'
                        : 'ライブラリの外からドロップしたファイルを、ライブラリへコピーします'
                    }
                  >
                    <Segmented
                      label="ファイルの取り込み方法"
                      options={[
                        { value: 'copy', label: 'コピー' },
                        { value: 'move', label: '移動' },
                      ]}
                      value={a().importMode}
                      onChange={(v) => setAppPart({ importMode: v }, '取り込み方法を変更しています')}
                    />
                  </Row>
                )}
              </Show>
            ),
          },
          ...grouped('音声', [
            {
              tab: 'library',
              words: '音声 波形の作成時間の上限 秒',
              body: () => (
                <Show when={app()}>
                  {(a) => {
                    const [text, setText] = createSignal(String(a().waveLimit))
                    const commit = () => {
                      const n = Number(text())
                      if (Number.isFinite(n) && n >= 0 && Math.round(n) !== a().waveLimit)
                        setAppPart({ waveLimit: Math.round(n) }, '波形の作成時間の上限を変更しています')
                      else setText(String(a().waveLimit))
                    }
                    return (
                      <Row name="波形の作成時間の上限（秒）" help="0 にすると、上限なしで最後まで作成します">
                        <Input
                          class={styles.number}
                          aria-label="波形の作成時間の上限（秒）"
                          type="number"
                          min={0}
                          step={1}
                          value={text()}
                          onInput={setText}
                          onChange={commit}
                        />
                      </Row>
                    )
                  }}
                </Show>
              ),
            },
            {
              tab: 'library',
              words: '音声 サムネイル ジャケットとして適用 タグ 埋め込み',
              body: () => (
                <Show when={app()}>
                  {(a) => (
                    <Row
                      name="ジャケットとして適用"
                      help="音声のサムネイルを変更すると、ジャケットにも適用します。MP3・FLAC はファイルのタグに画像を書き込みます"
                    >
                      <Switch
                        label="ジャケットとして適用"
                        checked={a().thumbAsJacket}
                        onChange={(on) => setAppPart({ thumbAsJacket: on }, 'ジャケットの適用設定を変更しています')}
                      />
                    </Row>
                  )}
                </Show>
              ),
            },
          ]),
        ]
      : []),
    ...grouped('ストレージ', [
      ...(backend.appSettings
        ? [
            {
              tab: 'library' as const,
              words: 'ストレージ サムネイルの画質 標準 高精細 再作成',
              body: () => (
                <Show when={app()}>
                  {(a) => (
                    <Row
                      name="サムネイルの画質"
                      help="変更すると、画面を再読み込みしてサムネイルを再作成します。高精細ではキャッシュの容量が約 4 倍になります"
                    >
                      <Segmented
                        label="サムネイルの画質"
                        options={[
                          { value: 'standard', label: '標準' },
                          { value: 'large', label: '高精細' },
                        ]}
                        value={a().thumbSize}
                        onChange={(v) => setAppPart({ thumbSize: v }, 'サムネイルを再作成しています')}
                      />
                    </Row>
                  )}
                </Show>
              ),
            },
          ]
        : []),
      ...(backend.tidy
        ? [
            {
              tab: 'library' as const,
              words: 'ストレージ キャッシュ インデックス サムネイル 削除',
              body: () => <For each={CACHES.filter((c) => c.kind !== 'all')}>{cache}</For>,
            },
            {
              tab: 'library' as const,
              words: `ストレージ 未使用のプラグイン 削除 ${(unused() ?? []).map((p) => p.name).join(' ')}`,
              body: () => (
                <Row
                  name="未使用のプラグイン"
                  help={
                    unused()
                      ? unused()!.length
                        ? `${unused()!
                            .map((p) => p.name)
                            .join('、')}・${bytesLabel(unusedBytes())}`
                        : 'なし'
                      : '…'
                  }
                >
                  <Button
                    size="sm"
                    disabled={busy() !== undefined || !unused()?.length}
                    onClick={() =>
                      void run('未使用のプラグインを削除しています', async () => {
                        await backend.tidy!.removeUnusedPlugins()
                        await Promise.all([loadUnused(), loadUsage()])
                      })
                    }
                  >
                    削除
                  </Button>
                </Row>
              ),
            },
            {
              tab: 'library' as const,
              words: 'ストレージ キャッシュ すべて 削除',
              body: () => <For each={CACHES.filter((c) => c.kind === 'all')}>{cache}</For>,
            },
          ]
        : []),
    ]),
  ]

  const entries = (): Entry[] => [
    ...general(),
    ...viewEntries(),
    {
      tab: 'colors',
      words: '配色 カラースキーマ 色 新規作成 複製 読み込み 書き出し JSON',
      body: () => (
        <SchemeEditor
          schemes={schemes()}
          value={prefs().scheme}
          theme={themeOf(prefs())}
          onSelect={(scheme) => setPrefs({ scheme })}
          onSchemesChange={setSchemes}
          onExport={backend.exportFile}
          onMessage={(m) => {
            setError(m.error)
            setDone(m.done)
          }}
        />
      ),
    },
    {
      tab: 'note',
      words: '本文の文字サイズ 小 中 大',
      body: () => (
        <Row name="本文の文字サイズ">
          {choice('本文の文字サイズ', prefs().noteFont, (noteFont) => setPrefs({ noteFont }), [
            { value: 'S', label: '小' },
            { value: 'M', label: '中' },
            { value: 'L', label: '大' },
          ])}
        </Row>
      ),
    },
    {
      tab: 'note',
      words: '本文の幅 狭い 標準 広い',
      body: () => (
        <Row name="本文の幅">
          {choice('本文の幅', prefs().noteWidth, (noteWidth) => setPrefs({ noteWidth }), [
            { value: 'narrow', label: '狭い' },
            { value: 'normal', label: '標準' },
            { value: 'wide', label: '広い' },
          ])}
        </Row>
      ),
    },
    ...grouped(
      'エクスポート',
      backend.appSettings && backend.exportItems
        ? [
            {
              tab: 'note',
              words: 'エクスポート 書き出し リンクしている素材を含める assets',
              body: () => (
                <Show when={app()}>
                  {(a) => (
                    <Row
                      name="リンクしている素材を含める"
                      help="ノートをエクスポートするとき、リンクしている素材を「ノート名_assets」フォルダにまとめ、本文のリンクをそのフォルダへの相対パスにします"
                    >
                      <Switch
                        label="リンクしている素材を含める"
                        checked={a().exportNoteAssets}
                        onChange={(on) => setAppPart({ exportNoteAssets: on }, 'エクスポートの設定を変更しています')}
                      />
                    </Row>
                  )}
                </Show>
              ),
            },
            {
              tab: 'note',
              words: 'エクスポート 書き出し リンクしているノートを含める assets',
              body: () => (
                <Show when={app()}>
                  {(a) => (
                    <Row
                      name="リンクしているノートを含める"
                      help="ノートをエクスポートするとき、リンクしているノートも「ノート名_assets」フォルダにまとめます"
                    >
                      <Switch
                        label="リンクしているノートを含める"
                        checked={a().exportLinkedNotes}
                        onChange={(on) => setAppPart({ exportLinkedNotes: on }, 'エクスポートの設定を変更しています')}
                      />
                    </Row>
                  )}
                </Show>
              ),
            },
          ]
        : [],
    ),
    ...library(),
    ...(backend.autoTag
      ? [
          {
            tab: 'ai' as const,
            words: 'AI 機能を有効化 自動分類 AI 検索 タグ 候補 モデル 実行環境 GPU',
            body: aiSettings,
          },
        ]
      : []),
    ...(backend.remote ? connectors(backend.remote) : []),
    ...(backend.developer
      ? [
          {
            tab: 'developer' as const,
            words: '開発者モードを有効化 開発用プラグインのフォルダ プラグインのリポジトリ 再読み込み',
            body: developerSettings,
          },
        ]
      : []),
    ...grouped('Patchouli', [
      {
        tab: 'about',
        words: 'Patchouli バージョン',
        body: () => <Row name="バージョン" help={version} />,
      },
      {
        tab: 'about',
        words: '権利表示 ライセンス 使用しているソフトウェア',
        body: () => <NoticesView notices={notices()} />,
      },
    ]),
  ]

  const all = createMemo(entries)
  const words = () =>
    query()
      .toLowerCase()
      .split(/\s+/)
      .filter((w) => w)
  const searching = () => words().length > 0
  const hits = createMemo(() => {
    const ws = words()
    return all().filter((e) => {
      const t = `${TABS.find((x) => x.key === e.tab)?.label} ${e.group ?? ''} ${e.words}`.toLowerCase()
      return ws.every((w) => t.includes(w))
    })
  })
  const tabs = () => TABS.filter((t) => all().some((e) => e.tab === t.key))
  const shown = () =>
    searching() ? tabs().filter((t) => hits().some((e) => e.tab === t.key)) : tabs().filter((t) => t.key === tab())
  const groupsOf = (t: Tab) => {
    const out: { name?: string; entries: Entry[] }[] = []
    for (const e of hits()) {
      if (e.tab !== t) continue
      const last = out.at(-1)
      if (last && last.name === e.group) last.entries.push(e)
      else out.push({ name: e.group, entries: [e] })
    }
    return out
  }
  createEffect(
    () => shown().some((t) => t.key === 'about') && !notices(),
    (load) => {
      if (load) void import('../../notices/third-party.json').then((m) => setNotices(m.default), fail)
    },
  )

  return (
    <div class={styles.root}>
      <PageBar>
        <Input
          class={styles.search}
          icon="search"
          type="search"
          aria-label="設定を検索"
          placeholder="設定を検索"
          value={query()}
          onInput={setQuery}
          onKeyDown={(e) => {
            if (e.key !== 'Escape' || !query()) return
            e.preventDefault()
            setQuery('')
          }}
        />
      </PageBar>
      <Tabs
        class={styles.tabs}
        label="設定のカテゴリ"
        tabs={tabs().map((t) => ({ key: t.key, label: t.label }))}
        value={searching() ? '' : tab()}
        onChange={(k) => {
          setQuery('')
          setTab(TABS.find((t) => t.key === k)?.key ?? 'general')
        }}
        panel={() => panel}
      />
      <div class={styles.main}>
        <div
          ref={panel}
          class={styles.content}
          role="tabpanel"
          aria-label={searching() ? '検索結果' : TABS.find((t) => t.key === tab())?.label}
        >
          <Show when={busy() || error() || done()}>
            <p class={styles.status} data-error={!!error()} role="status">
              {error() ?? (busy() ? `${busy()}…` : done())}
            </p>
          </Show>
          <For each={shown()} fallback={<p class={styles.none}>一致する設定がありません</p>}>
            {(t) => (
              <section class={styles.section}>
                <Show when={searching()}>
                  <h2 class={styles.tabHead}>{t.label}</h2>
                </Show>
                <For each={groupsOf(t.key)}>
                  {(g) => (
                    <>
                      <Show when={g.name}>
                        <Heading>{g.name}</Heading>
                      </Show>
                      <For each={g.entries}>{(e) => e.body()}</For>
                    </>
                  )}
                </For>
              </section>
            )}
          </For>
        </div>
      </div>
    </div>
  )
}
