import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { App } from './App'
import { PINNED_PROJECTS, PINNED_TAGS, sampleLibrary } from './samples/library'

const meta = {
  title: '画面/通し',
  parameters: { layout: 'fullscreen' },
} satisfies Meta
export default meta
type Story = StoryObj

export const WalkThrough: Story = {
  name: '画面をつないだもの',
  render: () => <App lib={sampleLibrary()} pinnedProjects={PINNED_PROJECTS} pinnedTags={PINNED_TAGS} />,
}
