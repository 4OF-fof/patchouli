import { createSignal } from 'solid-js'
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { Button } from '../Button/Button'
import { ConfirmDialog, Dialog } from './Dialog'

function Confirm() {
  const [open, setOpen] = createSignal(true)
  return (
    <>
      <Button variant="danger" onClick={() => setOpen(true)}>
        アンインストール
      </Button>
      <ConfirmDialog
        open={open()}
        onClose={() => setOpen(false)}
        onConfirm={() => {}}
        title="プラグインをアンインストールしますか？"
        description="「mermaid」とその設定を削除します。この操作は元に戻せません。"
        confirmLabel="アンインストール"
        danger
      />
    </>
  )
}

function Form() {
  const [open, setOpen] = createSignal(true)
  return (
    <>
      <Button onClick={() => setOpen(true)}>プロジェクトを作成</Button>
      <Dialog
        open={open()}
        onClose={() => setOpen(false)}
        title="プロジェクトを作成"
        description="素材とノートをまとめるプロジェクトを作成します。"
        actions={
          <>
            <Button onClick={() => setOpen(false)}>キャンセル</Button>
            <Button variant="primary" onClick={() => setOpen(false)}>
              作成
            </Button>
          </>
        }
      >
        <input
          aria-label="名前"
          placeholder="名前"
          style={{
            height: 'var(--h-control)',
            padding: '0 var(--space-8)',
            border: '1px solid var(--line-strong)',
            'border-radius': 'var(--radius-md)',
            background: 'transparent',
            color: 'var(--ink)',
          }}
        />
      </Dialog>
    </>
  )
}

const meta = {
  title: '部品/Dialog',
  parameters: { layout: 'centered' },
} satisfies Meta
export default meta
type Story = StoryObj<typeof meta>

export const 削除の確認: Story = { render: () => <Confirm /> }
export const 入力: Story = { render: () => <Form /> }
