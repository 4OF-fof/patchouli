import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { App } from './App'
import { sampleBackend } from './dev/backend'
import { SIDEBAR_PINS, SMART_FOLDERS, sampleLibrary } from './dev/samples/library'

const meta = {
  title: '画面/通し',
  parameters: { layout: 'fullscreen' },
} satisfies Meta
export default meta
type Story = StoryObj

export const WalkThrough: Story = {
  name: '画面をつないだもの',
  render: () => (
    <App
      lib={sampleLibrary()}
      backend={sampleBackend()}
      smartFolders={SMART_FOLDERS}
      tabs={{ tabs: [], current: 0, pins: SIDEBAR_PINS }}
    />
  ),
}
