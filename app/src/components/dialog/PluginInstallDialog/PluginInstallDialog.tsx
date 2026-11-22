import { For, Show } from 'solid-js'
import { PERMISSION, SCRIPT_ACCESS, clashTarget, sourceLabel } from '../../../plugins/labels'
import type { Prepared } from '../../../plugins/types'
import { Kbd } from '../../base/Kbd/Kbd'
import { Button } from '../../controls/Button/Button'
import { ConfirmDialog } from '../ConfirmDialog/ConfirmDialog'
import styles from './PluginInstallDialog.module.css'

export interface PluginInstallDialogProps {
  prepared: Prepared
  busy?: boolean
  onInstall?: () => void
  onClose?: () => void
}

/** 取得したプラグインを、権限を見せてからインストールする。 */
export function PluginInstallDialog(props: PluginInstallDialogProps) {
  const p = () => props.prepared.plugin
  const added = () => props.prepared.added
  const rows = () => [
    ...added().permissions.map((x) => ({ label: PERMISSION[x] ?? x, text: '' })),
    ...(added().commands.length ? [{ label: '外部ツールの実行', text: added().commands.join(', ') }] : []),
    ...(added().fetch.length ? [{ label: '接続先', text: added().fetch.join(', ') }] : []),
  ]
  const verb = () => (props.prepared.first ? 'インストール' : '更新')
  const install = () => !props.busy && props.onInstall?.()
  return (
    <ConfirmDialog
      label={`プラグインの${verb()}`}
      title={
        props.prepared.first
          ? `「${p().name}」をインストールしますか？`
          : `「${p().name}」を ${p().version} に更新しますか？`
      }
      class={styles.root}
      onClose={props.onClose}
      onEnter={install}
      footer={
        <>
          <Button variant="ghost" onClick={() => props.onClose?.()}>
            キャンセル <Kbd>Esc</Kbd>
          </Button>
          <Button variant="primary" disabled={props.busy} onClick={install}>
            {verb()} <Kbd>Enter</Kbd>
          </Button>
        </>
      }
    >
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
        <p>{p().description}</p>
      </Show>
      <Show when={added().full}>
        <h3>{props.prepared.first ? SCRIPT_ACCESS.label : `新しく追加される${SCRIPT_ACCESS.label}`}</h3>
        <p class={styles.script}>{SCRIPT_ACCESS.text}</p>
        <ul class={styles.risks}>
          <For each={SCRIPT_ACCESS.can}>
            {(c) => (
              <li data-full="true">
                <span>{c}</span>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={!added().full && !rows().length}>
        <p class={styles.none}>特別な権限は使用しません</p>
      </Show>
      <Show when={rows().length}>
        <h3>{props.prepared.first ? '使用する権限' : '新しく追加される権限'}</h3>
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
        <h3>ほかのプラグインと競合するもの</h3>
        <ul class={styles.risks}>
          <For each={props.prepared.clashes}>
            {(c) => (
              <li>
                <span>{clashTarget(c.type, c.value)}</span>
                <small>いまは「{c.with}」を使用中</small>
              </li>
            )}
          </For>
        </ul>
        <p class={styles.hint}>
          {verb()}後はこのプラグインを使用します。どれを使用するかは、プラグインの一覧の「競合」で変更できます。
        </p>
      </Show>
    </ConfirmDialog>
  )
}
