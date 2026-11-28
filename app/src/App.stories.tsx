import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { App } from './App'
import { sampleBackend } from './dev/backend'
import { PINNED_PROJECTS, PINNED_TAGS, SMART_FOLDERS, sampleLibrary } from './dev/samples/library'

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
      pinnedProjects={PINNED_PROJECTS}
      pinnedTags={PINNED_TAGS}
      smartFolders={SMART_FOLDERS}
    />
  ),
}
