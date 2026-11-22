import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import type { PluginStatus } from '../../../plugins/types'
import { PluginInstallDialog } from './PluginInstallDialog'

const plugin: PluginStatus = {
  id: 'example.web',
  name: 'Web ページ',
  version: '0.4.0',
  source: { github: 'owner/patchouli-web' },
  tag: 'v0.4.0',
  description: 'Web ページの URL のサムネイルと詳細表示',
  builtin: false,
  dev: false,
  enabled: true,
  state: 'disabled',
  types: ['link'],
  dependencies: {},
  via: [],
  caps: [],
  formats: [],
  links: ['example.com'],
  code: [],
  on: [],
  permissions: [],
  script: true,
  fetch: ['www.example.com'],
  settings: [],
  problems: [],
}

const meta = {
  title: '部品/dialog/PluginInstallDialog',
  component: PluginInstallDialog,
  parameters: { layout: 'fullscreen' },
  args: {
    prepared: {
      token: 'token',
      plugin,
      first: true,
      added: {
        full: true,
        permissions: ['read.metadata', 'create.note'],
        commands: ['ffmpeg'],
        fetch: ['www.example.com'],
      },
      clashes: [{ type: 'link', value: 'example.com', with: 'Web サイト' }],
    },
    onInstall: () => {},
    onClose: () => {},
  },
  decorators: [
    (Story) => (
      <div style={{ position: 'relative', height: '100vh', 'min-height': '520px', background: 'var(--paper)' }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof PluginInstallDialog>
export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = { name: 'インストール' }
export const Update: Story = {
  name: '権限が増えた更新',
  args: {
    prepared: {
      token: 'token',
      plugin,
      first: false,
      added: { full: false, permissions: [], commands: [], fetch: ['api.example.com'] },
      clashes: [],
    },
  },
}
export const Plain: Story = {
  name: '権限を使わない',
  args: {
    prepared: {
      token: 'token',
      plugin: { ...plugin, source: { local: 'D:\\plugins\\web-0.4.0.zip' }, tag: undefined },
      first: true,
      added: { full: false, permissions: [], commands: [], fetch: [] },
      clashes: [],
    },
  },
}
