import { For, createSignal } from 'solid-js'
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { Icon, type IconName } from '../Icon/Icon'
import { List, ListCell, ListHead, ListName, ListRow, ListThumb } from './List'

const ROWS: { name: string; icon: IconName; where: string; date: string }[] = [
  { name: 'IMG_2044.jpg', icon: 'image', where: '秋の企画 / 撮影', date: '2026/11/23' },
  { name: '撮影メモ 10 月 12 日', icon: 'note', where: '秋の企画', date: '2026/10/12' },
  { name: 'moodboard-01.png', icon: 'image', where: '配色メモ', date: '2026/10/08' },
  { name: '参考資料.zip', icon: 'fileArchive', where: 'なし', date: '2026/09/30' },
]

function Items() {
  const [selected, setSelected] = createSignal('moodboard-01.png')
  return (
    <div style={{ width: '640px' }}>
      <ListHead>
        <ListCell width={28} />
        <ListName>名前</ListName>
        <ListCell width={150}>所属</ListCell>
        <ListCell width={120} align="end">
          更新日
        </ListCell>
      </ListHead>
      <List label="素材">
        <For each={ROWS}>
          {(r) => (
            <ListRow selected={selected() === r.name} onSelect={() => setSelected(r.name)}>
              <ListThumb>
                <Icon name={r.icon} />
              </ListThumb>
              <ListName>{r.name}</ListName>
              <ListCell width={150}>{r.where}</ListCell>
              <ListCell width={120} align="end">
                {r.date}
              </ListCell>
            </ListRow>
          )}
        </For>
      </List>
    </div>
  )
}

const meta = {
  title: '部品/List',
  parameters: { layout: 'centered' },
} satisfies Meta
export default meta
type Story = StoryObj<typeof meta>

export const 一覧: Story = { render: () => <Items /> }
