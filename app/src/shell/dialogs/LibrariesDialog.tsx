import { For, Show, createSignal, onSettled } from 'solid-js'
import { Presence } from '../../ui/Presence/Presence'
import type { KnownLibrary, LibraryActions } from '../../backend/types'
import { createBusy } from '../../model/busy'
import { touchedLabel } from '../../model/library'
import { Button } from '../../ui/Button/Button'
import { IconButton } from '../../ui/Button/IconButton'
import { Switch } from '../../ui/Choice/Switch'
import { Dialog } from '../../ui/Dialog/Dialog'
import { Icon } from '../../ui/Icon/Icon'
import { Input } from '../../ui/Input/Input'
import styles from './LibrariesDialog.module.css'

export interface LibrariesDialogProps {
  libraries: LibraryActions
  /** フォルダを選んで開くとき。選ぶ画面がない環境では省く */
  onChoose?: () => Promise<void>
  /** 切り替えたあとに読み込み直す */
  onReopen: () => void
  onClose: () => void
}

/** 開いたことのあるライブラリを並べ、切り替えるか、別のフォルダを選んでもらう。 */
export function LibrariesDialog(props: LibrariesDialogProps) {
  const [creating, setCreating] = createSignal(false)
  const { busy, error, run } = createBusy()
  const [known, setKnown] = createSignal<KnownLibrary[]>()
  const load = () => run('', async () => setKnown(await props.libraries.list()))
  onSettled(() => {
    void load()
  })
  const today = new Date()
  const open = (l: KnownLibrary) =>
    void run(`「${l.name}」を開いています`, async () => {
      await props.libraries.switch(l.path)
      props.onReopen()
    })
  const forget = (l: KnownLibrary) =>
    void run('', async () => {
      await props.libraries.forget(l.path)
      setKnown(await props.libraries.list())
    })
  const state = (l: KnownLibrary) =>
    l.current ? '使用中' : l.exists ? touchedLabel(today, new Date(l.opened)) : '未検出'

  return (
    <Dialog
      open
      class={styles.root}
      title="ライブラリ"
      onClose={props.onClose}
      actions={
        <>
          <Button onClick={() => props.onClose()}>閉じる</Button>
          <Show when={props.libraries.createSecret}>
            <Button disabled={busy() !== undefined} onClick={() => setCreating(true)}>
              秘匿ライブラリを作成…
            </Button>
          </Show>
          <Show when={props.onChoose}>
            {(choose) => (
              <Button
                variant="primary"
                disabled={busy() !== undefined}
                onClick={() => void run('フォルダを選択しています', choose())}
              >
                フォルダを選択…
              </Button>
            )}
          </Show>
        </>
      }
    >
      <Show when={error() || busy()}>
        <p class={styles.status} data-error={!!error() || undefined} role="status">
          {error() ?? `${busy()}…`}
        </p>
      </Show>
      <Show when={known()} fallback={<p class={styles.none}>読み込み中…</p>}>
        {(ls) => (
          <Show when={ls().length} fallback={<p class={styles.none}>履歴はまだありません</p>}>
            <ul class={styles.list}>
              <For each={ls()}>
                {(l) => (
                  <li class={styles.row} data-missing={!l.exists || undefined} data-current={l.current || undefined}>
                    <button
                      type="button"
                      class={styles.open}
                      disabled={!l.exists || l.current || busy() !== undefined}
                      data-tip={l.path}
                      onClick={() => open(l)}
                    >
                      <b>
                        <Show when={l.secret}>
                          <Icon name="lock" size={12} withText class={styles.lock} />
                        </Show>
                        {l.name}
                      </b>
                      <span class={styles.path}>{l.path}</span>
                    </button>
                    <span class={styles.when}>{state(l)}</span>
                    <Show when={!l.current}>
                      <IconButton
                        size="sm"
                        icon="close"
                        label={`「${l.name}」を履歴から削除`}
                        disabled={busy() !== undefined}
                        onClick={() => forget(l)}
                      />
                    </Show>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        )}
      </Show>
      <Presence when={creating() && props.libraries.createSecret}>
        {(create) => (
          <SecretLibraryDialog create={create()} onCreated={props.onReopen} onClose={() => setCreating(false)} />
        )}
      </Presence>
    </Dialog>
  )
}

interface SecretLibraryDialogProps {
  create: (name: string, password: string, remember: boolean) => Promise<boolean>
  onCreated: () => void
  onClose: () => void
}

/** 秘匿ライブラリの名前とパスワードを入力してもらい、作る場所のフォルダを選んでもらう。 */
function SecretLibraryDialog(props: SecretLibraryDialogProps) {
  const { busy, error, run } = createBusy()
  const [name, setName] = createSignal('')
  const [password, setPassword] = createSignal('')
  const [again, setAgain] = createSignal('')
  const [remember, setRemember] = createSignal(false)
  const [tried, setTried] = createSignal(false)
  const nameError = () => (tried() && !name().trim() ? '名前を入力してください' : undefined)
  const passwordError = () => (tried() && !password() ? 'パスワードを入力してください' : undefined)
  const againError = () =>
    tried() && password() && again() !== password() ? '確認のため同じパスワードを入力してください' : undefined
  const submit = () => {
    setTried(true)
    if (!name().trim() || !password() || again() !== password()) return
    void run('秘匿ライブラリを作成しています', async () => {
      if (await props.create(name().trim(), password(), remember())) props.onCreated()
    })
  }
  const enter = (e: KeyboardEvent) => e.key === 'Enter' && !e.isComposing && submit()
  return (
    <Dialog
      open
      class={styles.root}
      title="秘匿ライブラリを作成"
      description="ライブラリ内のファイルとファイル名を暗号化して保存します。パスワードを忘れると、内容を復元できません。"
      onClose={props.onClose}
      actions={
        <>
          <Button onClick={() => props.onClose()}>キャンセル</Button>
          <Button variant="primary" disabled={busy() !== undefined} onClick={submit}>
            フォルダを選択して作成
          </Button>
        </>
      }
    >
      <Show when={error() || busy()}>
        <p class={styles.status} data-error={!!error() || undefined} role="status">
          {error() ?? `${busy()}…`}
        </p>
      </Show>
      <div class={styles.form}>
        <Input label="名前" value={name()} onInput={setName} error={nameError()} onKeyDown={enter} autofocus />
        <Input
          label="パスワード"
          type="password"
          value={password()}
          onInput={setPassword}
          error={passwordError()}
          onKeyDown={enter}
        />
        <Input
          label="パスワード（確認）"
          type="password"
          value={again()}
          onInput={setAgain}
          error={againError()}
          onKeyDown={enter}
        />
        <div class={styles.remember}>
          <span>
            この PC にパスワードを保存
            <small>次回からパスワードを入力せずに開きます。</small>
          </span>
          <Switch label="この PC にパスワードを保存" checked={remember()} onChange={setRemember} />
        </div>
      </div>
    </Dialog>
  )
}
