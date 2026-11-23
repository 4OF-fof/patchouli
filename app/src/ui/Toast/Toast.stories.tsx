import { onSettled } from 'solid-js'
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { Button } from '../Button/Button'
import { Toast, ToastArea } from './Toast'
import { type ToastInit, createToaster } from './toaster'

const SAMPLES: ToastInit[] = [
  { message: '3 件をごみ箱に移動しました', icon: 'trash', action: { label: '元に戻す', run: () => {} } },
  { message: '「配色のメモ」を作成しました', level: 'success' },
  { message: '外部で変更されたため再読み込みしました', level: 'warning' },
  { message: '保存に失敗しました：ディスクの空き容量が不足しています', level: 'error' },
]

function Live() {
  const toaster = createToaster()
  let n = 0
  onSettled(() => {
    toaster.show(SAMPLES[0])
  })
  return (
    <>
      <Button onClick={() => toaster.show(SAMPLES[n++ % SAMPLES.length])}>通知を表示</Button>
      <ToastArea toasts={toaster.items()} onDismiss={toaster.dismiss} />
    </>
  )
}

const meta = {
  title: '部品/Toast',
  parameters: { layout: 'centered' },
} satisfies Meta
export default meta
type Story = StoryObj<typeof meta>

export const 種類: Story = {
  render: () => (
    <div style={{ display: 'flex', 'flex-direction': 'column', 'align-items': 'center', gap: 'var(--space-8)' }}>
      {SAMPLES.map((t, i) => (
        <Toast toast={{ ...t, id: i }} onDismiss={() => {}} />
      ))}
    </div>
  ),
}
export const 表示と自動で閉じる: Story = { render: () => <Live /> }
