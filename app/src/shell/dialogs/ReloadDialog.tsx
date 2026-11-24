import { Match, Switch } from 'solid-js'
import { Button } from '../../ui/Button/Button'
import { Dialog } from '../../ui/Dialog/Dialog'
import { Spinner } from '../../ui/Spinner/Spinner'
import styles from './dialogs.module.css'

export interface ReloadDialogProps {
  step: 'ask' | 'wait' | 'load'
  work?: number
  onWait: () => void
  onStop: () => void
}

const ignore = () => {}

/** プラグインを再読み込みするあいだ、操作を止めて進み具合を出す。 */
export function ReloadDialog(props: ReloadDialogProps) {
  const stop = () => <Button onClick={() => props.onStop()}>処理を中止</Button>
  return (
    <Switch>
      <Match when={props.step === 'ask'}>
        <Dialog
          open
          alert
          title="プラグインの処理を実行中です"
          description={`サムネイルや波形の生成が ${props.work ?? 0} 件残っています。`}
          onClose={ignore}
          actions={
            <>
              {stop()}
              <Button variant="primary" onClick={() => props.onWait()}>
                完了まで待機
              </Button>
            </>
          }
        />
      </Match>
      <Match when={props.step === 'wait'}>
        <Dialog open alert title="プラグインの再読み込み" onClose={ignore} actions={stop()}>
          <p class={styles.busy} role="status">
            <Spinner />
            {`処理の完了を待っています…${props.work ? `（残り ${props.work} 件）` : ''}`}
          </p>
        </Dialog>
      </Match>
      <Match when={props.step === 'load'}>
        <Dialog open alert title="プラグインの再読み込み" onClose={ignore}>
          <p class={styles.busy} role="status">
            <Spinner />
            プラグインを読み込んでいます…
          </p>
        </Dialog>
      </Match>
    </Switch>
  )
}
