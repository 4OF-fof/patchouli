import { createSignal } from 'solid-js'
import { Button } from '../../ui/Button/Button'
import { Dialog } from '../../ui/Dialog/Dialog'
import { Input } from '../../ui/Input/Input'

export interface RenameDialogProps {
  name: string
  onRename: (name: string) => void
  onClose: () => void
}

/** 名前の変更。空の名前と今と同じ名前には変更できない。 */
export function RenameDialog(props: RenameDialogProps) {
  const [name, setName] = createSignal(props.name)
  const renamable = () => !!name().trim() && name().trim() !== props.name
  const rename = () => {
    if (!renamable()) return
    props.onRename(name().trim())
    props.onClose()
  }
  return (
    <Dialog
      open
      title="名前を変更"
      onClose={props.onClose}
      actions={
        <>
          <Button onClick={() => props.onClose()}>キャンセル</Button>
          <Button variant="primary" disabled={!renamable()} onClick={rename}>
            変更
          </Button>
        </>
      }
    >
      <Input
        aria-label="新しい名前"
        value={name()}
        autofocus
        onInput={setName}
        onKeyDown={(e) => e.key === 'Enter' && !e.isComposing && rename()}
      />
    </Dialog>
  )
}
