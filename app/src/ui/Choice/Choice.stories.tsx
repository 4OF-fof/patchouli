import { createSignal } from 'solid-js'
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { Segmented } from './Segmented'
import { Select } from './Select'
import { Switch } from './Switch'

const row = { display: 'flex', 'align-items': 'center', gap: 'var(--space-16)' } as const

function All() {
  const [edge, setEdge] = createSignal<'stop' | 'loop'>('stop')
  const [start, setStart] = createSignal('last')
  const [startup, setStartup] = createSignal(true)
  return (
    <div style={{ display: 'flex', 'flex-direction': 'column', gap: 'var(--space-16)' }}>
      <div style={row}>
        <Segmented
          label="前後の項目への移動"
          value={edge()}
          onChange={setEdge}
          options={[
            { value: 'stop', label: '端で停止' },
            { value: 'loop', label: 'ループ' },
          ]}
        />
      </div>
      <div style={row}>
        <Select
          label="起動時に開く page"
          value={start()}
          onChange={setStart}
          options={[
            { value: 'last', label: '前回のタブ（既定）' },
            { value: 'list', label: '一覧' },
            { value: 'projects', label: 'プロジェクト' },
            { value: 'tags', label: 'タグ' },
            { value: 'notes', label: 'ノート' },
            { value: 'tidy', label: '分類の確認' },
          ]}
        />
        <Select
          label="起動時に開く page"
          value="last"
          onChange={() => {}}
          disabled
          options={[{ value: 'last', label: '前回のタブ（既定）' }]}
        />
      </div>
      <div style={row}>
        <Switch label="スタートアップで起動" checked={startup()} onChange={setStartup} />
        <Switch label="スタートアップで起動" checked={false} onChange={() => {}} disabled />
      </div>
    </div>
  )
}

const meta = {
  title: '部品/Choice',
  parameters: { layout: 'centered' },
} satisfies Meta
export default meta
type Story = StoryObj<typeof meta>

export const 選択肢: Story = { render: () => <All /> }
