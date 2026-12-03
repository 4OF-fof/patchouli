import { createSignal } from 'solid-js'
import { Button, Dialog, Input } from '@patchouli/ui'

export interface RenameDialogProps {
  name: string
  /** 作るときの見出し。あれば最初の名前のままでも決められる */
  create?: string
  placeholder?: string
  onRename: (name: string) => void
  onClose: () => void
}

/** 名前の変更。空の名前と今と同じ名前には変更できない。 */
export function RenameDialog(props: RenameDialogProps) {
  const [name, setName] = createSignal(props.name)
  const renamable = () => !!name().trim() && (!!props.create || name().trim() !== props.name)
  const rename = () => {
    if (!renamable()) return
    props.onRename(name().trim())
    props.onClose()
  }
  return (
    <Dialog
      open
      title={props.create ?? '名前を変更'}
      onClose={props.onClose}
      actions={
        <>
          <Button onClick={() => props.onClose()}>キャンセル</Button>
          <Button variant="primary" disabled={!renamable()} onClick={rename}>
            {props.create ? '作成' : '変更'}
          </Button>
        </>
      }
    >
      <Input
        aria-label="新しい名前"
        placeholder={props.placeholder}
        value={name()}
        autofocus
        onInput={setName}
        onKeyDown={(e) => e.key === 'Enter' && !e.isComposing && rename()}
      />
    </Dialog>
  )
}
