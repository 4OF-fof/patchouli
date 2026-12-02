import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { LibraryLoading } from './LibraryLoading'

const meta = {
  title: '画面/ライブラリの読み込み中',
  parameters: { layout: 'fullscreen' },
} satisfies Meta
export default meta
type Story = StoryObj

export const Loading: Story = {
  name: '読み込み中',
  render: () => <LibraryLoading />,
}
