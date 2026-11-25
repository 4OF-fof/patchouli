import { Show, createSignal, onSettled } from 'solid-js'
import { Presence } from '../../ui/Presence/Presence'
import type { LibraryActions } from '../../backend/types'
import { createBusy } from '../../model/busy'
import { Button } from '../../ui/Button/Button'
import { Switch } from '../../ui/Choice/Switch'
import { EmptyState } from '../../ui/EmptyState/EmptyState'
import { Input } from '../../ui/Input/Input'
import { LibrariesDialog } from '../dialogs/LibrariesDialog'
import { WindowButtons } from './WindowButtons'
import styles from './LibraryError.module.css'

export interface LibraryErrorProps {
  /** 開けなかった理由 */
  reason: string
  libraries?: LibraryActions
  /** フォルダを選択して開く。選択したら true */
  onChoose?: () => Promise<boolean>
  /** 切り替えたあとに読み込み直す */
  onReopen: () => void
}

/** ライブラリを開けなかったときに、アプリの代わりに出す画面。秘匿ライブラリの鍵がないときは、パスワードを聞く。 */
export function LibraryError(props: LibraryErrorProps) {
  const [picking, setPicking] = createSignal(false)
  const [locked, setLocked] = createSignal<string>()
  onSettled(() => {
    void props.libraries?.locked?.().then(setLocked, () => {})
  })
  const choose = async () => {
    if (await props.onChoose?.()) props.onReopen()
  }
  const switchable = () => !!(props.libraries || props.onChoose)
  const pick = () => (props.libraries ? setPicking(true) : void choose())
  return (
    <div class={styles.root}>
      <header class={styles.top} data-tauri-drag-region>
        <span class={styles.drag} data-tauri-drag-region />
        <WindowButtons />
      </header>
      <section class={styles.body} aria-label="ライブラリを開けませんでした">
        <Show
          when={locked() !== undefined && props.libraries?.unlock}
          fallback={
            <EmptyState
              icon="library"
              text="ライブラリを開けませんでした"
              action={
                <>
                  <p class={styles.reason}>{props.reason}</p>
                  <Show when={switchable()}>
                    <Button onClick={pick}>ライブラリを切り替え</Button>
                  </Show>
                </>
              }
            />
          }
        >
          {(unlock) => (
            <Unlock
              name={locked() ?? ''}
              unlock={unlock()}
              onUnlocked={props.onReopen}
              onSwitch={switchable() ? pick : undefined}
            />
          )}
        </Show>
      </section>
      <Presence when={picking() && props.libraries}>
        {(l) => (
          <LibrariesDialog
            libraries={l()}
            onChoose={props.onChoose && choose}
            onReopen={props.onReopen}
            onClose={() => setPicking(false)}
          />
        )}
      </Presence>
    </div>
  )
}

interface UnlockProps {
  name: string
  unlock: (password: string, remember: boolean) => Promise<void>
  onUnlocked: () => void
  onSwitch?: () => void
}

function Unlock(props: UnlockProps) {
  const { busy, error, run } = createBusy()
  const [password, setPassword] = createSignal('')
  const [remember, setRemember] = createSignal(false)
  const submit = () => {
    if (!password() || busy() !== undefined) return
    void run('ロックを解除しています', async () => {
      await props.unlock(password(), remember())
      props.onUnlocked()
    })
  }
  return (
    <EmptyState
      icon="lock"
      text={`秘匿ライブラリ「${props.name}」はロックされています`}
      action={
        <div class={styles.unlock}>
          <Input
            type="password"
            aria-label="パスワード"
            placeholder="パスワード"
            value={password()}
            onInput={setPassword}
            error={error()}
            onKeyDown={(e) => e.key === 'Enter' && !e.isComposing && submit()}
            autofocus
          />
          <div class={styles.remember}>
            <span>この PC にパスワードを保存</span>
            <Switch label="この PC にパスワードを保存" checked={remember()} onChange={setRemember} />
          </div>
          <div class={styles.buttons}>
            <Show when={props.onSwitch}>{(go) => <Button onClick={() => go()()}>ライブラリを切り替え</Button>}</Show>
            <Button variant="primary" disabled={!password() || busy() !== undefined} onClick={submit}>
              ロック解除
            </Button>
          </div>
        </div>
      }
    />
  )
}
