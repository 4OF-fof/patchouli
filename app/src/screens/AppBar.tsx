import {
  type Accessor,
  Loading,
  Show,
  createContext,
  createEffect,
  createMemo,
  createSignal,
  latest,
  omit,
  refresh,
  useContext,
} from 'solid-js'
import type { JSX } from '@solidjs/web'
import { version } from '../../package.json'
import type {
  AppSettingsActions,
  AutoTagActions,
  AutoTagProgress,
  Developer,
  DeveloperActions,
  LibraryActions,
  RemoteActions,
  StartupActions,
  TidyActions,
} from '../backend/types'
import { LibrariesDialog } from '../components/dialog/LibrariesDialog/LibrariesDialog'
import { PluginsDialog } from '../components/dialog/PluginsDialog/PluginsDialog'
import { SettingsDialog } from '../components/dialog/SettingsDialog/SettingsDialog'
import { schemes, setSchemes } from '../model/colorScheme'
import { prefs, setPrefs } from '../model/prefs'
import { builtinReport } from '../plugins/builtin'
import type { PluginActions, PluginReport } from '../plugins/types'
import { loadOn, peek } from '../shell/search/query'
import styles from './AppBar.module.css'
import type { BarRequest, BarState, ScreenPlace } from '../app/view'

export interface AppBarProps {
  initial?: BarState
  library?: string
  onChooseLibrary?: () => void | Promise<void>
  libraries?: LibraryActions
  tidy?: TidyActions
  developer?: DeveloperActions
  autoTag?: AutoTagActions
  onReopen?: () => void
  loadPlugins?: () => Promise<PluginReport>
  pluginActions?: PluginActions
  onPluginsChanged?: (quiet?: boolean) => void | Promise<void>
  request?: BarRequest
  appSettings?: AppSettingsActions
  startup?: StartupActions
  remote?: RemoteActions
  /** ファイルに書き出し、書き出した場所を返す。選ぶのをやめたら undefined。 */
  exportFile?: (name: string, data: string) => Promise<string | undefined>
  screens?: ScreenPlace[]
}

const BarToolsContext = createContext<Accessor<HTMLElement | undefined>>(() => undefined)
export const BarToolsProvider = BarToolsContext
/** 画面のボタンを、いまの場所の行に出すときの置き場。タブの外（Peek など）では undefined。 */
export const useBarTools = () => useContext(BarToolsContext)

/** バーのボタン。画面がバーに足すボタンも、これで見た目をそろえる。 */
export function BarButton(props: JSX.ButtonHTMLAttributes<HTMLButtonElement> & { label: string; tip?: string }) {
  const rest = omit(props, 'label', 'tip', 'children')
  return (
    <button type="button" class={styles.ib} aria-label={props.label} data-tip={props.tip ?? props.label} {...rest}>
      {props.children}
    </button>
  )
}

type Read = <T>(r: () => T) => T | undefined

/** 設定・プラグイン・ライブラリのダイアログ。 */
export function AppBar(props: AppBarProps) {
  const [state, setState] = createSignal<BarState>(props.initial ?? 'closed')
  const [pick, setPick] = createSignal<BarRequest['plugin']>()
  createEffect(
    () => props.request,
    (r) => {
      if (!r) return
      setPick(r.plugin)
      setState(r.state)
    },
  )
  const chooseLibrary = () => {
    if (props.libraries) return setState('libraries')
    close()
    return props.onChooseLibrary?.()
  }
  const close = () => {
    setState('closed')
    setPick(undefined)
  }

  // 開くたびに読み直す（コマンドを入れたあとなど）
  const plugins = loadOn(
    () => state() === 'plugins',
    () => (props.loadPlugins ?? (async () => builtinReport()))(),
  )
  const known = loadOn(
    () => state() === 'libraries' && props.libraries,
    (l) => l.list(),
  )
  const usage = loadOn(
    () => state() === 'settings' && props.tidy,
    (t) => t.usage(),
  )
  const unused = loadOn(
    () => state() === 'settings' && props.tidy,
    (t) => t.unusedPlugins(),
  )
  const devOf = createMemo(() => (state() === 'settings' && props.developer) || undefined)
  const [dev, setDev] = createSignal<Developer | undefined>((prev) => {
    const d = devOf()
    return d ? d.get() : prev
  })
  const app = loadOn(
    () => (state() === 'settings' || state() === 'plugins') && props.appSettings,
    (a) => a.get(),
  )
  const startup = loadOn(
    () => state() === 'settings' && props.startup,
    (s) => s.get(),
  )
  const autoTag = loadOn(
    () => state() === 'settings' && props.autoTag,
    (a) => a.get(),
  )
  const remote = loadOn(
    () => state() === 'settings' && props.remote,
    (r) => r.status(),
  )
  createEffect(
    () => props.remote,
    (r) => r?.onAskClosed(() => state() === 'settings' && void refresh(remote)),
  )
  const [autoTagProgress, setAutoTagProgress] = createSignal<AutoTagProgress>()
  createEffect(
    () => props.autoTag,
    (a) => a?.onProgress(setAutoTagProgress),
  )

  const pluginsDialog = (read: Read) => (
    <PluginsDialog
      report={read(plugins)}
      pick={pick()}
      actions={props.pluginActions}
      onChanged={
        props.onPluginsChanged &&
        (async (quiet) => {
          await props.onPluginsChanged!(quiet)
          await refresh(plugins)
        })
      }
      onRefresh={() => refresh(plugins)}
      commandPaths={read(app)?.commandPaths}
      onPickCommand={props.appSettings && ((name) => props.appSettings!.pickCommand(name))}
      onCommandPathChange={
        props.appSettings &&
        (async (name, path) => {
          const a = peek(app) ?? (await props.appSettings!.get())
          const { [name]: _, ...rest } = a.commandPaths
          await props.appSettings!.set({ ...a, commandPaths: path ? { ...rest, [name]: path } : rest })
          await refresh(app)
        })
      }
      onClose={close}
    />
  )
  const librariesDialog = (read: Read) => (
    <LibrariesDialog
      libraries={read(known)}
      onOpen={
        props.libraries &&
        (async (path) => {
          await props.libraries!.switch(path)
          props.onReopen?.()
        })
      }
      onForget={
        props.libraries &&
        (async (path) => {
          await props.libraries!.forget(path)
          await refresh(known)
        })
      }
      onChoose={props.onChooseLibrary && (async () => props.onChooseLibrary!())}
      onClose={close}
    />
  )
  const settingsDialog = (read: Read) => (
    <SettingsDialog
      version={version}
      prefs={prefs()}
      onPrefsChange={setPrefs}
      screens={props.screens?.map((s) => ({ value: s.place, label: s.label }))}
      schemes={schemes()}
      onSchemesChange={setSchemes}
      onExportFile={props.exportFile}
      library={props.library}
      onOpenLibraries={
        props.libraries ? () => setState('libraries') : props.onChooseLibrary && (() => void chooseLibrary())
      }
      app={read(app)}
      onAppChange={
        props.appSettings &&
        (async (next) => {
          const before = peek(app)
          await props.appSettings!.set(next)
          await refresh(app)
          if (before && before.thumbSize !== next.thumbSize) props.onReopen?.()
        })
      }
      startup={read(startup)}
      onStartupChange={
        props.startup &&
        (async (on) => {
          await props.startup!.set(on)
          await refresh(startup)
        })
      }
      loadNotices={async () => (await import('../notices/third-party.json')).default}
      usage={read(usage)}
      unused={read(unused)}
      onClear={
        props.tidy &&
        (async (kind) => {
          await props.tidy!.clear(kind)
          props.onReopen?.()
        })
      }
      onRemoveUnused={
        props.tidy &&
        (async () => {
          await props.tidy!.removeUnusedPlugins()
          await Promise.all([refresh(unused), refresh(usage)])
        })
      }
      autoTag={read(autoTag)}
      autoTagProgress={autoTagProgress()}
      onAutoTagChange={
        props.autoTag &&
        (async (on) => {
          try {
            await props.autoTag!.set(on)
          } finally {
            setAutoTagProgress(undefined)
            await refresh(autoTag)
          }
        })
      }
      onCancelDownload={props.autoTag && (() => props.autoTag!.cancelDownload())}
      onSuggestChange={
        props.autoTag &&
        (async (mode) => {
          await props.autoTag!.setSuggest(mode)
          await refresh(autoTag)
        })
      }
      onSearchChange={
        props.autoTag &&
        (async (on) => {
          await props.autoTag!.setSearch(on)
          await refresh(autoTag)
        })
      }
      developer={read(dev)}
      onDeveloperChange={
        props.developer &&
        (async (d) => {
          await props.developer!.set(d)
          setDev(d)
          await props.onPluginsChanged?.()
        })
      }
      onPickDevPath={props.developer && ((kind) => props.developer!.pick(kind))}
      onReload={props.onPluginsChanged && (() => void props.onPluginsChanged!())}
      remote={read(remote)}
      remoteActions={props.remote}
      onRemoteChanged={async () => void (await refresh(remote))}
      onClose={close}
    />
  )

  return (
    <>
      <Show when={state() === 'plugins'}>
        <Loading fallback={pluginsDialog(() => undefined)}>{pluginsDialog(latest)}</Loading>
      </Show>
      <Show when={state() === 'libraries'}>
        <Loading fallback={librariesDialog(() => undefined)}>{librariesDialog(latest)}</Loading>
      </Show>
      <Show when={state() === 'settings'}>
        <Loading fallback={settingsDialog(() => undefined)}>{settingsDialog(latest)}</Loading>
      </Show>
    </>
  )
}
