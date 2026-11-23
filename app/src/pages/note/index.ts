import { type Page, definePage, str } from '../../shell/page'
import { LegacyPage } from '../legacy'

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
  component: LegacyPage,
})
