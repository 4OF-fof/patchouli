import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { Button } from '../Button/Button'
import { EmptyState } from './EmptyState'

const meta = {
  title: '部品/EmptyState',
  parameters: { layout: 'centered' },
} satisfies Meta
export default meta
type Story = StoryObj<typeof meta>

export const 作成できる: Story = {
  render: () => (
    <EmptyState
      icon="project"
      text="プロジェクトはまだありません"
      action={
        <Button variant="primary" icon="plus">
          プロジェクトを作成
        </Button>
      }
    />
  ),
}

export const 一致なし: Story = {
  render: () => (
    <EmptyState
      icon="search"
      text="一致する項目がありません"
      action={<Button variant="quiet">絞り込みを解除</Button>}
    />
  ),
}
