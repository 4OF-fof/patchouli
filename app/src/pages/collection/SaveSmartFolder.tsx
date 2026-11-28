import { Show, createSignal } from 'solid-js'
import { useEdits, useLibrary, useNotify, usePins } from '../../app/services'
import { newSmartFolderName } from '../../model/smartFolder'
import { usePage } from '../../shell/page'
import { Button, IconButton, Input, Popover, Switch } from '@patchouli/ui'
import type { Collection } from './collection'
import styles from './SaveSmartFolder.module.css'

/** 絞り込みの列の見出しに置く、いまの条件をスマートフォルダとして保存するボタン。 */
export function SaveSmartFolder(props: { c: Collection }) {
  const page = usePage()
  const edits = useEdits()
  const { smartFolders } = useLibrary()
  const { notify } = useNotify()
  const pins = usePins()
  let button: HTMLButtonElement | undefined
  const [open, setOpen] = createSignal(false)
  const [name, setName] = createSignal('')
  const [pinned, setPinned] = createSignal(false)
  const taken = () => smartFolders().some((f) => f.name === name().trim())
  const savable = () => !!name().trim() && !taken()
  const show = () => {
    setName(newSmartFolderName(smartFolders()))
    setPinned(false)
    setOpen(true)
  }
  const save = () => {
    if (!savable()) return
    const f = edits.createSmartFolder(props.c.filter(), name().trim())
    if (!f) return
    if (pinned()) pins.add({ s: 'smart', id: f.id })
    setOpen(false)
    notify(`スマートフォルダ「${f.name}」を保存しました`, 'success', {
      action: { label: '開く', run: () => page.open({ s: 'smart', id: f.id }) },
    })
  }
  return (
    <>
      <IconButton
        ref={(el) => (button = el)}
        size="sm"
        icon="save"
        label="スマートフォルダとして保存"
        disabled={!props.c.narrowed()}
        aria-haspopup="dialog"
        aria-expanded={open() ? 'true' : 'false'}
        onClick={() => (open() ? setOpen(false) : show())}
      />
      <Popover
        open={open()}
        onClose={() => setOpen(false)}
        anchor={button}
        side="bottom"
        align="end"
        role="dialog"
        aria-label="スマートフォルダとして保存"
        class={styles.root}
        onOpen={(el) => el.querySelector('input')?.select()}
      >
        <p class={styles.title}>スマートフォルダとして保存</p>
        <div class={styles.field}>
          <span class={styles.label}>名前</span>
          <Input
            aria-label="名前"
            value={name()}
            onInput={setName}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.isComposing) return
              // 閉じたあとにフォーカスが戻る保存のボタンへ Enter が届き、開き直さないようにする
              e.preventDefault()
              save()
            }}
          />
        </div>
        <Show when={taken()}>
          <p class={styles.error}>同じ名前のスマートフォルダがすでに存在します</p>
        </Show>
        <div class={styles.pin}>
          <span>サイドバーにピン留め</span>
          <Switch label="サイドバーにピン留め" checked={pinned()} onChange={setPinned} />
        </div>
        <div class={styles.actions}>
          <Button size="sm" variant="quiet" onClick={() => setOpen(false)}>
            キャンセル
          </Button>
          <Button size="sm" variant="primary" disabled={!savable()} onClick={save}>
            保存
          </Button>
        </div>
      </Popover>
    </>
  )
}
