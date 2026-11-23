import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { Chip } from './Chip'

const row = { display: 'flex', 'flex-wrap': 'wrap', 'align-items': 'center', gap: 'var(--space-4)' } as const

const meta = {
  title: '部品/Chip',
  parameters: { layout: 'centered' },
} satisfies Meta
export default meta
type Story = StoryObj<typeof meta>

export const タグ: Story = {
  render: () => (
    <div style={row}>
      <Chip kind="tag" onRemove={() => {}} removeLabel="「配色」を削除">
        # 配色
      </Chip>
      <Chip kind="tag"># 撮影メモ</Chip>
      <Chip kind="candidate"># 紅葉</Chip>
      <Chip kind="candidate" onClick={() => {}}>
        ＋ 追加
      </Chip>
    </div>
  ),
}

export const 所属: Story = {
  render: () => (
    <div style={row}>
      <Chip kind="project">秋の企画</Chip>
      <Chip kind="project">配色メモ</Chip>
    </div>
  ),
}

export const 状態: Story = {
  render: () => (
    <div style={row}>
      <Chip kind="state">有効</Chip>
      <Chip kind="state">無効</Chip>
      <Chip kind="state">未確認</Chip>
      <Chip kind="error">エラー</Chip>
    </div>
  ),
}

export const 権限: Story = {
  render: () => (
    <div style={row}>
      <Chip kind="permission">ノートの読み取り</Chip>
      <Chip kind="permission">名前とタグの変更</Chip>
      <Chip kind="permission">通信（api.example.com）</Chip>
      <Chip kind="project">スクリプト</Chip>
      <Chip kind="project">外部ツールの実行</Chip>
    </div>
  ),
}
