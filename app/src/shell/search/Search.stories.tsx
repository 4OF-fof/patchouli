import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import type { AutoTagActions, ContentSearch } from '../../backend/types'
import { sampleBackend } from '../../dev/backend'
import { sampleLibrary } from '../../dev/samples/library'
import type { Action } from '../actions'
import { Picker } from './Picker'
import { Search, type SearchProps } from './Search'

const meta = {
  title: '画面/検索',
  parameters: { layout: 'fullscreen' },
} satisfies Meta
export default meta
type Story = StoryObj

const actions: Action[] = [
  { id: 'tidy', label: '分類の確認を開く', icon: 'tag', keys: 'Ctrl U', run: () => {} },
  { id: 'all', label: 'すべての項目を開く', icon: 'grid', run: () => {} },
  { id: 'collections', label: 'コレクションを開く', icon: 'collection', run: () => {} },
  { id: 'tags', label: 'タグ一覧を開く', icon: 'hash', run: () => {} },
  { id: 'newNote', label: '新しいノートを作成', icon: 'newNote', keys: 'Ctrl N', run: () => {} },
  { id: 'settings', label: '設定を開く', icon: 'settings', run: () => {} },
  { id: 'theme', label: 'テーマを切り替え', icon: 'theme', run: () => {} },
]

const search = (o: Partial<SearchProps> = {}) => {
  const lib = sampleLibrary()
  return (
    <Search
      mode="search"
      lib={lib}
      search={sampleBackend().search}
      actions={() => actions}
      recent={lib.items.slice(0, 5).map((it) => it.id)}
      onOpenProject={() => {}}
      onOpenGroup={() => {}}
      onOpenTag={() => {}}
      onOpenItem={() => {}}
      onCreate={() => {}}
      onClose={() => {}}
      {...o}
    />
  )
}

const contentSearch: ContentSearch = {
  prepare: () => new Promise((r) => setTimeout(r, 1200)),
  search: async () =>
    sampleLibrary()
      .items.filter((it) => !it.note)
      .slice(0, 6)
      .map((it, i) => ({ id: it.id, score: 0.62 - i * 0.04, at: i % 2 ? i * 95 : undefined })),
  near: async () => [],
}
const autoTag: AutoTagActions = {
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

export const Open: Story = { name: '検索を開く', render: () => search() }
export const Typing: Story = { name: '入力中', render: () => search({ query: '配色' }) }
export const TypingTag: Story = { name: 'タグを入力中', render: () => search({ query: '#配' }) }
export const Command: Story = { name: '操作を検索', render: () => search({ mode: 'command' }) }
export const Ai: Story = { name: '検索を開く（AI 機能が有効）', render: () => search({ contentSearch, autoTag }) }
export const Prompt: Story = {
  name: '内容で検索',
  render: () => search({ mode: 'prompt', query: '夕焼けの海', contentSearch }),
}
export const PromptPreparing: Story = {
  name: '内容で検索（準備中）',
  render: () =>
    search({
      mode: 'prompt',
      query: '夕焼けの海',
      contentSearch: { search: async () => [], near: async () => [], prepare: () => new Promise(() => {}) },
    }),
}
export const PromptNone: Story = {
  name: '内容で検索（一致なし）',
  render: () =>
    search({
      mode: 'prompt',
      query: '夕焼けの海',
      contentSearch: { prepare: async () => {}, search: async () => [], near: async () => [] },
    }),
}

const picker = (embed?: boolean) => (
  <Picker
    lib={sampleLibrary()}
    search={sampleBackend().search}
    embed={embed}
    onPick={() => {}}
    onCreate={embed ? undefined : () => {}}
    onClose={() => {}}
  />
)
export const Link: Story = { name: 'リンク先を選択', render: () => picker() }
export const Embed: Story = { name: '埋め込む素材を選択', render: () => picker(true) }
export const PickMany: Story = {
  name: 'プラグインが素材を複数選択',
  render: () => (
    <Picker
      lib={sampleLibrary()}
      search={sampleBackend().search}
      pick={{ title: '参考にする画像を選択', exts: ['png', 'jpg', 'jpeg', 'webp'], multiple: true }}
      onPick={() => {}}
      onPickMany={() => {}}
      onClose={() => {}}
    />
  ),
}
