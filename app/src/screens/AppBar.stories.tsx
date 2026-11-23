import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { createSignal } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { ThumbMakingProvider } from '../components/media/Thumb/Thumb'
import type { Activity } from '../app/background'
import { WindowProvider } from '../window/controls'
import { sampleBackend } from '../dev/backend'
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
        <AppBar lib={lib} search={sampleBackend().search} {...o} />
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
const recent = sampleLibrary()
  .items.slice(0, 5)
  .map((it) => it.id)
export const Search: Story = { name: '検索を開く', render: () => frame({ initial: 'search', recent }) }
export const Typing: Story = { name: '検索に入力中', render: () => frame({ initial: 'search', query: '配色' }) }
export const TypingTag: Story = {
  name: '検索でタグを入力中',
  render: () => frame({ initial: 'search', query: '#配' }),
}
export const Command: Story = { name: '操作を検索', render: () => frame({ initial: 'command' }) }
const contentSearch: AppBarProps['contentSearch'] = {
  prepare: () => new Promise((r) => setTimeout(r, 1200)),
  search: async () =>
    sampleLibrary()
      .items.filter((it) => !it.note)
      .slice(0, 6)
      .map((it, i) => ({ id: it.id, score: 0.62 - i * 0.04, at: i % 2 ? i * 95 : undefined })),
  near: async () => [],
}
export const Prompt: Story = {
  name: '内容で検索',
  render: () => frame({ initial: 'prompt', query: '夕焼けの海', contentSearch }),
}
const autoTag: AppBarProps['autoTag'] = {
  get: async () => ({
    enabled: true,
    installed: true,
    downloading: false,
    need: 0,
    gpus: [],
    suggest: 'confirm',
    search: true,
  }),
  set: async () => {},
  cancelDownload: async () => {},
  setSuggest: async () => {},
  setSearch: async () => {},
  onProgress: () => () => {},
}
export const SearchAi: Story = {
  name: '検索を開く（AI 機能が有効）',
  render: () => frame({ initial: 'search', contentSearch, autoTag }),
}
export const PromptPreparing: Story = {
  name: '内容で検索（準備中）',
  render: () =>
    frame({
      initial: 'prompt',
      query: '夕焼けの海',
      contentSearch: { search: async () => [], near: async () => [], prepare: () => new Promise(() => {}) },
    }),
}
export const PromptNone: Story = {
  name: '内容で検索（一致なし）',
  render: () =>
    frame({
      initial: 'prompt',
      query: '夕焼けの海',
      contentSearch: { prepare: async () => {}, search: async () => [], near: async () => [] },
    }),
}
export const Help: Story = { name: 'ショートカット一覧', render: () => frame({ initial: 'help' }) }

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
