import { type Page, definePage, str } from '../../shell/page'
import { NotePage } from './NotePage'

export interface NoteView {
  s: 'note'
  id: string
}

export const notePage: Page<NoteView> = definePage({
  kind: 'note',
  label: (v, { lib }) => lib().byId.get(v.id)?.name ?? 'ノート',
  icon: () => 'note',
  restore: (x, { lib }) => {
    const id = str(x.id)
    return id && lib().byId.get(id)?.note ? { s: 'note', id } : undefined
  },
  keep: (v, { lib }) => (lib().byId.get(v.id)?.note ? v : undefined),
  component: NotePage,
})
