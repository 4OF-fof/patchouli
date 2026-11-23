import { createSignal } from 'solid-js'
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { Input, TextArea } from './Input'

const grid = {
  display: 'grid',
  'grid-template-columns': 'repeat(2, 260px)',
  gap: 'var(--space-16) var(--space-32)',
} as const

function Fields() {
  const [filter, setFilter] = createSignal('')
  const [url, setUrl] = createSignal('')
  const [name, setName] = createSignal('moodboard-01')
  const [empty, setEmpty] = createSignal('')
  return (
    <div style={grid}>
      <Input label="絞り込み" icon="search" type="search" placeholder="絞り込み" value={filter()} onInput={setFilter} />
      <Input label="URL" type="url" placeholder="URL を入力" value={url()} onInput={setUrl} />
      <Input label="名前" value={name()} onInput={setName} />
      <Input label="名前" value={empty()} onInput={setEmpty} error={empty() ? undefined : '名前を入力してください'} />
    </div>
  )
}

function Memo() {
  const [memo, setMemo] = createSignal('秋の企画で使う配色の候補。')
  return (
    <div style={{ width: '400px' }}>
      <TextArea label="メモ" value={memo()} onInput={setMemo} />
    </div>
  )
}

const meta = {
  title: '部品/Input',
  parameters: { layout: 'centered' },
} satisfies Meta
export default meta
type Story = StoryObj<typeof meta>

export const 入力欄: Story = { render: () => <Fields /> }
export const 複数行: Story = { render: () => <Memo /> }
