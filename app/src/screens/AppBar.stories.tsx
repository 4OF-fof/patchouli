import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { createSignal } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { ThumbMakingProvider } from '../components/media/Thumb/Thumb'
import type { Activity } from '../app/background'
import { WindowProvider } from '../window/controls'
import { PINNED_PROJECTS, PINNED_TAGS, sampleLibrary } from '../dev/samples/library'
import { Band } from '../shell/band/Band'
import { Frame } from '../shell/frame/Frame'
import { OverlayHost, OverlayProvider, createOverlay } from '../shell/overlay'
import { Sidebar } from '../shell/sidebar/Sidebar'
import { TabPane } from '../shell/tabs/TabPane'
import { TabStrip } from '../shell/tabs/TabStrip'
import { AllScreen } from './All/AllScreen'
import { AppBar, type AppBarProps } from './AppBar'

const meta = {
  title: '画面/ウィンドウ',
  parameters: { layout: 'fullscreen' },
} satisfies Meta
export default meta
type Story = StoryObj

interface FrameOptions {
  sidebar?: 'open' | 'pinned'
  crumbs?: string[]
  activities?: Activity[]
}

const frame = (o: Partial<AppBarProps> = {}, f: FrameOptions = {}) => {
  const lib = sampleLibrary()
  const overlay = createOverlay()
  const [open, setOpen] = createSignal(f.sidebar !== undefined)
  const [pinned, setPinned] = createSignal(f.sidebar === 'pinned')
  const crumbs = f.crumbs ?? ['すべて']
  return (
    <OverlayProvider value={overlay}>
      <Frame
        tabs={
          <TabStrip
            tabs={[
              { id: 1, label: crumbs.at(-1) ?? '', icon: 'grid' },
              { id: 2, label: PINNED_PROJECTS[0] ?? '', icon: 'project' },
            ]}
            current={1}
            onSelect={() => {}}
            onClose={() => {}}
            onNew={() => {}}
          />
        }
        sidebar={(slot) => (
          <Sidebar
            ref={slot.ref}
            class={slot.class}
            pinned={slot.pinned}
            library="dev-library"
            places={[{ id: 'all', label: 'すべて', icon: 'grid', count: lib.items.length, current: true }]}
            projects={lib.projects.map((p) => ({
              id: p.name,
              label: p.name,
              icon: 'project',
              count: lib.inProject(p.name).length,
            }))}
            tags={PINNED_TAGS.map((t) => ({
              id: t,
              label: t,
              icon: 'hash',
              count: lib.tagGroups().get(t)?.length ?? 0,
            }))}
            activities={f.activities ?? []}
            onPlace={slot.done}
            onProject={slot.done}
            onCreateProject={() => {}}
            onTag={slot.done}
            onAllTags={slot.done}
            onSettings={slot.done}
            onPlugins={slot.done}
            onPin={() => {
              setPinned(!pinned())
              setOpen(pinned())
            }}
            onClose={slot.onClose}
          />
        )}
        sidebarOpen={open()}
        pinned={pinned()}
        onSidebar={setOpen}
        onSearch={() => {}}
      >
        <TabPane
          active
          bar={
            <Band
              crumbs={crumbs}
              canBack={crumbs.length > 1}
              canForward={false}
              onBack={() => {}}
              onForward={() => {}}
              onCrumb={() => {}}
            />
          }
        >
          <AllScreen lib={lib} />
        </TabPane>
        <AppBar {...o} />
      </Frame>
      <OverlayHost state={overlay} />
    </OverlayProvider>
  )
}

const desktop = (Story: () => JSX.Element) => (
  <WindowProvider
    value={{ maximized: () => false, onMinimize: () => {}, onToggleMaximize: () => {}, onClose: () => {} }}
  >
    <Story />
  </WindowProvider>
)

export const Default: Story = { name: 'Web（ウィンドウのボタンなし）', render: () => frame() }
export const Desktop: Story = { name: 'デスクトップ', decorators: [desktop], render: () => frame() }
export const Crumbs: Story = {
  name: '現在の場所',
  render: () => frame({}, { crumbs: ['すべて', PINNED_PROJECTS[0] ?? ''] }),
}
export const SidebarOpen: Story = { name: 'サイドバーを表示', render: () => frame({}, { sidebar: 'open' }) }
export const SidebarPinned: Story = { name: 'サイドバーを固定', render: () => frame({}, { sidebar: 'pinned' }) }
const working: Activity[] = [
  { key: 'check', icon: 'sync', label: 'ライブラリの整合性を確認中' },
  { key: 'thumbs', icon: 'image', label: 'サムネイルを作成中', done: 28, total: 40, onStop: () => {} },
  { key: 'waves', icon: 'audio', label: '音声を解析中', done: 3, total: 12, onStop: () => {} },
]
export const Working: Story = {
  name: '処理中',
  render: () => {
    const making = new Set(
      sampleLibrary()
        .items.filter((it) => !it.note)
        .slice(0, 6)
        .map((it) => it.id),
    )
    return (
      <ThumbMakingProvider value={(id) => making.has(id)}>
        {frame({}, { sidebar: 'pinned', activities: working })}
      </ThumbMakingProvider>
    )
  },
}

const developer: AppBarProps['developer'] = {
  get: async () => ({ enabled: true, pluginDirs: ['D:\\dev\\patchouli-plugins'], repos: [] }),
  set: async () => {},
  pick: async () => undefined,
}
export const Settings: Story = {
  name: '設定',
  decorators: [desktop],
  render: () => frame({ initial: 'settings', developer }),
}
