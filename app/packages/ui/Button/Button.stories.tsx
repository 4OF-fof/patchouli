import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { Button } from './Button'
import { IconButton } from './IconButton'

const row = { display: 'flex', 'flex-wrap': 'wrap', 'align-items': 'center', gap: 'var(--space-8)' } as const

const meta = {
  title: '部品/Button',
  parameters: { layout: 'centered' },
} satisfies Meta
export default meta
type Story = StoryObj<typeof meta>

export const 種類: Story = {
  render: () => (
    <div style={row}>
      <Button variant="primary">承認</Button>
      <Button>キャンセル</Button>
      <Button variant="quiet">すべて選択</Button>
      <Button variant="danger" icon="trash">
        ごみ箱に移動
      </Button>
      <Button disabled data-tip="書き出せる項目が選択されていません">
        書き出し
      </Button>
    </div>
  ),
}

export const 帯の中: Story = {
  render: () => (
    <div style={row}>
      <Button size="sm" variant="primary" icon="plus">
        プロジェクトを作成
      </Button>
      <Button size="sm">タグを編集</Button>
      <Button size="sm" variant="quiet">
        選択を解除
      </Button>
    </div>
  ),
}

export const 処理中: Story = {
  render: () => (
    <div style={row}>
      <Button variant="primary" busy>
        生成
      </Button>
      <Button busy>保存</Button>
      <Button size="sm" icon="plus" busy>
        プロジェクトを作成
      </Button>
    </div>
  ),
}

export const アイコンボタン: Story = {
  render: () => (
    <div style={row}>
      <IconButton icon="search" label="検索" keys="Ctrl P" />
      <IconButton icon="settings" label="設定" keys="Ctrl ," />
      <IconButton icon="pin" label="サイドバーを固定" pressed />
      <IconButton icon="more" label="その他の操作" />
      <IconButton icon="close" label="閉じる" size="sm" />
    </div>
  ),
}
