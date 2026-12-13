import { Show } from 'solid-js'
import { Button, Icon } from '@patchouli/ui'
import { createBusy } from '../../model/busy'
import styles from './Unsupported.module.css'

export interface UnsupportedProps {
  name: string
  ext: string
  label: string
  /** プラグインはあるが、中身を読めなかった。decoder はこの環境のデコーダー、file はサムネイルを作るときのプラグイン */
  unreadable?: 'decoder' | 'file'
  onReveal?: () => Promise<void>
  onOpenDefault?: () => Promise<void>
  /** 既定のアプリで開くボタンを無効にして表示する */
  openDefaultDisabled?: boolean
  class?: string
}

export function Unsupported(props: UnsupportedProps) {
  const { busy: working, error, run: start } = createBusy()
  const busy = () => working() !== undefined
  const run = (job: () => Promise<void>) => start('', job)
  const text = () => {
    if (props.unreadable === 'decoder')
      return 'この環境では、このファイル形式（コーデック）に対応していないため表示できません'
    if (props.unreadable === 'file') return 'ファイルの読み込みに失敗したため表示できません'
    return `${props.label ? `${props.label} ` : 'このファイル'}に対応したプラグインがありません`
  }
  return (
    <div class={`${styles.root} ${props.class ?? ''}`} role="status">
      <Icon name="unknownFile" size={72} class={styles.icon} />
      <b class={styles.name}>
        {props.name}
        <Show when={props.ext}>.{props.ext}</Show>
      </b>
      <p class={styles.text}>{text()}</p>
      <div class={styles.actions}>
        <Show when={props.onReveal}>
          {(reveal) => (
            <Button disabled={busy()} onClick={() => void run(reveal())}>
              フォルダを開く
            </Button>
          )}
        </Show>
        <Show when={props.onOpenDefault}>
          {(open) => (
            <Button disabled={busy() || props.openDefaultDisabled} onClick={() => void run(open())}>
              既定のアプリで開く
            </Button>
          )}
        </Show>
      </div>
      <Show when={error()}>
        <p class={styles.error} role="alert">
          {error()}
        </p>
      </Show>
    </div>
  )
}
