import { onSettled } from 'solid-js'
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { Button } from '../Button/Button'
import { Toast, ToastArea } from './Toast'
import { type ToastInit, createToaster } from './toaster'

const SAMPLES: ToastInit[] = [
  { message: '3 件を削除しました', icon: 'trash', action: { label: '元に戻す', run: () => {} } },
  {
    message: '「5d2a9e0c81f4b7a36e9c0d18f2b54a7e93c6d01a8f7b2e4c5d9a3f6b0e1c7d48」を削除しました',
    icon: 'trash',
    action: { label: '元に戻す', run: () => {} },
  },
  { message: '「配色のメモ」を作成しました', level: 'success' },
  { message: '外部で変更されたため再読み込みしました', level: 'warning' },
  { message: '保存に失敗しました：ディスクの空き容量が不足しています', level: 'error' },
  {
    message: [
      'プラグイン「サンプル」の処理に失敗しました：外部コマンド「export」の実行に失敗しました：書き出し先のフォルダに書き込めませんでした（開始前に終了）',
      'Traceback (most recent call last):',
      ...Array.from(
        { length: 12 },
        (_, i) => `  File "C:\\Tools\\example\\export.py", line ${1100 + i}, in export`,
      ),
      'RuntimeError: the output folder is read-only or does not exist, so the export stopped before writing any file',
    ].join('\n'),
    level: 'error',
  },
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
      {SAMPLES.map((t) => (
        <Toast toast={t} onDismiss={() => {}} />
      ))}
    </div>
  ),
}
export const 表示と自動で閉じる: Story = { render: () => <Live /> }
