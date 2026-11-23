import { createSignal } from 'solid-js'
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { Button } from '../Button/Button'
import { Menu, type MenuEntry } from './Menu'

const ITEM: MenuEntry[] = [
  { label: '開く', onSelect: () => {} },
  { label: '新しいタブで開く', onSelect: () => {} },
  { label: '名前を変更', keys: 'F2', onSelect: () => {} },
  'separator',
  {
    label: '移動',
    items: [
      { label: '秋の企画', onSelect: () => {} },
      { label: '配色メモ', onSelect: () => {} },
      { label: '所属なし', onSelect: () => {} },
    ],
  },
  { label: 'タグを編集', onSelect: () => {} },
  { label: '書き出し', disabled: true, onSelect: () => {} },
  'separator',
  { label: 'ごみ箱に移動', icon: 'trash', keys: 'Delete', danger: true, onSelect: () => {} },
]

const SORT: MenuEntry[] = [
  { label: '更新順', checked: true, onSelect: () => {} },
  { label: '名前順', checked: false, onSelect: () => {} },
  { label: '作成順', checked: false, onSelect: () => {} },
]

function Anchored(props: { items: MenuEntry[]; label: string }) {
  let button!: HTMLButtonElement
  const [open, setOpen] = createSignal(true)
  return (
    <>
      <Button ref={button} onClick={() => setOpen((o) => !o)} aria-expanded={open() ? 'true' : 'false'}>
        {props.label}
      </Button>
      <Menu open={open()} onClose={() => setOpen(false)} anchor={button} label={props.label} items={props.items} />
    </>
  )
}

function AtPoint() {
  const [at, setAt] = createSignal<{ x: number; y: number }>()
  return (
    <>
      <div
        style={{
          width: '480px',
          height: '240px',
          display: 'grid',
          'place-items': 'center',
          border: '1px dashed var(--line-strong)',
          'border-radius': 'var(--radius-lg)',
          color: 'var(--muted)',
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          setAt({ x: e.clientX, y: e.clientY })
        }}
      >
        右クリックでメニューを表示
      </div>
      <Menu open={!!at()} onClose={() => setAt(undefined)} at={at()} label="moodboard-01.png" items={ITEM} />
    </>
  )
}

const meta = {
  title: '部品/Menu',
  parameters: { layout: 'centered' },
} satisfies Meta
export default meta
type Story = StoryObj<typeof meta>

export const 項目の操作: Story = { render: () => <Anchored label="操作" items={ITEM} /> }
export const 並び順: Story = { render: () => <Anchored label="並び順" items={SORT} /> }
export const 右クリック: Story = { render: () => <AtPoint /> }
