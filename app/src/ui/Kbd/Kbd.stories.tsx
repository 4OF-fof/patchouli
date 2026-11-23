import { For } from 'solid-js'
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { Kbd } from './Kbd'

const KEYS = [
  ['検索', 'Ctrl P'],
  ['サイドバー', 'Ctrl \\'],
  ['名前を変更', 'F2'],
  ['情報の表示 / 非表示', 'I'],
  ['前後の項目', '← →'],
  ['元に戻す', 'Ctrl Z'],
]

const meta = {
  title: '部品/Kbd',
  parameters: { layout: 'centered' },
} satisfies Meta
export default meta
type Story = StoryObj<typeof meta>

export const ショートカット: Story = {
  render: () => (
    <div style={{ width: '300px', display: 'flex', 'flex-direction': 'column', gap: 'var(--space-4)' }}>
      <For each={KEYS}>
        {([name, keys]) => (
          <div
            style={{
              height: 'var(--h-control)',
              display: 'flex',
              'align-items': 'center',
              'justify-content': 'space-between',
              'font-size': 'var(--fs-control)',
              color: 'var(--ink-2)',
            }}
          >
            <span>{name}</span>
            <Kbd keys={keys} />
          </div>
        )}
      </For>
    </div>
  ),
}
