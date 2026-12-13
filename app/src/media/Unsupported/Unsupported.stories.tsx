import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { Unsupported } from './Unsupported'

const done = async () => {}

const meta = {
  title: '部品/media/Unsupported',
  component: Unsupported,
  args: {
    name: 'ロゴ原図',
    ext: 'ai',
    label: 'AI',
    onReveal: done,
    onOpenDefault: done,
  },
  decorators: [
    (Story) => (
      <div style={{ background: 'var(--stage)', padding: '40px 20px' }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Unsupported>
export default meta
type Story = StoryObj<typeof meta>

export const Unknown: Story = { name: '対応するプラグインなし' }
export const Decoder: Story = {
  name: 'デコーダーが対応していない',
  args: { name: '撮影素材', ext: 'mov', label: '動画', unreadable: 'decoder' },
}
export const Unreadable: Story = {
  name: '読み込みに失敗',
  args: { name: '旅行の写真', ext: 'avif', label: 'AVIF', unreadable: 'file' },
}
export const Failed: Story = {
  name: '開くのに失敗',
  args: {
    onOpenDefault: async () => {
      throw new Error('D:素材秋の企画ロゴ原図.ai が見つかりません')
    },
  },
}
