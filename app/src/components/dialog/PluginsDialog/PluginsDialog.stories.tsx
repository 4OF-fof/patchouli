import { createSignal } from 'solid-js'
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, fn } from 'storybook/test'
import { builtinReport } from '../../../plugins/builtin'
import type {
  CommandStatus,
  PluginActions,
  PluginReport,
  PluginStatus,
  Prepared,
  SettingValue,
} from '../../../plugins/types'
import { PluginsDialog } from './PluginsDialog'

const ffmpeg: CommandStatus = { name: 'ffmpeg', path: 'C:\\Users\\me\\scoop\\shims\\ffmpeg.exe' }

const bare = {
  description: '',
  builtin: false,
  dev: false,
  enabled: true,
  types: [],
  dependencies: {},
  via: [],
  caps: [],
  formats: [],
  links: [],
  code: [],
  on: [],
  permissions: [],
  script: false,
  fetch: [],
  settings: [],
} satisfies Partial<PluginStatus>

const text: PluginStatus = {
  ...bare,
  id: 'example.text',
  name: 'テキスト',
  version: '0.1.0',
  recorded: '0.1.0',
  source: { local: 'D:\\plugins\\patchouli-text' },
  description: 'テキストファイルの表示とサムネイル生成',
  state: 'active',
  types: ['format'],
  dependencies: { commands: { pandoc: { optional: true } } },
  caps: [{ part: 'thumbnail', by: 'wasm' }],
  formats: ['log', 'txt'],
  permissions: ['read.asset'],
  script: true,
  settings: [
    { key: 'wrap', label: '行を折り返す', kind: 'toggle', default: true, value: true },
    { key: 'size', label: '文字サイズ', kind: 'number', min: 10, max: 32, step: 1, default: 14, value: 14 },
    {
      key: 'font',
      label: 'フォント',
      help: '詳細表示で使用するフォント',
      kind: 'choice',
      choices: [
        { value: 'mono', label: '等幅' },
        { value: 'sans', label: 'ゴシック' },
      ],
      default: 'mono',
      value: 'mono',
    },
  ],
  problems: [{ level: 'warning', text: '外部ツール「pandoc」が見つからないため、一部の機能を利用できません' }],
}

const found: PluginReport = {
  plugins: [...builtinReport().plugins, text],
  commands: [ffmpeg, { name: 'pandoc' }],
}

const external: PluginReport = {
  commands: [ffmpeg],
  plugins: [
    ...builtinReport().plugins,
    {
      ...text,
      dependencies: {},
      version: '0.1.0',
      recorded: '0.2.0',
      problems: [
        { level: 'warning', text: 'インストール済みのバージョン（0.1.0）がライブラリの記録（0.2.0）と異なります' },
      ],
    },
    {
      ...bare,
      id: 'example.psd',
      name: 'example.psd',
      recorded: '1.2.0',
      source: { local: 'D:\\plugins\\psd.zip' },
      state: 'missing',
      problems: [{ level: 'error', text: 'この端末にインストールされていません' }],
    },
    {
      ...text,
      id: 'example.web',
      name: 'Web ページ',
      version: '0.3.0',
      recorded: '0.3.0',
      source: { github: 'owner/patchouli-web' },
      tag: 'v0.3.0',
      prerelease: false,
      types: ['link'],
      dependencies: {},
      caps: [],
      formats: [],
      links: ['example.com'],
      permissions: [],
      fetch: ['example.com'],
      settings: [],
      problems: [],
    },
    {
      ...bare,
      id: 'example.feed',
      name: 'example.feed',
      recorded: '0.2.0',
      source: { github: 'owner/patchouli-feed' },
      tag: 'v0.2.0',
      state: 'missing',
      problems: [{ level: 'error', text: 'この端末にインストールされていません' }],
    },
  ],
}

const troubled: PluginReport = {
  commands: [{ name: 'ffmpeg' }, { name: 'magick' }],
  plugins: [
    ...builtinReport().plugins.map((p) => ({
      ...p,
      problems: p.dependencies.commands?.ffmpeg
        ? [
            {
              level: 'warning' as const,
              text: '外部ツール「ffmpeg」が見つからないため、一部の機能を利用できません',
            },
          ]
        : [],
    })),
    {
      ...bare,
      id: 'example.photoshop',
      name: 'Photoshop',
      version: '1.2.0',
      recorded: '1.2.0',
      source: { local: 'D:\\plugins\\psd' },
      description: 'PSD ファイルのサムネイル生成',
      state: 'blocked',
      types: ['format'],
      dependencies: {
        commands: { magick: { min: '7.0' } },
        plugins: { 'patchouli.image': {}, 'example.layers': { min: '0.2.0' } },
      },
      via: [{ name: 'ffmpeg', plugin: '画像', required: true }],
      caps: [{ part: 'thumbnail', by: 'wasm' }],
      permissions: ['read.asset'],
      problems: [
        { level: 'error', text: '必須の外部ツール「magick」が見つかりません' },
        {
          level: 'error',
          text: '必須プラグイン「example.layers」が有効ではありません',
        },
      ],
    },
  ],
}

const photo: PluginStatus = {
  ...bare,
  id: 'example.photo',
  name: '写真',
  version: '0.2.0',
  recorded: '0.2.0',
  source: { github: 'owner/patchouli-photo' },
  tag: 'v0.2.0',
  description: '写真の撮影情報を詳細に表示',
  state: 'active',
  types: ['format', 'action'],
  caps: [
    { part: 'thumbnail', by: 'wasm' },
    { part: 'details', by: 'wasm' },
  ],
  formats: ['jpg', 'png'],
  actions: ['jpg', 'png'],
  on: ['menu', 'added'],
  permissions: ['read.asset', 'read.metadata', 'write.metadata'],
  problems: [],
}

const clashing: PluginReport = {
  commands: [ffmpeg],
  plugins: [...builtinReport().plugins, photo],
  conflicts: [
    {
      type: 'format',
      value: 'jpg',
      plugins: ['example.photo', 'patchouli.image'],
      chosen: 'example.photo',
      picked: false,
    },
    {
      type: 'format',
      value: 'png',
      plugins: ['example.photo', 'patchouli.image'],
      chosen: 'patchouli.image',
      picked: true,
    },
  ],
}

const wait = () => new Promise<void>((r) => setTimeout(r, 600))
const prepared = (first: boolean): Prepared => ({
  token: 'token',
  plugin: { ...text, source: { github: 'owner/patchouli-text' }, tag: 'v0.2.0', version: '0.2.0' },
  first,
  added: first
    ? { full: true, permissions: ['read.metadata'], commands: ['pandoc'], fetch: [] }
    : { full: false, permissions: [], commands: [], fetch: ['example.com'] },
  clashes: [],
})
const actions: PluginActions = {
  pickZip: async () => 'D:\\plugins\\text.zip',
  prepare: async () => {
    await wait()
    return prepared(true)
  },
  prepareUpdate: async () => {
    await wait()
    return prepared(false)
  },
  latest: async () => 'v0.4.0',
  commit: wait,
  cancel: async () => {},
  setPrerelease: wait,
  remove: wait,
  setSetting: wait,
  setEnabled: wait,
  setChoice: wait,
}

const developing: PluginReport = {
  commands: [ffmpeg],
  plugins: [
    ...builtinReport().plugins,
    {
      ...text,
      dependencies: {},
      version: '0.3.0-dev',
      recorded: undefined,
      source: undefined,
      dev: true,
      problems: [],
    },
    {
      ...text,
      dependencies: {},
      state: 'disabled',
      settings: [],
      problems: [{ level: 'warning', text: '同じ ID の開発版を使用しているため、使用していません' }],
    },
    {
      ...bare,
      id: 'example.csv',
      name: 'CSV',
      version: '0.1.0',
      description: 'CSV の表の表示とサムネイル生成',
      dev: true,
      enabled: false,
      state: 'disabled',
      types: ['format'],
      caps: [{ part: 'thumbnail', by: 'wasm' }],
      formats: ['csv'],
      permissions: ['read.asset'],
      script: true,
      problems: [],
    },
  ],
}

const meta = {
  title: '部品/dialog/PluginsDialog',
  component: PluginsDialog,
  parameters: { layout: 'fullscreen' },
  args: {
    report: found,
    actions,
    commandPaths: {},
    onPickCommand: fn(async () => undefined),
    onCommandPathChange: fn(async () => {}),
    onClose: () => {},
  },
  decorators: [
    (Story) => (
      <div style={{ position: 'relative', height: '100vh', 'min-height': '640px', background: 'var(--paper)' }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof PluginsDialog>
export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {}
export const External: Story = { name: '更新・未導入', args: { report: external } }
export const Problems: Story = { name: 'エラーと警告', args: { report: troubled } }
export const Conflicts: Story = {
  name: '競合',
  args: { report: clashing, pick: { id: 'example.photo', dev: false } },
}
export const Failed: Story = {
  name: 'インストールに失敗',
  args: {
    actions: {
      ...actions,
      prepare: async () => {
        await wait()
        throw new Error('owner/name: リリースが見つかりません')
      },
    },
  },
}
export const Refresh: Story = {
  name: '設定を変更して再読み込み',
  render: (args) => {
    const values = new Map<string, SettingValue>()
    const load = (): PluginReport => ({
      ...found,
      plugins: found.plugins.map((p) => ({
        ...p,
        settings: p.settings.map((x) => ({ ...x, value: values.get(`${p.id}/${x.key}`) ?? x.value })),
      })),
    })
    const [report, setReport] = createSignal(load())
    return (
      <PluginsDialog
        {...args}
        report={report()}
        actions={{
          ...actions,
          setSetting: async (id, key, value) => {
            await wait()
            values.set(`${id}/${key}`, value)
          },
        }}
        onRefresh={() => setReport(load())}
      />
    )
  },
}
export const Developing: Story = {
  name: '開発版',
  args: { report: developing, actions: { ...actions, setEnabled: fn(async () => {}) } },
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'CSV' }))
    await userEvent.click(await canvas.findByRole('button', { name: '有効化' }))
    await expect(args.actions?.setEnabled).toHaveBeenCalledWith('example.csv', true, true)
  },
}
export const Disabled: Story = {
  name: '無効化したプラグイン',
  args: { report: { ...found, plugins: [...builtinReport().plugins, { ...text, state: 'disabled', enabled: false }] } },
}
export const Loading: Story = { name: '読み込み中', args: { report: undefined } }
